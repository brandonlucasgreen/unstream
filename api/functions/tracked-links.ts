// API endpoint: /api/tracked-links — an artist's named tracked links (docs/specs/artist-plan-spec.md)
//
//   GET ?slug=                 the live links, with all-time visits and clicks for each, the
//                              clicks split by store,
//                              plus whether the artist is on the plan, the artist's name, and the
//                              releases a link can go to
//   POST   { slug, label, releaseId? }
//                              a new link, to the artist page or one of their releases (artist
//                              plan required; 50 live links at most)
//   DELETE { slug, id }        archive a link: it stops counting and leaves the list
//
// A tracked link is the page's own address with `?l=<code>`. Its counts are artist_analytics
// rows (`link:<code>`, `link_click:<code>:<platform>`), written by /api/analytics/event, so no visitor is
// stored anywhere. Reading and archiving stay open after the plan ends; only creating needs it.

import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, readAllPages, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { respond, siteUrl } from './tips-http';
import {
  LINK_CLICK_PREFIX,
  LINK_VISIT_PREFIX,
  MAX_TRACKED_LINKS,
  MAX_TRACKED_LINK_LABEL_LENGTH,
  trackedLinkCodeFromLabel,
} from '../shared/artist-plan';
import { PLATFORMS } from '../shared/platform-registry';
import { Sentry, withSentry } from '../lib/sentry';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LinkRow {
  id: string;
  code: string;
  label: string;
  created_at: string;
  releases: { slug: string; title: string } | null;
}

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  if (!(await artistPlanOpenTo(user.email))) return respond(403, { error: "Deluxe isn't open yet" });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  const slug = String((method === 'GET' ? query.slug : body.slug) ?? '');
  const owned = await resolveOwnedArtist(slug, user.userId);
  if (!owned.ok) return respond(owned.status, { error: owned.error });
  const artistId = owned.artistId!;

  try {
    if (method === 'GET') {
      const [links, releases, onPlan] = await Promise.all([
        readLinks(client, artistId, slug),
        readReleases(client, artistId),
        hasArtistPlan(client, artistId),
      ]);
      return respond(200, { links, releases, onPlan, artistName: owned.artistName });
    }
    if (method === 'POST') return await createLink(client, artistId, slug, body);
    return await archiveLink(client, artistId, slug, body);
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `tracked-links.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

/** What the "Goes to" menu offers: the releases that have a page, newest first. */
async function readReleases(client: SupabaseClient, artistId: string) {
  const { data, error } = await client
    .from('releases')
    .select('id, title')
    .eq('artist_id', artistId)
    .eq('is_hidden', false)
    .order('release_date', { ascending: false, nullsFirst: false });
  if (error) throw new Error(`releases read failed: ${error.message}`);
  return ((data ?? []) as Array<{ id: string; title: string }>).map(({ id, title }) => ({ id, title }));
}

async function readLinks(client: SupabaseClient, artistId: string, slug: string) {
  const { data, error } = await client
    .from('tracked_links')
    .select('id, code, label, created_at, releases(slug, title)')
    .eq('artist_id', artistId)
    .is('archived_at', null)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`tracked_links read failed: ${error.message}`);
  const links = (data ?? []) as unknown as LinkRow[];
  if (links.length === 0) return [];

  // Every day's row for every link metric, summed here. Paged: a link a year old is 365 rows.
  const counts = await readAllPages<{ metric: string; count: number | string }>(
    (from, to) => client
      .from('artist_analytics')
      .select('metric, count')
      .eq('artist_id', artistId)
      .like('metric', 'link%')
      .order('date')
      .order('metric')
      .range(from, to),
    'tracked link counts',
  );
  if (!counts.ok) throw new Error(counts.reason);
  const visits = new Map<string, number>();
  const clicks = new Map<string, number>();
  const stores = new Map<string, Map<string, number>>();
  for (const row of counts.rows) {
    const n = Number(row.count) || 0;
    if (row.metric.startsWith(LINK_CLICK_PREFIX)) {
      const [code, platform] = row.metric.slice(LINK_CLICK_PREFIX.length).split(':');
      clicks.set(code, (clicks.get(code) ?? 0) + n);
      if (platform) {
        const byStore = stores.get(code) ?? new Map<string, number>();
        byStore.set(platform, (byStore.get(platform) ?? 0) + n);
        stores.set(code, byStore);
      }
    } else if (row.metric.startsWith(LINK_VISIT_PREFIX)) {
      const code = row.metric.slice(LINK_VISIT_PREFIX.length);
      visits.set(code, (visits.get(code) ?? 0) + n);
    }
  }

  const page = `${siteUrl()}/a/${encodeURIComponent(slug)}`;
  return links.map(link => ({
    id: link.id,
    code: link.code,
    label: link.label,
    releaseTitle: link.releases?.title ?? null,
    url: `${page}${link.releases ? `/${encodeURIComponent(link.releases.slug)}` : ''}?l=${link.code}`,
    createdAt: link.created_at,
    visits: visits.get(link.code) ?? 0,
    clicks: clicks.get(link.code) ?? 0,
    // Most clicked first. Can add up to less than `clicks`: older clicks didn't record the store.
    stores: [...(stores.get(link.code) ?? [])]
      .sort((a, b) => b[1] - a[1])
      .map(([platform, count]) => ({ name: PLATFORMS[platform]?.name ?? platform, clicks: count })),
  }));
}

async function createLink(client: SupabaseClient, artistId: string, slug: string, body: Record<string, unknown>) {
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > MAX_TRACKED_LINK_LABEL_LENGTH) {
    return respond(400, { error: `Name the link in up to ${MAX_TRACKED_LINK_LABEL_LENGTH} characters` });
  }
  const releaseId = body.releaseId ?? null;
  if (releaseId !== null && (typeof releaseId !== 'string' || !UUID_REGEX.test(releaseId))) {
    return respond(400, { error: 'Pick a release from the list' });
  }
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Tracked links come with Deluxe' });

  if (releaseId) {
    const { data: release, error: releaseError } = await client
      .from('releases')
      .select('id')
      .eq('id', releaseId)
      .eq('artist_id', artistId)
      .eq('is_hidden', false)
      .maybeSingle();
    if (releaseError) throw new Error(`releases read failed: ${releaseError.message}`);
    if (!release) return respond(400, { error: 'Pick a release from the list' });
  }

  const { count, error: countError } = await client
    .from('tracked_links')
    .select('id', { count: 'exact', head: true })
    .eq('artist_id', artistId)
    .is('archived_at', null);
  if (countError) throw new Error(`tracked_links count failed: ${countError.message}`);
  if ((count ?? 0) >= MAX_TRACKED_LINKS) {
    return respond(409, { error: `Archive a link first. Up to ${MAX_TRACKED_LINKS} can be live` });
  }

  // A code from the label, made unique among every link this artist has had (archived ones too,
  // so an old printed link never starts counting toward a new one).
  const { data: taken, error: takenError } = await client
    .from('tracked_links')
    .select('code')
    .eq('artist_id', artistId);
  if (takenError) throw new Error(`tracked_links read failed: ${takenError.message}`);
  const used = new Set(((taken ?? []) as Array<{ code: string }>).map(r => r.code));
  const base = trackedLinkCodeFromLabel(label).slice(0, 28) || randomBytes(4).toString('hex');
  let code = base;
  for (let n = 2; used.has(code); n++) code = `${base}-${n}`;

  const { error } = await client.from('tracked_links').insert({ artist_id: artistId, code, label, release_id: releaseId });
  if (error) {
    // Two creates at once can pick the same code; the unique index refuses the second.
    if (error.code === '23505') return respond(409, { error: 'That link was just made. Try again' });
    throw new Error(`tracked_links insert failed: ${error.message}`);
  }
  return respond(200, { links: await readLinks(client, artistId, slug) });
}

async function archiveLink(client: SupabaseClient, artistId: string, slug: string, body: Record<string, unknown>) {
  const id = typeof body.id === 'string' ? body.id : '';
  if (!UUID_REGEX.test(id)) return respond(400, { error: 'Invalid link' });
  const { error } = await client
    .from('tracked_links')
    .update({ archived_at: new Date().toISOString() })
    .eq('id', id)
    .eq('artist_id', artistId)
    .is('archived_at', null);
  if (error) throw new Error(`tracked_links archive failed: ${error.message}`);
  return respond(200, { links: await readLinks(client, artistId, slug) });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'POST', 'DELETE'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
