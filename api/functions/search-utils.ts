// Pure utility functions and types extracted from search-sources.ts
// No HTTP, cache, or database dependencies.

import {
  bandcampSubdomainOf, bandcampSubdomainConflicts, sameArtistByEvidence, cardEvidence, musicBrainzEvidence,
  type EvidenceMusicBrainz,
} from '../shared/bandcamp-identity';
import { makeBio, pickBio, type ArtistBio } from '../shared/artist-bio';
import { normalizeAccents, foldToAscii, artistSlug } from '../shared/artist-slug';
import type { CommonsPhoto } from '../search/commons-photo';

export type SourceId =
  | 'bandcamp'
  | 'mirlo'
  | 'ampwall'
  | 'artcore'
  | 'bandwagon'
  | 'faircamp'
  | 'jamcoop'
  | 'patreon'
  | 'buymeacoffee'
  | 'kofi'
  | 'qobuz'
  | 'beatport'
  | 'even'
  | 'audius'
  | 'acidnation'
  | 'officialsite'
  | 'discogs'
  | 'hoopla'
  | 'freegal'
  | 'instagram'
  | 'facebook'
  | 'tiktok'
  | 'youtube'
  | 'threads'
  | 'bluesky'
  | 'mastodon'
  | 'peertube'
  | 'other';

export interface LatestRelease {
  title: string;
  type: 'album' | 'track';
  url: string;
  imageUrl?: string;
  releaseDate?: string; // ISO date or human-readable date string
}

export interface PlatformResult {
  sourceId: SourceId;
  name: string;
  artist?: string;
  type: 'artist' | 'album' | 'track';
  url: string;
  imageUrl?: string;
  latestRelease?: LatestRelease;
  // Normalized release titles, when the source already had them in hand. Lets
  // fetchReleasesForDisambiguation skip a refetch — that step shares one 4s budget
  // across platforms, so a redundant request costs another platform its data.
  allReleaseTitles?: string[];
  // Bandcamp only: the artist's sidebar bio from the page the probe already read.
  bio?: string;
  // Bandcamp only: the links in that sidebar (their site, socials). Never shown; evidence that
  // a same-name MusicBrainz artist listing the same site is them (sameArtistByEvidence).
  bandLinks?: string[];
}

export interface AggregatedResult {
  id: string;
  name: string;
  artist?: string;
  type: 'artist' | 'album' | 'track';
  imageUrl?: string;
  platforms: {
    sourceId: SourceId;
    url: string;
    displayName?: string;
    latestRelease?: LatestRelease;
    allReleaseTitles?: string[]; // For disambiguation - all release titles (normalized)
    bandLinks?: string[]; // Bandcamp sidebar links: identity evidence only, never rendered
  }[];
  // Match confidence: 'verified' means we know who this is — releases match across
  // platforms, a curated platform lists them, or MusicBrainz identified them (see
  // musicBrainzConfirmed); 'unverified' means a name-only match we couldn't confirm;
  // 'claimed' means the artist has verified ownership of this profile.
  matchConfidence?: 'verified' | 'unverified' | 'claimed';
  // Why an 'unverified' result is unverified. These are different claims and the
  // UI must not conflate them: 'conflicting-releases' means we compared this
  // platform's releases against a verified set and they didn't match (there is
  // always a sibling verified result), so it may be a different artist with the
  // same name. 'no-release-data' means we had nothing to compare against at all
  // — absence of evidence, not evidence of a mismatch, and often the only result
  // on the page. Absent on results restored from the DB, which only persists the
  // confidence itself; treat that like 'no-release-data'.
  unverifiedReason?: 'conflicting-releases' | 'no-release-data';
  // MusicBrainz matched this artist and supplied real destinations for them
  // (official site, Discogs, Qobuz, socials). That confirms identity the same way
  // a curated platform does, and more directly than release-title overlap, so it
  // counts as verification on its own. Without it, artists MusicBrainz knows
  // perfectly well — Nine Inch Nails, Viagra Boys — were labelled "Unverified"
  // purely because nothing we could parse releases from had listed them.
  musicBrainzConfirmed?: boolean;
  // Slug for claimed artist page (/a/{slug})
  claimedSlug?: string;
  // Slug for an unclaimed-but-known artist's pre-generated page (/artist/{slug})
  knownSlug?: string;
  // Set to true when this result was merged via a manual override — protects it from later splitting
  overrideMerged?: boolean;
  // Artist location — populated from the DB for claimed artists and from
  // Phase 2 MusicBrainz/Bandcamp/Mirlo enrichment for unclaimed artists.
  location?: {
    city?: string;
    country?: string;
    countryCode?: string;
  };
  // Deprecated: superseded by `bio`. Still sent so Mac and extension builds from before
  // bios shipped keep decoding; remove once those have updated.
  wikipediaSummary?: string;
  wikipediaUrl?: string;
  // Short bio for the card — picked on the server, rendered as plain text by every client.
  // See api/shared/artist-bio.ts for the source order.
  bio?: ArtistBio;
  // A claimed artist turned bios off. Clients must not fill one in from Phase 2 either.
  bioSuppressed?: boolean;
  // A Wikimedia Commons photo, only on a card with no imageUrl. Clients must show its credit
  // with it; it is kept out of imageUrl so it is never stored or shown uncredited.
  commonsPhoto?: CommonsPhoto;
  // The artist takes tips on Unstream right now, so the card shows a Tip button
  // (docs/specs/artist-patronage-spec.md §3.1). Absent otherwise.
  tipsEnabled?: true;
}

export interface SearchResponse {
  query: string;
  results: AggregatedResult[];
  hasPendingEnrichment?: boolean;
}

/**
 * How strictly the query should be matched against artist names.
 *
 * 'fuzzy' (the default) is for humans typing: partial names discover artists
 * ("argent" finds The Argent Grub). 'exact' is for playback detection, where
 * the query IS the artist's name from track metadata and a partial match would
 * be a different artist: detecting Argent must never return The Argent Grub.
 */
export type SearchMode = 'exact' | 'fuzzy';

/** The name is the query, tolerating only leading-article variance. */
export function isExactNameMatch(name: string, query: string): boolean {
  return normalizeForComparison(name) === normalizeForComparison(query) ||
    namesEqualIgnoringArticles(name, query);
}

/** Restrict a name-only match map to entries that ARE the query (mode=exact). */
export function filterNameOnlyMapToExact(
  map: Map<string, NameOnlyEntry>,
  query: string,
): Map<string, NameOnlyEntry> {
  const queryNorm = normalizeForComparison(query);
  const filtered = new Map<string, NameOnlyEntry>();
  for (const [normalizedName, entry] of map) {
    if (normalizedName === queryNorm ||
        (entry.displayName && isExactNameMatch(entry.displayName, query))) {
      filtered.set(normalizedName, entry);
    }
  }
  return filtered;
}

