// Shaping what the plain functions answer into what a model reads well: fewer fields, plain
// names, full URLs. Formatting only — every fact here comes from the function's own answer or
// the platform registry, never decided here.

import * as z from 'zod';
import { PLATFORMS } from '../../shared/platform-registry';
import { isBandcampFriday } from '../../shared/bandcamp-friday';
import { isDirectLink } from '../../functions/db';
import { resultPageSlug, type AggregatedResult } from '../../functions/search-utils';

export const SITE = 'https://unstream.stream';

/**
 * A platform's payout to the artist, as the artist page and release endpoint state it: the
 * registry's figure, except Bandcamp on a Bandcamp Friday (artist-page.ts, release-detail.ts).
 */
export function payoutPercentFor(platform: string, bandcampFriday: boolean): string | null {
  if (platform === 'bandcamp' && bandcampFriday) return '~97%';
  return PLATFORMS[platform]?.payoutPercent ?? null;
}

export const linkSchema = z.object({
  platform: z.string().describe('Platform id, e.g. "bandcamp", "mirlo", "patreon"'),
  name: z.string().describe('The platform as a person would name it'),
  url: z.string(),
  payoutPercent: z.string().nullable().describe('Share of a purchase that reaches the artist, when known'),
  category: z.string().nullable().describe('marketplace, patronage, decentralized, library, official or social'),
  searchOnly: z.boolean().describe('True when this is a search on the platform, not a page we confirmed is theirs'),
});

export const artistSummarySchema = z.object({
  name: z.string(),
  slug: z.string().nullable().describe('Pass to get_artist. Null when Unstream has no page for this result yet'),
  pageUrl: z.string().nullable(),
  confidence: z.enum(['claimed', 'verified', 'unverified']).describe(
    'claimed: the artist runs this profile. verified: we confirmed who this is. unverified: a name-only match that may be someone else',
  ),
  location: z.string().nullable(),
  takesTips: z.boolean().describe('The artist takes tips on Unstream; get_tip_link gives the page'),
  links: z.array(linkSchema),
});

export type ArtistSummary = z.infer<typeof artistSummarySchema>;

/** One search result card, as a model should read it. Bios and Commons photos are left out, as in v1. */
export function summarizeResult(result: AggregatedResult, bandcampFriday = isBandcampFriday()): ArtistSummary {
  const slug = resultPageSlug(result) ?? null;
  const pageUrl = result.claimedSlug ? `${SITE}/a/${encodeURIComponent(result.claimedSlug)}`
    : result.knownSlug ? `${SITE}/artist/${encodeURIComponent(result.knownSlug)}`
    : null;
  const place = [result.location?.city, result.location?.country].filter(Boolean).join(', ');
  return {
    name: result.name,
    slug,
    pageUrl,
    confidence: result.matchConfidence ?? 'unverified',
    location: place || null,
    takesTips: result.tipsEnabled === true,
    links: result.platforms.map((p) => ({
      platform: p.sourceId,
      name: p.displayName || PLATFORMS[p.sourceId]?.name || p.sourceId,
      url: p.url,
      payoutPercent: payoutPercentFor(p.sourceId, bandcampFriday),
      category: PLATFORMS[p.sourceId]?.category ?? null,
      searchOnly: !isDirectLink(p.url),
    })),
  };
}

/** Only artist cards: a search can also return albums and tracks, which these tools don't describe. */
export function artistResults(results: AggregatedResult[]): AggregatedResult[] {
  return results.filter((r) => r.type === 'artist');
}

/** The `error` an endpoint's plain function answered with, as a sentence. */
export function errorText(body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === 'string' && error ? `${error}.`.replace(/\.\.$/, '.') : fallback;
}
