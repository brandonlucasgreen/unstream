// Netlify Background Function: read the license of releases catalogued before we kept one.
//
// One batch, one page at a time, five seconds apart. It writes the license and nothing else:
// prices on artists nobody follows stay frozen on purpose (api/functions/CLAUDE.md, "Keeping
// catalogues fresh"), and refreshing them here would bring back the writes that rule removed.
//
// Started by license-backfill.ts, which explains why this exists and when to delete it.

import { getSourcesWithoutLicenseCheck, persistSourceLicense, type SourceToLicense } from './db';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult } from './http/endpoint';
import { isUrlHostnameAllowed } from './middleware';
import { ingestBandcampDetail, ingestJamcoopAlbumPage, mirloLicense, type MirloTrackGroupRaw } from './release-ingest';
import { isCatalogEnabled } from './request-catalog';
import { safeFetch, safeHostname } from './safe-fetch';

const BATCH_SIZE = 100;
const DELAY_BETWEEN_FETCHES_MS = 5_000;
/** Stop starting reads here, well inside the 15 minutes Netlify allows. */
const BUDGET_MS = 11 * 60_000;
/**
 * More than this many unreadable pages, and more than this share of those that answered 200, means
 * our parser broke, not the pages. The count lets the last, tiny batches still finish the queue.
 */
const MAX_UNREADABLE = 5;
const MAX_UNREADABLE_SHARE = 0.2;

export type LicenseRead =
  /** The page answered. A null license means it states none we recognise. */
  | { kind: 'read'; license: string | null }
  /** The page is gone, or isn't one we can read. Asking again won't help. */
  | { kind: 'gone' }
  /** It answered 200 but made no sense to us. */
  | { kind: 'unreadable' }
  /** No answer: a timeout, a 5xx. Stays in the queue. */
  | { kind: 'no-answer' }
  /** Bandcamp is refusing us, and will refuse the rest of the batch too. */
  | { kind: 'challenged' };

/** The address to ask for one source's license, or null when its URL isn't on its own platform. */
export function licenseSourceUrl({ platform, url }: SourceToLicense): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const { hostname, pathname } = parsed;
  if (platform === 'bandcamp') return hostname.endsWith('.bandcamp.com') ? url : null;
  if (platform === 'jamcoop') return hostname === 'jam.coop' ? url : null;
  if (platform === 'mirlo' && hostname === 'mirlo.space') {
    // The same API, and the same permission, as the Mirlo pass (release-ingest.ts).
    const match = pathname.match(/^\/([^/&]+)\/release\/([^/&]+)\/?$/);
    if (match) return `https://api.mirlo.space/v1/trackGroups/${match[2]}?artistId=${match[1]}`;
  }
  return null;
}

async function readLicense(source: SourceToLicense): Promise<LicenseRead> {
  const url = licenseSourceUrl(source);
  if (!url || !isUrlHostnameAllowed(url)) return { kind: 'gone' };

  // Mirlo asked us to send the key they issued; it identifies us and gates nothing.
  const mirloKey = source.platform === 'mirlo' ? process.env.MIRLO_API_KEY : undefined;
  const response = await safeFetch(url, 10_000, mirloKey ? { 'mirlo-api-key': mirloKey } : {});
  if (response?.status === 404 || response?.status === 410) return { kind: 'gone' };
  if (response?.status === 429 || response?.status === 403) return { kind: 'challenged' };
  if (!response?.ok) return { kind: 'no-answer' };
  const text = await response.text();

  if (source.platform === 'bandcamp') {
    const outcome = ingestBandcampDetail(text);
    if (outcome.ok) return { kind: 'read', license: outcome.detail.license };
    return { kind: outcome.reason === 'bot_challenge' ? 'challenged' : 'unreadable' };
  }
  if (source.platform === 'jamcoop') {
    const page = ingestJamcoopAlbumPage(text);
    return page ? { kind: 'read', license: page.license } : { kind: 'unreadable' };
  }
  try {
    const { result } = JSON.parse(text) as { result?: MirloTrackGroupRaw };
    return Array.isArray(result?.tracks) ? { kind: 'read', license: mirloLicense(result.tracks) } : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
}

async function handleRequest(): Promise<EndpointResult> {
  if (!isCatalogEnabled()) return { status: 403 };

  const sources = await getSourcesWithoutLicenseCheck(BATCH_SIZE);
  if (!sources) {
    Sentry.captureMessage('[license-backfill] could not read the queue', { level: 'error', tags: { area: 'release-catalog' } });
    return { status: 503 };
  }

  const deadline = Date.now() + BUDGET_MS;
  const tally = { read: 0, gone: 0, unreadable: 0, 'no-answer': 0, challenged: 0 };
  const unreadable: SourceToLicense[] = [];

  for (const [index, source] of sources.entries()) {
    if (Date.now() > deadline) break;
    if (index > 0) await new Promise(resolve => setTimeout(resolve, DELAY_BETWEEN_FETCHES_MS));

    let outcome: LicenseRead;
    try {
      outcome = await readLicense(source);
    } catch (error) {
      console.warn(`[license-backfill] ${safeHostname(source.url)}:`, error instanceof Error ? error.message : String(error));
      outcome = { kind: 'no-answer' };
    }
    tally[outcome.kind]++;

    if (outcome.kind === 'read') await persistSourceLicense(source.id, outcome.license);
    else if (outcome.kind === 'gone') await persistSourceLicense(source.id, null);
    else if (outcome.kind === 'unreadable') unreadable.push(source);
    else if (outcome.kind === 'challenged') break;
  }

  // A few odd pages are marked as read so they aren't asked for again forever. Many at once means
  // the markup changed under us, so they stay in the queue and someone hears about it.
  const parserBroke = unreadable.length > MAX_UNREADABLE
    && unreadable.length > (tally.read + unreadable.length) * MAX_UNREADABLE_SHARE;
  if (!parserBroke) {
    for (const source of unreadable) await persistSourceLicense(source.id, null);
  }

  console.log('[license-backfill]', JSON.stringify(tally));
  if (parserBroke || tally.challenged > 0 || (sources.length > 0 && tally.read + tally.gone === 0)) {
    Sentry.captureMessage('[license-backfill] a batch went wrong', {
      level: 'warning',
      tags: { area: 'release-catalog', kind: 'license-backfill' },
      extra: tally,
    });
  }
  return { status: 200, body: tally };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: license-backfill calls it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