// A name-only platform hit: a URL plus the display name the platform showed for it.
// Keyed by normalized name in the maps the fetchers return; the display name is kept
// so results created from these hits carry the artist's real name instead of a
// reconstruction from the URL slug (which for Bandwagon can be an opaque account id).
export interface NameOnlyEntry {
  url: string;
  displayName?: string;
}

export interface MergeOverride {
  id: string;
  group_name: string;
  platform_urls: string[];
  excluded_urls: string[];
  canonical_image_url: string | null;
}

// Infer sourceId from a platform URL
export function sourceIdFromUrl(url: string): SourceId | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith('bandcamp.com')) return 'bandcamp';
    if (host.endsWith('qobuz.com')) return 'qobuz';
    if (host.endsWith('mirlo.space')) return 'mirlo';
    if (host.endsWith('ampwall.com')) return 'ampwall';
    if (host.endsWith('discogs.com')) return 'discogs';
    if (host.endsWith('patreon.com')) return 'patreon';
    if (host.endsWith('buymeacoffee.com')) return 'buymeacoffee';
    if (host.endsWith('ko-fi.com')) return 'kofi';
    if (host.endsWith('beatport.com')) return 'beatport';
    if (host.endsWith('even.biz')) return 'even';
    if (host === 'audius.co' || host.endsWith('.audius.co') || host === 'audius.com' || host.endsWith('.audius.com')) return 'audius';
    if (host === 'acidnation.com' || host.endsWith('.acidnation.com')) return 'acidnation';
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Apply manual merge overrides (runs before release-based disambiguation)
// ---------------------------------------------------------------------------

export function applyMergeOverrides(
  aggregated: AggregatedResult[],
  overrides: MergeOverride[],
): void {
  for (const override of overrides) {
    const overrideUrls = new Set(
      override.platform_urls.map(u => u.replace(/\/+$/, '').toLowerCase())
    );

    // Generic search/explore URLs (e.g. buymeacoffee.com/explore-creators,
    // duckduckgo.com site-search) appear in every query's results, so they
    // must not participate in the relevance match or every search would
    // trigger the override.
    const relevanceUrls = new Set(
      override.platform_urls
        .filter(u => {
          const sid = sourceIdFromUrl(u);
          return sid ? !isSearchOnlyLink({ sourceId: sid, url: u }) : true;
        })
        .map(u => u.replace(/\/+$/, '').toLowerCase())
    );

    // Step 1: Check if this override is relevant to the current search.
    // Only apply if at least one real override URL appears in the search results.
    const hasRelevantResult = relevanceUrls.size > 0 && aggregated.some(r =>
      r.platforms.some(p => relevanceUrls.has(p.url.replace(/\/+$/, '').toLowerCase()))
    );
    if (!hasRelevantResult) continue;

    // Step 2: Strip ALL override URLs from every existing result.
    // The override result will be the sole owner of these URLs.
    for (const result of aggregated) {
      const before = result.platforms.length;
      result.platforms = result.platforms.filter(p =>
        !overrideUrls.has(p.url.replace(/\/+$/, '').toLowerCase())
      );
      if (result.platforms.length < before) {
        console.log(`[Override] Stripped ${before - result.platforms.length} URL(s) from "${result.name}" (claimed by "${override.group_name}")`);
      }
    }

    // Step 2: Remove results that have no real platforms left (only search-only or empty)
    for (let i = aggregated.length - 1; i >= 0; i--) {
      const hasRealPlatform = aggregated[i].platforms.some(p => !isSearchOnlyLink(p));
      if (!hasRealPlatform) {
        console.log(`[Override] Removed empty result "${aggregated[i].name}" after URL stripping`);
        aggregated.splice(i, 1);
      }
    }

    // Step 3: Build the override's platform list from its URLs
    const overridePlatforms: { sourceId: SourceId; url: string }[] = [];
    for (const url of override.platform_urls) {
      const sourceId = sourceIdFromUrl(url);
      if (sourceId && !isSearchOnlyLink({ sourceId, url })) {
        overridePlatforms.push({ sourceId, url });
      }
    }

    // Step 4: Create the override result and add it to the front
    if (overridePlatforms.length > 0) {
      const overrideResult: AggregatedResult = {
        id: `override-${normalizeForComparison(override.group_name)}`,
        name: override.group_name,
        type: 'artist',
        imageUrl: override.canonical_image_url || undefined,
        platforms: overridePlatforms,
        matchConfidence: 'verified',
        overrideMerged: true,
      };

      // Add search-only links for discoverability
      overrideResult.platforms.push(
        { sourceId: 'ampwall' as SourceId, url: `https://ampwall.com/explore?searchStyle=search&query=${encodeURIComponent(override.group_name)}` },
        { sourceId: 'kofi' as SourceId, url: `https://duckduckgo.com/?q=site:ko-fi.com+${encodeURIComponent(override.group_name)}` },
        { sourceId: 'buymeacoffee' as SourceId, url: 'https://buymeacoffee.com/explore-creators' },
      );

      aggregated.unshift(overrideResult);
      console.log(`[Override] Created result for "${override.group_name}" with ${overridePlatforms.length} platform(s)`);
    }
  }
}

// ---------------------------------------------------------------------------
// Admin link suppressions (remove one wrong platform link from a result)
// ---------------------------------------------------------------------------

/**
 * One admin decision: "this URL does not belong on this artist."
 *
 * `artist_name_norm` scopes the removal to a single normalized artist name, so a
 * homonym who genuinely owns the page keeps it — the same reason
 * `splitSuspiciousPlatforms` exists. A null scope removes the URL everywhere.
 */
export interface LinkSuppression {
  url: string;
  artist_name_norm: string | null;
}

/**
 * A key identifying the *page* a platform URL points at, for suppression matching.
 *
 * Scheme and a leading `www.` are dropped, and the trailing slash and case are
 * normalized, because the same page reaches us in several spellings: probe results
 * are https, some MusicBrainz relations and older stored `artist_links` rows are
 * http, and official-site scrapes carry whatever the page linked. A suppression
 * saved from one spelling has to match all of them, or the removed link quietly
 * comes back through a different source.
 *
 * The query string is kept — it is what distinguishes one search-only link from
 * another (`?q=artist-a` vs `?q=artist-b`).
 */
export function normalizeUrlForMatch(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${host}${path}${parsed.search}${parsed.hash}`.toLowerCase();
  } catch {
    // Not a parseable URL (shouldn't happen — the admin endpoint validates, and
    // platform URLs come from parsed pages). Fall back to a plain string key so
    // the comparison stays total rather than throwing mid-pipeline.
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

/**
 * The host-and-path part of a match key, for coarse SQL prefiltering.
 *
 * Deliberately drops the query string so a single `ILIKE %…%` can find rows in
 * any scheme or `www.` spelling; the exact decision is still
 * `normalizeUrlForMatch` equality in JS.
 */
export function urlMatchPrefilter(url: string): string {
  return normalizeUrlForMatch(url).split(/[?#]/)[0];
}

export function isUrlSuppressed(
  url: string,
  artistName: string,
  suppressions: LinkSuppression[],
): boolean {
  if (suppressions.length === 0) return false;
  const urlKey = normalizeUrlForMatch(url);
  const nameNorm = normalizeForComparison(artistName);
  return suppressions.some(s =>
    normalizeUrlForMatch(s.url) === urlKey &&
    (s.artist_name_norm === null || s.artist_name_norm === nameNorm)
  );
}

/**
 * Strip admin-suppressed links from every result, in place.
 *
 * Runs at the very end of the pipeline, after disambiguation and after the
 * deferred name-only platforms are attached, so a link can't be re-added behind
 * the suppression. Results left with nothing but search-only links are dropped
 * by `filterAndSort`, which runs next.
 */
export function applyLinkSuppressions(
  aggregated: AggregatedResult[],
  suppressions: LinkSuppression[],
): void {
  if (suppressions.length === 0) return;

  for (const result of aggregated) {
    const removed = result.platforms.filter(p => isUrlSuppressed(p.url, result.name, suppressions));
    if (removed.length === 0) continue;

    result.platforms = result.platforms.filter(p => !removed.includes(p));
    console.log(`[Suppression] Removed ${removed.length} link(s) from "${result.name}": ${removed.map(p => p.url).join(', ')}`);

    // The result photo has no provenance field, so a suppressed Bandcamp page
    // would keep supplying the artist image after its link is gone. Bandcamp
    // images are the only ones served from bcbits.com, so this is safe to key on.
    if (removed.some(p => p.sourceId === 'bandcamp') && result.imageUrl?.includes('bcbits.com')) {
      result.imageUrl = undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// String normalization
// ---------------------------------------------------------------------------

// normalizeAccents and foldToAscii live in api/shared/artist-slug.ts, beside artistSlug, so the
// web client folds names exactly as the server does. Re-exported for existing importers.
export { normalizeAccents, foldToAscii };

// Normalize a search query for API calls
// Removes accents and YouTube channel suffixes, but preserves spaces and basic punctuation
export function normalizeSearchQuery(query: string): string {
  return stripYouTubeChannelSuffix(normalizeAccents(query));
}

/**
 * Drop the suffix YouTube puts on a channel name: "Anthrax - Topic" (the auto-generated
 * channel for an artist's catalogue) and "FaithlessVEVO". Extension builds up to 2.9.3 send
 * the channel name from YouTube's Media Session metadata as the artist, suffix and all, so
 * every one of these came back empty and landed in the zero-result log.
 *
 * Case-sensitive on purpose — YouTube always writes them this way — and VEVO only when glued
 * to a lowercase letter or digit, so a name that merely ends in those letters is left alone.
 * A query that is nothing but the suffix is returned unchanged.
 */
export function stripYouTubeChannelSuffix(query: string): string {
  const stripped = query.replace(/\s+-\s+Topic$/, '').replace(/(?<=[a-z0-9])VEVO$/, '').trim();
  return stripped || query;
}

/**
 * Build the `query` value for a MusicBrainz artist search: a quoted Lucene phrase.
 *
 * The quotes are load-bearing. MusicBrainz is Lucene-backed, so an unquoted
 * `artist:viagra boys` parses as `artist:viagra` OR a bare `boys` — and the
 * loose token drags in whichever popular artist matches it best. Measured
 * against the live API on 2026-07-31:
 *
 *   artist:viagra boys     -> "The Beach Boys"  (score 100, wrong artist)
 *   artist:"viagra boys"   -> "Viagra Boys"     (score 100, right artist)
 *
 * The wrong hit is then correctly rejected by the name-similarity guards
 * downstream, so the whole artist silently loses enrichment — official site,
 * socials, Discogs, location, and Qobuz, which MB is now the only source of.
 * On a 20-artist sample from data/artists-manifest.json, 4 got the wrong top
 * hit unquoted and all 4 were fixed by quoting; 543 of ~790 catalog artists
 * have multi-word names.
 *
 * Embedded double quotes and backslashes would terminate or escape the phrase,
 * so they are stripped rather than escaped — no artist name needs them, and a
 * stripped character costs at most a slightly looser match, while a broken
 * phrase costs the whole query.
 */
export function musicBrainzArtistQuery(query: string): string {
  const phrase = query.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return `artist:"${phrase}"`;
}

// ---------------------------------------------------------------------------
// Name matching
// ---------------------------------------------------------------------------

export function normalizeForComparison(str: string): string {
  // First normalize accents, then lowercase and remove non-alphanumeric
  return normalizeAccents(str).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Candidate `<slug>.bandcamp.com` subdomains for an artist name, most likely first.
 *
 * Bandcamp's search page is blocked and robots-disallowed, so artist URLs are
 * found by probing these candidates and verifying the resulting page. Measured
 * recall against 3,018 known artists (docs/specs/bandcamp-coverage-research.md):
 *
 *   1 candidate  (base)          66.3%
 *   2 candidates (+strip "the")  69.3%
 *   3 candidates (+hyphenated)   71.1%
 *
 * The curve then flattens hard — eleven candidates reach only 74.8%, so probes
 * 4+ cost 8x the requests for under four points. Three is the deliberate stop.
 * (True recall is higher than these figures, ~80%, because Bandcamp itself
 * redirects some alias slugs to the right artist.)
 */
export function bandcampSlugCandidates(name: string): string[] {
  const base = normalizeForComparison(name);
  const withoutThe = normalizeForComparison(name.replace(/^\s*the\s+/i, ''));
  const hyphenated = normalizeAccents(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const candidates: string[] = [];
  for (const candidate of [base, withoutThe, hyphenated]) {
    // Bandcamp subdomains are at least 3 characters; skip empties and dupes.
    if (candidate.length >= 3 && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

// Check if two names are similar enough to be considered a match
// Returns true if names match closely (same name, or one contains the other)
export function namesMatch(name1: string, name2: string): boolean {
  const n1 = normalizeForComparison(name1);
  const n2 = normalizeForComparison(name2);

  // Exact match
  if (n1 === n2) return true;

  // One contains the other (e.g., "Kid Lightbulbs" matches "Kid Lightbulbs Music")
  if (n1.includes(n2) || n2.includes(n1)) return true;

  // Check if it's just a typo/variation (allow 1-2 char difference for short names)
  if (n1.length <= 10 && n2.length <= 10) {
    // For short names, require very close match
    const minLen = Math.min(n1.length, n2.length);
    const maxLen = Math.max(n1.length, n2.length);
    if (maxLen - minLen > 2) return false;

    // Count matching characters
    let matches = 0;
    for (let i = 0; i < minLen; i++) {
      if (n1[i] === n2[i]) matches++;
    }
    // Require 80%+ character match
    return matches >= minLen * 0.8;
  }

  return false;
}

/**
 * Whether two names are the same modulo a leading article ("Argent Grub" vs
 * "The Argent Grub").
 *
 * Deliberately much stricter than `namesMatch`: substring matching would also
 * equate "Argent" with "Rod Argent" and attach one artist's links to another.
 * Article variance is the only cross-platform naming drift safe to bridge
 * without release data to corroborate.
 */
export function namesEqualIgnoringArticles(name1: string, name2: string): boolean {
  const strip = (s: string) => normalizeForComparison(s.replace(/^\s*(the|a|an)\s+/i, ''));
  const n1 = strip(name1);
  const n2 = strip(name2);
  return n1.length > 0 && n1 === n2;
}

/**
 * Whether a URL slug is an opaque account id rather than a human-readable name
 * (e.g. Bandwagon's fallback handles like "695d15c12f0f56fdced0a5e6").
 * Such slugs must never be reconstructed into a display name.
 */
export function looksLikeOpaqueId(slug: string): boolean {
  const bare = slug.replace(/^@/, '');
  return /^[0-9a-f]{16,}$/i.test(bare) || /^\d{6,}$/.test(bare);
}

export function textMatchScore(name: string, query: string): number {
  const normName = normalizeForComparison(name);
  const normQuery = normalizeForComparison(query);
  if (normName === normQuery) return 3;
  if (normName.startsWith(normQuery)) return 2;
  if (normName.includes(normQuery)) return 1;
  return 0;
}

/**
 * Whether a MusicBrainz enrichment outcome is safe to cache.
 *
 * Two things must never be remembered as an artist's data: a failed search
 * (network error, non-2xx — we don't know anything), and a *partial*
 * enrichment where MB matched the artist but the url-rels fetch failed —
 * caching that would pin "this artist has no official site / socials" for the
 * TTL. A genuine no-match (artistName null after a successful search) IS
 * cacheable; MB really doesn't know them.
 *
 * The same goes for a bio source that didn't answer (Discogs, Wikipedia, the Bandcamp
 * page): caching that would show no bio, or a lower-priority one, for the full TTL.
 */
export function isCacheableMbResult(result: {
  searchFailed: boolean;
  artistName: string | null;
  enrichmentComplete: boolean;
  bioFetchFailed?: boolean;
  photoFetchFailed?: boolean;
}): boolean {
  if (result.searchFailed) return false;
  if (result.artistName !== null && !result.enrichmentComplete) return false;
  if (result.bioFetchFailed) return false;
  if (result.photoFetchFailed) return false;
  return true;
}

/**
 * Pick partial-match artist names out of a MusicBrainz search result list.
 *
 * MB is a real search engine (Lucene), but the pipeline historically read only
 * its top hit — so an artist whose name merely *contains* the query ("argent"
 * -> "Goodnight Argent") was invisible. These names are discovery candidates:
 * they get verified against Bandcamp before they can become results, so the
 * bar here is deliberately looser than the enrichment gate.
 *
 * `excludeName` is the artist already chosen for enrichment; suggesting them
 * again would duplicate a result.
 */
export function collectMbSuggestions(
  artists: { name: string; score: number }[],
  query: string,
  excludeName?: string | null,
): string[] {
  const queryNorm = normalizeForComparison(query);
  const excludeNorm = excludeName ? normalizeForComparison(excludeName) : null;
  if (!queryNorm) return [];

  const suggestions: string[] = [];
  const seen = new Set<string>();
  for (const artist of artists) {
    // Below 70, MB's matches stop containing the query as a name fragment and
    // start being token-soup — not worth a probe.
    if (artist.score < 70) continue;
    const norm = normalizeForComparison(artist.name);
    if (!norm || norm === queryNorm || norm === excludeNorm || seen.has(norm)) continue;
    // Only names the user could plausibly have been typing toward.
    if (textMatchScore(artist.name, query) === 0) continue;
    seen.add(norm);
    suggestions.push(artist.name);
    if (suggestions.length >= 4) break;
  }
  return suggestions;
}

// ---------------------------------------------------------------------------
// ID / identifier helpers
// ---------------------------------------------------------------------------

export function generateResultId(name: string, artist?: string): string {
  const normalized = normalizeForComparison(artist ? `${artist}-${name}` : name);
  return normalized || Math.random().toString(36).substring(2);
}

// Extract the subdomain/identifier from a platform URL for uniqueness checking
export function extractPlatformIdentifier(url: string, sourceId: SourceId): string {
  try {
    const urlObj = new URL(url);
    if (sourceId === 'bandcamp') {
      // For Bandcamp, the subdomain is the unique identifier
      // e.g., "corymiller" from "corymiller.bandcamp.com"
      const match = urlObj.hostname.match(/^([^.]+)\.bandcamp\.com$/);
      return match ? match[1] : urlObj.hostname;
    }
    // For other platforms, use the full path
    return urlObj.pathname;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Pipeline constants and helpers
// ---------------------------------------------------------------------------

// Search-only platforms: links that are just search URLs, not real presences
export const SEARCH_ONLY_PLATFORMS = new Set(['kofi', 'buymeacoffee']);
export function isSearchOnlyLink(p: { sourceId: SourceId; url: string }): boolean {
  if (SEARCH_ONLY_PLATFORMS.has(p.sourceId)) return true;
  if (p.sourceId === 'ampwall' && p.url.includes('explore?searchStyle=search')) return true;
  return false;
}

/**
 * A "go search Bandcamp yourself" placeholder rather than a real artist page.
 *
 * Kept separate from `isSearchOnlyLink`, which drives sorting and filtering across the
 * whole pipeline — Bandcamp is not a search-only platform, it just gets a search-link
 * fallback when nothing resolved.
 */
export function isBandcampSearchLink(url: string): boolean {
  return url.includes('bandcamp.com/search');
}
/**
 * The address a card is stored under when other cards in the same search share its name.
 *
 * The usual address is the name (`artistSlug`), which several artists can't share: three
 * Paracosms written to `paracosm` made one page describing two bands. So a same-name card is
 * stored at its Bandcamp account (`xparacosm`; Sofia's `paracosm`), or, with none, at its name and
 * MusicBrainz's city for it (`paracosm-orlando`). Both come out the same on every search, so the
 * same artist always lands on the same row. Null when the card has neither: it can't be told
 * apart, and gets no row.
 */
export function sameNameRecordSlug(result: Pick<AggregatedResult, 'name' | 'platforms' | 'location'>): string | null {
  const subdomain = bandcampSubdomainOf(result.platforms.find(p => p.sourceId === 'bandcamp')?.url);
  if (subdomain) return artistSlug(subdomain);
  const city = result.location?.city;
  if (city) return `${artistSlug(result.name)}-${artistSlug(city)}`;
  return null;
}

/**
 * The address (slug) each artist card in a search is stored under, decided once so the save and
 * the card's own links (page, Claim, save) agree. A card that already carries one — claimed, or
 * matched to a stored row — keeps it; a name no other card shares keeps the name; same-name cards
 * get `sameNameRecordSlug`. Null when a card can't have a row of its own, including when two
 * cards would still land on one address.
 */
export function recordSlugs(results: AggregatedResult[]): Map<AggregatedResult, string | null> {
  const artists = results.filter(r => r.type === 'artist');
  const nameCounts = new Map<string, number>();
  for (const r of artists) {
    const nameSlug = artistSlug(r.name);
    nameCounts.set(nameSlug, (nameCounts.get(nameSlug) ?? 0) + 1);
  }

  const slugs = new Map<AggregatedResult, string | null>();
  for (const r of artists) {
    const nameSlug = artistSlug(r.name);
    const nameIsShared = (nameCounts.get(nameSlug) ?? 0) > 1;
    slugs.set(r, r.claimedSlug ?? r.knownSlug ?? (nameIsShared ? sameNameRecordSlug(r) : nameSlug));
  }

  const holders = new Map<string, number>();
  for (const slug of slugs.values()) if (slug) holders.set(slug, (holders.get(slug) ?? 0) + 1);
  for (const [r, slug] of slugs) {
    if (slug && (holders.get(slug) ?? 0) > 1 && !r.claimedSlug && !r.knownSlug) slugs.set(r, null);
  }
  return slugs;
}

// Moved to api/shared so the web client's MusicBrainz merge applies the same identity rule.
export { bandcampSubdomainOf, bandcampSubdomainConflicts, sameArtistByEvidence, cardEvidence, musicBrainzEvidence };

/**
 * The artist's own Bandcamp account among links found on their official site or Linktree,
 * as an account root URL, or null.
 *
 * MusicBrainz relations go stale: Honeycrush (Brooklyn) moved to `honeycrush-online`, which
 * nothing derived from the name could guess, while MB still lists the retired `honeyyycrush`.
 * The artist's own site is the next-best word on which account is theirs. But a site also
 * links labels, collaborators and the records it is selling, so an account counts only when
 * its subdomain carries the artist's name: equal to it, or containing it ("honeycrush-online",
 * "officialjackwhite"). Containment needs a name of 4+ characters — a short one like "Ra"
 * turns up inside unrelated subdomains.
 */
export function pickArtistBandcampUrl(urls: string[], artistName: string): string | null {
  const name = normalizeForComparison(artistName);
  if (!name) return null;
  for (const url of urls) {
    const subdomain = bandcampSubdomainOf(url);
    if (!subdomain) continue;
    const squashed = subdomain.replace(/-/g, '');
    if (squashed === name || (name.length >= 4 && squashed.includes(name))) {
      return `https://${subdomain}.bandcamp.com/`;
    }
  }
  return null;
}

// Platforms where "no releases" is reliable evidence of a different artist
export const RELIABLE_RELEASE_PLATFORMS = new Set(['bandcamp']);

// Curated platforms where presence is strong verification signal, and the name-only platforms
// whose hit alone may create a card. Acid Nation is one (2026-12-12): every row in our copy of its
// catalogue is an artist page on a music store, often an artist found nowhere else. Audius isn't:
// most of its accounts are listeners and lookalikes, so like EVEN it only joins an existing card.
export const CURATED_PLATFORMS = new Set(['mirlo', 'faircamp', 'jamcoop', 'acidnation']);

/**
 * Pick the best Qobuz artist link out of a set of MusicBrainz relation URLs.
 *
 * MusicBrainz is our only source of Qobuz links: a Qobuz artist URL needs a numeric ID
 * that cannot be derived from the artist name, and every Qobuz search path is Disallow'ed
 * in their robots.txt. See docs/specs/qobuz-coverage-research.md.
 *
 * MB stores two shapes for the same artist. Prefer the www one — it is the human-readable
 * web page — and fall back to open.qobuz.com when that is all MB has.
 */
export function pickQobuzUrl(platformUrls: string[]): string | null {
  let openQobuzUrl: string | null = null;

  for (const url of platformUrls) {
    let hostname: string;
    try {
      hostname = new URL(url).hostname;
    } catch {
      continue;
    }
    if (hostname === 'www.qobuz.com' || hostname === 'qobuz.com') return url;
    if (hostname === 'open.qobuz.com' && !openQobuzUrl) openQobuzUrl = url;
  }

  return openQobuzUrl;
}

// Collect all release titles from a result's platforms into a Set
export function collectReleaseTitles(result: AggregatedResult): Set<string> {
  const titles = new Set<string>();
  for (const p of result.platforms) {
    if (p.allReleaseTitles) p.allReleaseTitles.forEach(t => titles.add(t));
    if (p.latestRelease?.title) titles.add(normalizeForComparison(p.latestRelease.title));
  }
  return titles;
}

// Reconstruct a display name from a URL slug (e.g. "ben-g" → "Ben G").
// Strips trailing numeric suffixes that platforms use for disambiguation
// (e.g. "ben-g-1" → "Ben G", not "Ben G 1").
// If an original query is provided and its normalized form matches,
// prefer the query since it preserves special characters (e.g. "Ben-G!").
export function displayNameFromSlug(slug: string, originalQuery?: string): string {
  // Strip trailing numeric segment (platform disambiguation, not part of the name)
  const cleanSlug = slug.replace(/-\d+$/, '');
  const reconstructed = cleanSlug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  if (originalQuery && normalizeForComparison(originalQuery) === normalizeForComparison(reconstructed)) {
    return originalQuery;
  }
  return reconstructed;
}

// ---------------------------------------------------------------------------
// Phase 1: Aggregate — merge same-name Bandcamp/Mirlo results
// ---------------------------------------------------------------------------

export function aggregateResults(allResults: PlatformResult[], query?: string): AggregatedResult[] {
  const resultMap = new Map<string, AggregatedResult>();

  for (const result of allResults) {
    if (result.name.startsWith('Search "')) continue;

    const baseKey = generateResultId(result.name, result.artist);
    const platformId = extractPlatformIdentifier(result.url, result.sourceId);

    if (resultMap.has(baseKey)) {
      const existing = resultMap.get(baseKey)!;
      const existingPlatform = existing.platforms.find(p => p.sourceId === result.sourceId);

      if (!existingPlatform) {
        existing.platforms.push({ sourceId: result.sourceId, url: result.url, allReleaseTitles: result.allReleaseTitles, bandLinks: result.bandLinks });
      } else {
        // Same platform type — split if different URL (different artist on same platform)
        const existingPlatformId = extractPlatformIdentifier(existingPlatform.url, existingPlatform.sourceId);
        if (existingPlatformId !== platformId) {
          const uniqueKey = `${baseKey}-${result.sourceId}-${platformId}`;
          if (!resultMap.has(uniqueKey)) {
            resultMap.set(uniqueKey, {
              id: uniqueKey,
              name: result.name,
              artist: result.artist,
              type: result.type,
              imageUrl: result.imageUrl,
              platforms: [{ sourceId: result.sourceId, url: result.url, allReleaseTitles: result.allReleaseTitles, bandLinks: result.bandLinks }],
            });
            console.log(`[Aggregation] Created separate entry for "${result.name}" - different ${result.sourceId} profile: ${platformId}`);
          }
        }
      }
      if (!existing.imageUrl && result.imageUrl) existing.imageUrl = result.imageUrl;
    } else {
      resultMap.set(baseKey, {
        id: baseKey,
        name: result.name,
        artist: result.artist,
        type: result.type,
        imageUrl: result.imageUrl,
        platforms: [{ sourceId: result.sourceId, url: result.url, allReleaseTitles: result.allReleaseTitles, bandLinks: result.bandLinks }],
      });
    }
  }

  return Array.from(resultMap.values())
    .sort((a, b) => {
      if (query) {
        const scoreA = textMatchScore(a.name, query);
        const scoreB = textMatchScore(b.name, query);
        if (scoreA !== scoreB) return scoreB - scoreA;
      }
      return b.platforms.length - a.platforms.length;
    });
}

// ---------------------------------------------------------------------------
// Phase 2: Attach Ampwall and search-only links to aggregated results
// ---------------------------------------------------------------------------

export function attachAmpwallAndSearchLinks(
  aggregated: AggregatedResult[],
  ampwallMatches: Map<string, string>,
  // artistName is null when MusicBrainz had no match — the Bandcamp relation
  // below is only trusted when it belongs to a named artist.
  mbData?: (EvidenceMusicBrainz & { artistName: string | null }) | null,
): void {
  const usedPlatformUrls = new Set<string>();

  for (const result of aggregated) {
    if (result.type !== 'artist') continue;
    const normalizedName = normalizeForComparison(result.name);

    // Ampwall: prefer API match, fall back to search URL for all artists
    if (ampwallMatches.has(normalizedName)) {
      const url = ampwallMatches.get(normalizedName)!;
      if (!usedPlatformUrls.has(url)) {
        result.platforms.push({ sourceId: 'ampwall', url });
        usedPlatformUrls.add(url);
      }
    } else {
      result.platforms.push({
        sourceId: 'ampwall',
        url: `https://ampwall.com/explore?searchStyle=search&query=${encodeURIComponent(result.name)}`,
      });
    }

    // Ko-fi and BuyMeACoffee search links for all artists
    result.platforms.push(
      { sourceId: 'kofi', url: `https://duckduckgo.com/?q=site:ko-fi.com+${encodeURIComponent(result.name)}` },
      { sourceId: 'buymeacoffee', url: 'https://buymeacoffee.com/explore-creators' },
    );

    // Bandcamp: a direct URL from MusicBrainz relations, or nothing.
    //
    // There used to be a `https://bandcamp.com/search?q=<name>` fallback here — "go search
    // Bandcamp yourself". It is gone deliberately. It claimed a presence we had not found, and
    // because it was stored as an ordinary `bandcamp` link it became indistinguishable from a
    // real artist page downstream: the release crawler dutifully derived `/music` from it and
    // got a 404 every time (#407). Saying nothing is the honest answer when the probe came back
    // absent, and it is what the probe's verdict already means.
    if (!result.platforms.some(p => p.sourceId === 'bandcamp')) {
      // Only onto a card shown to be the artist MB matched — a shared link or release title,
      // never the name alone (sameArtistByEvidence). Otherwise that artist gets their
      // Bandcamp on a card of their own instead.
      const mbBandcampUrl = mbData?.bandcampUrl && mbData.artistName &&
        normalizeForComparison(mbData.artistName) === normalizedName &&
        sameArtistByEvidence(mbData.artistName, cardEvidence(result), musicBrainzEvidence(mbData))
        ? mbData.bandcampUrl
        : undefined;

      if (mbBandcampUrl) {
        result.platforms.push({ sourceId: 'bandcamp', url: mbBandcampUrl });
      }
    }

    // Sort: real platforms first, search-only last
    result.platforms.sort((a, b) => {
      const aSearch = isSearchOnlyLink(a) ? 1 : 0;
      const bSearch = isSearchOnlyLink(b) ? 1 : 0;
      return aSearch - bSearch;
    });
  }
}

// ---------------------------------------------------------------------------
// Phase 3 pure functions
// ---------------------------------------------------------------------------

// Split results where Bandcamp has releases that don't match other platforms
export function splitSuspiciousPlatforms(aggregated: AggregatedResult[]): AggregatedResult[] {
  const disambiguated: AggregatedResult[] = [];

  for (const result of aggregated) {
    if (result.overrideMerged) {
      disambiguated.push(result);
      continue;
    }
    const withReleases = result.platforms.filter(p => p.latestRelease);
    const withoutReleases = result.platforms.filter(p => !p.latestRelease);
    const hasCurated = result.platforms.some(p => CURATED_PLATFORMS.has(p.sourceId));
    const suspicious = withoutReleases.filter(p => RELIABLE_RELEASE_PLATFORMS.has(p.sourceId));

    // No platforms have releases — nothing to compare, so nothing is in conflict.
    // A curated platform or a MusicBrainz identity match vouches for the artist
    // without needing release overlap.
    const vouchedFor = hasCurated || result.musicBrainzConfirmed === true;
    if (withReleases.length === 0) {
      result.matchConfidence = vouchedFor ? 'verified' : 'unverified';
      result.unverifiedReason = vouchedFor ? undefined : 'no-release-data';
      disambiguated.push(result);
      continue;
    }

    // Check suspicious platforms (Bandcamp with no releases) against verified release data
    if (suspicious.length > 0 && withReleases.length > 0) {
      const verifiedTitles = new Set<string>();
      for (const p of withReleases) {
        if (p.allReleaseTitles) p.allReleaseTitles.forEach(t => verifiedTitles.add(t));
        if (p.latestRelease?.title) verifiedTitles.add(normalizeForComparison(p.latestRelease.title));
      }

      const trulyUnverified: typeof suspicious = [];
      for (const platform of suspicious) {
        if (platform.allReleaseTitles?.length) {
          const hasMatch = platform.allReleaseTitles.some(t => verifiedTitles.has(t));
          if (hasMatch) {
            console.log(`[Disambiguation] "${result.name}" - ${platform.sourceId} has matching release`);
            withReleases.push(platform);
          } else {
            trulyUnverified.push(platform);
          }
        } else {
          // No release data — could be scraping failure, keep with verified
          console.log(`[Disambiguation] "${result.name}" - ${platform.sourceId} has no release data, keeping with verified result`);
          withReleases.push(platform);
        }
      }

      if (trulyUnverified.length > 0) {
        console.log(`[Disambiguation] Splitting "${result.name}": ${trulyUnverified.map(p => p.sourceId).join(', ')} have non-matching releases`);

        // Verified result keeps all platforms except the truly-unverified reliable ones
        const verifiedImageUrl = withReleases.find(p => p.latestRelease?.imageUrl)?.latestRelease?.imageUrl;
        disambiguated.push({
          id: result.id,
          name: result.name,
          artist: result.artist,
          type: result.type,
          imageUrl: verifiedImageUrl || result.imageUrl,
          platforms: [...withReleases, ...withoutReleases.filter(p => !RELIABLE_RELEASE_PLATFORMS.has(p.sourceId))],
          matchConfidence: 'verified',
        });

        // Each truly-unverified platform becomes its own result
        for (const platform of trulyUnverified) {
          disambiguated.push({
            id: `${result.id}-${platform.sourceId}`,
            name: result.name,
            artist: result.artist,
            type: result.type,
            imageUrl: result.imageUrl,
            platforms: [platform],
            matchConfidence: 'unverified',
            unverifiedReason: 'conflicting-releases',
          });
        }
        continue;
      }

      // All suspicious platforms verified or kept due to no data
      result.platforms = [...withReleases, ...withoutReleases.filter(p => !RELIABLE_RELEASE_PLATFORMS.has(p.sourceId))];
      result.matchConfidence = 'verified';
      result.unverifiedReason = undefined;
      disambiguated.push(result);
      continue;
    }

    // No suspicious platforms — keep as verified
    result.matchConfidence = 'verified';
    result.unverifiedReason = undefined;
    disambiguated.push(result);
  }

  return disambiguated;
}

// Merge same-name results only when release titles overlap
export function mergeByReleaseOverlap(disambiguated: AggregatedResult[]): AggregatedResult[] {
  const mergedMap = new Map<string, AggregatedResult>();

  for (const result of disambiguated) {
    if (result.type !== 'artist') {
      mergedMap.set(result.id, result);
      continue;
    }

    const normName = normalizeForComparison(result.name);
    const existing = [...mergedMap.values()].find(
      r => r.type === 'artist' && normalizeForComparison(r.name) === normName
    );

    if (!existing) {
      mergedMap.set(result.id, result);
      continue;
    }

    // Never merge results that share the same platform (e.g. two different Bandcamp profiles).
    // These were deliberately split during aggregation as different artists on the same platform.
    const existingSourceIds = new Set(existing.platforms.map(p => p.sourceId));
    const hasSharedPlatform = result.platforms.some(p => existingSourceIds.has(p.sourceId));
    if (hasSharedPlatform) {
      mergedMap.set(result.id, result);
      console.log(`[Merge] Keeping "${result.name}" separate - shares platform with existing result`);
      continue;
    }

    const existingTitles = collectReleaseTitles(existing);
    const incomingTitles = collectReleaseTitles(result);

    // Merge if either side has no release data, or there's overlap
    const hasOverlap = existingTitles.size === 0 || incomingTitles.size === 0 ||
      [...incomingTitles].some(t => existingTitles.has(t));

    if (hasOverlap) {
      const existingIds = new Set(existing.platforms.map(p => p.sourceId));
      for (const p of result.platforms) {
        if (!existingIds.has(p.sourceId)) {
          existing.platforms.push(p);
          existingIds.add(p.sourceId);
        }
      }
      if (!existing.imageUrl && result.imageUrl) existing.imageUrl = result.imageUrl;
      console.log(`[Merge] Merged duplicate "${result.name}" into existing result (release overlap confirmed)`);
    } else {
      mergedMap.set(result.id, result);
      console.log(`[Merge] Keeping "${result.name}" separate - no release overlap with existing result`);
    }
  }

  return Array.from(mergedMap.values());
}

// ---------------------------------------------------------------------------
// Stored-artist merge (claimed profiles + previously-resolved artists)
// ---------------------------------------------------------------------------

/**
 * Fold artists from the database into the final search results.
 *
 * Claimed profiles are the artist's own curated page: when the platforms also
 * produced a generic result under the same name (or the same name modulo a
 * leading article), the claimed card replaces it in place, keeping its
 * relevance position; an exact match on the query leads the list. Non-claimed
 * stored artists (previously resolved and persisted searches) are gap-fillers
 * only — they're appended when the name is missing entirely, and never
 * displace a result the live pipeline just verified, which is fresher. When a
 * same-name live result already exists, the stored artist's knownSlug is
 * still attached to it, so a pre-generated /artist/ page can be linked to
 * even though the live card wins on identity/freshness.
 */
export function mergeStoredArtistsIntoResults(
  results: AggregatedResult[],
  stored: AggregatedResult[],
  query: string,
): AggregatedResult[] {
  const queryNorm = normalizeForComparison(query);
  const merged = [...results];
  const seenIds = new Set<string>();

  for (let artist of stored) {
    // The exact-slug and name-contains lookups can both find the same artist.
    if (seenIds.has(artist.id)) continue;
    seenIds.add(artist.id);

    // A live result with the same name is this artist only when the two share a link or a
    // release title (sameArtistByEvidence); the name alone never decides. Otherwise it neither
    // covers this one nor inherits their page — Honeycrush in Brooklyn vs Honey Crush in
    // Orlando, the three Paracosms.
    const storedSubdomain = bandcampSubdomainOf(artist.platforms.find(p => p.sourceId === 'bandcamp')?.url);
    const storedNorm = normalizeForComparison(artist.name);
    const storedSlug = artist.claimedSlug ?? artist.knownSlug;
    const nameIsShared = results.filter(r => r.type === 'artist' && normalizeForComparison(r.name) === storedNorm).length > 1;
    const isSameArtist = (r: AggregatedResult) =>
      sameArtistByEvidence(artist.name, cardEvidence(artist), cardEvidence(r)) ||
      // A row with no Bandcamp to match on, saved at the address a same-name card is given
      // (`paracosm-orlando`), is that card's artist: the address was derived from the card.
      (nameIsShared && !storedSubdomain && !!storedSlug && storedSlug === sameNameRecordSlug(r));

    const sameNameIdx = merged.findIndex(r =>
      r.type === 'artist' &&
      r.matchConfidence !== 'claimed' &&
      (normalizeForComparison(r.name) === normalizeForComparison(artist.name) ||
        namesEqualIgnoringArticles(r.name, artist.name)) &&
      isSameArtist(r)
    );

    if (artist.matchConfidence !== 'claimed') {
      // A stored non-claimed artist only fills a hole — but if a live result
      // already covers this name, its knownSlug is worth keeping so the UI
      // can still link to the pre-generated /artist/ page.
      if (sameNameIdx !== -1) {
        const live = merged[sameNameIdx];
        // The stored row's photo too, for a live card with none: a card found only through
        // MusicBrainz has no photo of its own, while the row may hold one from an earlier search
        // or an admin. Same artist by the check above, so it is theirs.
        merged[sameNameIdx] = {
          ...live,
          knownSlug: live.knownSlug ?? artist.knownSlug,
          imageUrl: live.imageUrl ?? artist.imageUrl,
        };
      } else if (!merged.some(r => normalizeForComparison(r.name) === normalizeForComparison(artist.name) && isSameArtist(r))) {
        merged.push(artist);
      }
      continue;
    }

    // The claimed card replaces the live one. An artist who hasn't written a bio (and hasn't
    // turned bios off) still gets the one the live search found for them.
    if (sameNameIdx !== -1 && !artist.bio && !artist.bioSuppressed && merged[sameNameIdx].bio) {
      artist = { ...artist, bio: merged[sameNameIdx].bio };
    }
    if (sameNameIdx !== -1) merged.splice(sameNameIdx, 1);

    if (normalizeForComparison(artist.name) === queryNorm) {
      merged.unshift(artist);
    } else if (sameNameIdx !== -1) {
      merged.splice(sameNameIdx, 0, artist);
    } else {
      merged.push(artist);
    }
  }

  return merged;
}

// ---------------------------------------------------------------------------
// Bios
// ---------------------------------------------------------------------------

/** The MusicBrainz-sourced bio material, and which result it belongs to. */
export interface MbBioInput {
  /** The result applyEnrichmentToResults enriched, or the MB fallback card. */
  resultId: string | null;
  discogsUrl: string | null;
  officialUrl: string | null;
  discogsProfile: string | null;
  wikipediaSummary: string | null;
  wikipediaUrl: string | null;
}

/**
 * Give each live artist result its bio, in place. Run last, after disambiguation, because
 * splits and merges rebuild result objects and would drop a bio set earlier.
 *
 * Bandcamp bios attach by the result's own Bandcamp subdomain, so a bio only ever sits next
 * to the account it was read from — and the accounts in `bandcampBios` are ones the probe
 * verified or MusicBrainz lists. Discogs and Wikipedia bios describe the MusicBrainz artist,
 * so they attach only to the result MusicBrainz enriched — found by id, or by the Discogs or
 * official-site link enrichment put on it (a merge can change the id, not the links).
 * Runs after applyLinkSuppressions, so a bio never outlives the link it came from.
 *
 * Claimed cards are left alone: their bio is the artist's own, set by toStoredResult.
 */
export function attachBios(
  results: AggregatedResult[],
  bandcampBios: Map<string, string>,
  mb: MbBioInput | null,
): void {
  for (const result of results) {
    if (result.type !== 'artist' || result.matchConfidence === 'claimed') continue;

    const bandcampUrl = result.platforms.find(p => p.sourceId === 'bandcamp' && !isBandcampSearchLink(p.url))?.url;
    const subdomain = bandcampSubdomainOf(bandcampUrl);
    const bandcampBio = subdomain ? makeBio('bandcamp', bandcampBios.get(subdomain), bandcampUrl) : null;

    // The Discogs bio needs the Discogs link on the card itself: an admin suppression that
    // removed the link has said that page isn't this artist, so its bio isn't either.
    const hasMbDiscogs = mb !== null && mb.discogsUrl !== null && result.platforms.some(p => p.url === mb.discogsUrl);
    const isMbTarget = mb !== null && isMusicBrainzTarget(result, mb);

    const bio = pickBio([
      bandcampBio,
      isMbTarget && hasMbDiscogs ? makeBio('discogs', mb.discogsProfile, mb.discogsUrl) : null,
      isMbTarget ? makeBio('wikipedia', mb.wikipediaSummary, mb.wikipediaUrl) : null,
    ]);
    if (bio) result.bio = bio;
  }
}

// The result MusicBrainz enriched: by id, or by the Discogs or official-site link enrichment
// put on it (a merge can change the id, not the links).
function isMusicBrainzTarget(result: AggregatedResult, mb: MbBioInput): boolean {
  return result.id === mb.resultId ||
    (mb.discogsUrl !== null && result.platforms.some(p => p.url === mb.discogsUrl)) ||
    (mb.officialUrl !== null && result.platforms.some(p => p.url === mb.officialUrl));
}

/**
 * Give the MusicBrainz artist's card their Commons photo, in place, when it has no photo of its
 * own: a Bandcamp photo, an admin's, or the artist's own upload always wins. Run beside
 * attachBios, after disambiguation, for the same reason. Claimed cards are left alone — the
 * artist chose their picture, or chose to have none.
 */
export function attachCommonsPhoto(
  results: AggregatedResult[],
  mb: MbBioInput | null,
  photo: CommonsPhoto | null,
): void {
  if (!mb || !photo) return;
  for (const result of results) {
    if (result.type !== 'artist' || result.matchConfidence === 'claimed' || result.imageUrl) continue;
    if (isMusicBrainzTarget(result, mb)) result.commonsPhoto = photo;
  }
}

// ---------------------------------------------------------------------------
// Phase 4: filterAndSort
// ---------------------------------------------------------------------------

export function filterAndSort(results: AggregatedResult[], query: string): AggregatedResult[] {
  // Remove results that only have search-only links
  const filtered = results.filter(r =>
    r.platforms.some(p => !isSearchOnlyLink(p))
  );

  filtered.sort((a, b) => {
    const scoreA = textMatchScore(a.name, query);
    const scoreB = textMatchScore(b.name, query);
    if (scoreA !== scoreB) return scoreB - scoreA;
    if (a.matchConfidence === 'verified' && b.matchConfidence !== 'verified') return -1;
    if (a.matchConfidence !== 'verified' && b.matchConfidence === 'verified') return 1;
    return b.platforms.length - a.platforms.length;
  });

  return filtered;
}


/** The slug an artist result's page lives at, if it has one. */
export function resultPageSlug(result: AggregatedResult): string | undefined {
  return result.claimedSlug || result.knownSlug;
}

/**
 * Mark the results whose artist is taking tips, in place. `live` is null when the read failed.
 *
 * `flagOn` is the UNS-215 gate and is required rather than defaulted on purpose: while the flag
 * is off, tips are admin-only everywhere, and a default would let a new call site mark results by
 * accident. Flag off means no result is ever marked, whatever `live` says.
 */
export function attachTipsEnabled(
  results: AggregatedResult[],
  live: Set<string> | null,
  flagOn: boolean,
): void {
  if (!flagOn || !live || live.size === 0) {
    // Flag off must mean "no result is ever marked" — clear any mark a future caller's
    // reused objects might carry, rather than only skipping the marking.
    for (const result of results) delete result.tipsEnabled;
    return;
  }
  for (const result of results) {
    const slug = resultPageSlug(result);
    if (slug && live.has(slug)) result.tipsEnabled = true;
  }
}
