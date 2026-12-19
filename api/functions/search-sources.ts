import { parse } from 'node-html-parser';
import { Sentry, withSentry } from '../lib/sentry';
import { findBandcampArtist } from '../search/bandcamp-probe';
import { cacheGetOrFetch, cachePrefetch, artistCacheKey, type PrefetchedCache } from './cache';
import { getMergeOverrides, getLinkSuppressions, searchPersistSkipReason, findAcidNationArtists } from './db';
import { requestSearchPersist } from './request-persist';
import { findStoredArtists } from './stored-artists';
import { checkSentryDedup } from './ratelimit';
import { validateQuery } from './middleware';
import { endpoint } from './http/endpoint';
import { FETCH_USER_AGENT, safeFetch } from './safe-fetch';
import { getTipsLiveSlugs } from './tips-db';
import { getFeatureFlag } from './feature-flags';
import { parseMirloArtistSearch, parseAudiusUserSearch, isStrictNameMatch } from './search-parsers';
import {
  type SourceId,
  type LatestRelease,
  type PlatformResult,
  type AggregatedResult,
  type SearchResponse,
  type NameOnlyEntry,
  type SearchMode,
  normalizeSearchQuery,
  normalizeForComparison,
  namesEqualIgnoringArticles,
  isExactNameMatch,
  filterNameOnlyMapToExact,
  looksLikeOpaqueId,
  CURATED_PLATFORMS,
  collectReleaseTitles,
  aggregateResults,
  attachAmpwallAndSearchLinks,
  splitSuspiciousPlatforms,
  mergeByReleaseOverlap,
  filterAndSort,
  applyMergeOverrides,
  applyLinkSuppressions,
  attachBios,
  attachCommonsPhoto,
  mergeStoredArtistsIntoResults,
  displayNameFromSlug,
  isBandcampSearchLink,
  bandcampSubdomainOf,
  sameArtistByEvidence,
  cardEvidence,
  musicBrainzEvidence,
  attachTipsEnabled,
  resultPageSlug,
  recordSlugs,
} from './search-utils';

import {
  getMusicBrainzEnrichment,
  peekMusicBrainzEnrichment,
  musicBrainzEnrichmentCacheKey,
  homonymAsEnrichment,
  type EnrichedMusicBrainzResult,
} from './musicbrainz-enrichment';
import { SearchTimer } from './search-timing';

// Helper to fetch with timeout
async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs: number = 3000): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

// Cache TTL for platform searches (30 minutes)
const PLATFORM_CACHE_TTL = 30 * 60;

// How long a FAILED platform search is remembered. Deliberately far shorter than
// PLATFORM_CACHE_TTL: long enough that an outage doesn't make every search wait out
// the upstream timeout, short enough that a transient blip clears in a minute.
const PLATFORM_FAILURE_CACHE_TTL = 60;

// Find the artist on Bandcamp by probing candidate subdomains.
//
// bandcamp.com/search is behind a bot challenge and is Disallow'ed in Bandcamp's
// robots.txt, so this used to return [] and Phase 1 surfaced no Bandcamp results at
// all — the only Bandcamp link came from a MusicBrainz relation, or a generic
// "go search Bandcamp yourself" fallback added in attachAmpwallAndSearchLinks.
//
// The probe covers roughly twice as many artists as MusicBrainz relations alone, and
// its result is cached (negatives included), so a repeat query costs one DB read.
// See docs/specs/bandcamp-coverage-research.md.
async function searchBandcamp(query: string): Promise<PlatformResult[]> {
  const match = await findBandcampArtist(query, 3000);
  if (!match) return [];
  return [{
    sourceId: 'bandcamp',
    name: match.bandName ?? query,
    type: 'artist',
    url: match.url,
    // Carried from the /music page the probe already read, sparing
    // fetchReleasesForDisambiguation two more requests against its shared 4s budget.
    allReleaseTitles: match.releaseTitles.length > 0 ? match.releaseTitles : undefined,
    // Artist photo. aggregateResults carries imageUrl from a PlatformResult, so this is
    // what gives results a picture (Bandcamp replaced Qobuz as the image source in #325).
    imageUrl: match.imageUrl ?? undefined,
    // The artist's own sidebar bio, same page. Attached by attachBios at the very end.
    bio: match.bio || undefined,
    // The sidebar's links, same page: evidence for comparing same-name artists, never shown.
    bandLinks: match.bandLinks?.length ? match.bandLinks : undefined,
  }];
}

// How many discovered artist names get a Bandcamp probe per search. Each probe is
// up to three requests once, then cached in Supabase, so this bounds the cold case.
const MAX_CANDIDATE_PROBES = 3;

// Probe Bandcamp for artist names *other platforms* discovered.
//
// searchBandcamp derives its slugs from the query spelling, so it structurally
// cannot find an artist whose name merely contains the query: "argent" never
// probes theargentgrub.bandcamp.com. But when Mirlo, Bandwagon, or MusicBrainz
// report an artist named "The Argent Grub", probing *that name* finds the account.
// The probe's own identity + release checks still apply, so a candidate name can
// only ever attach a Bandcamp page that verifiably belongs to it.
async function probeBandcampForCandidates(
  query: string,
  candidateNames: string[],
  existingBandcampUrls: Set<string>,
): Promise<PlatformResult[]> {
  const queryNorm = normalizeForComparison(query);
  const toProbe: string[] = [];
  const seen = new Set<string>();
  for (const name of candidateNames) {
    const norm = normalizeForComparison(name);
    // The query itself was already probed by searchBandcamp.
    if (!norm || norm === queryNorm || seen.has(norm)) continue;
    seen.add(norm);
    toProbe.push(name);
    if (toProbe.length >= MAX_CANDIDATE_PROBES) break;
  }
  if (toProbe.length === 0) return [];

  const probes = await Promise.allSettled(toProbe.map(name => findBandcampArtist(name, 2500)));

  const results: PlatformResult[] = [];
  const seenUrls = new Set(existingBandcampUrls);
  for (const probe of probes) {
    if (probe.status !== 'fulfilled' || !probe.value) continue;
    const match = probe.value;
    if (!match.bandName || seenUrls.has(match.url)) continue;
    seenUrls.add(match.url);
    results.push({
      sourceId: 'bandcamp',
      name: match.bandName,
      type: 'artist',
      url: match.url,
      allReleaseTitles: match.releaseTitles.length > 0 ? match.releaseTitles : undefined,
      imageUrl: match.imageUrl ?? undefined,
      bio: match.bio || undefined,
      bandLinks: match.bandLinks?.length ? match.bandLinks : undefined,
    });
  }
  return results;
}

/**
 * Whether a link scraped from a Bandcamp page may be fetched: it has to stay on a host that page
 * was served from (the one asked for, or the custom domain it redirected to) or on bandcamp.com.
 */
export function isBandcampPageLink(link: string, ...pageUrls: string[]): boolean {
  try {
    const host = new URL(link).host;
    if (bandcampSubdomainOf(link) !== null) return true;
    return pageUrls.some(page => page !== '' && new URL(page).host === host);
  } catch {
    return false;
  }
}

// Fetch latest release from a Bandcamp artist page, then get release date from album page
// Uses /music endpoint to get full discography (base URL may redirect to a single release)
async function getBandcampLatestRelease(artistUrl: string): Promise<LatestRelease | undefined> {
  try {
    // Extract base artist URL and append /music for full discography
    const baseUrl = artistUrl.replace(/\/(music|album|track).*$/, '');
    const musicUrl = `${baseUrl}/music`;

    // safeFetch, not a plain fetch: the URL can be a MusicBrainz relation or a stored link, and
    // either may point anywhere. It sends the same User-Agent the plain fetch did.
    const response = await safeFetch(musicUrl, 3000);

    if (!response || !response.ok) return undefined;

    const html = await response.text();
    const root = parse(html);

    // Find the first music grid item (most recent release)
    const musicGridItem = root.querySelector('.music-grid-item');
    if (!musicGridItem) return undefined;

    const link = musicGridItem.querySelector('a');
    const titleEl = musicGridItem.querySelector('.title');
    const artImg = musicGridItem.querySelector('img');

    if (!link || !titleEl) return undefined;

    const href = link.getAttribute('href');
    const title = titleEl.textContent?.trim();
    const imageUrl = artImg?.getAttribute('src') || artImg?.getAttribute('data-original');

    if (!href || !title) return undefined;

    // Determine if it's an album or track based on URL
    const type: 'album' | 'track' = href.includes('/track/') ? 'track' : 'album';

    // Build full URL if relative
    const fullUrl = href.startsWith('http') ? href : new URL(href, artistUrl).toString();

    // Fetch the album/track page to get release date. The link came out of fetched markup, so it
    // is only followed where Bandcamp's own pages point: the page's host or bandcamp.com itself
    // (a label's grid links to its artists' subdomains). Anything else keeps its release, undated.
    let releaseDate: string | undefined;
    try {
      const albumResponse = isBandcampPageLink(fullUrl, musicUrl, response.url)
        ? await safeFetch(fullUrl, 3000)
        : null;

      if (albumResponse?.ok) {
        const albumHtml = await albumResponse.text();
        // Look for release date in album-info or meta tags
        // Bandcamp format: "released December 6, 2024" or in JSON-LD
        const dateMatch = albumHtml.match(/released\s+(\w+\s+\d+,\s+\d{4})/i) ||
                          albumHtml.match(/"datePublished":\s*"(\d{4}-\d{2}-\d{2})"/);
        if (dateMatch) {
          releaseDate = dateMatch[1];
        }
      }
    } catch {
      // Ignore errors fetching album page - we still have the release info
    }

    return {
      title,
      type,
      url: fullUrl,
      imageUrl: imageUrl || undefined,
      releaseDate,
    };
  } catch (error: unknown) {
    const err = error as { name?: string; message?: string };
    if (err.name !== 'AbortError') {
      console.error('Bandcamp latest release fetch error:', err.message);
    }
    return undefined;
  }
}

// Fetch all release titles from a Bandcamp artist page for disambiguation
async function getBandcampReleaseTitles(artistUrl: string): Promise<string[]> {
  try {
    const baseUrl = artistUrl.replace(/\/(music|album|track).*$/, '');
    const musicUrl = `${baseUrl}/music`;

    const response = await safeFetch(musicUrl, 3000);

    if (!response || !response.ok) return [];

    const html = await response.text();
    const root = parse(html);

    const titles: string[] = [];
    const musicGridItems = root.querySelectorAll('.music-grid-item');

    for (const item of musicGridItems) {
      const titleEl = item.querySelector('.title');
      const title = titleEl?.textContent?.trim();
      if (title) {
        titles.push(normalizeForComparison(title));
      }
      // Limit to first 20 releases for performance
      if (titles.length >= 20) break;
    }

    return titles;
  } catch {
    return [];
  }
}

// Search Bandwagon for artists by scraping search results
async function searchBandwagon(query: string): Promise<Map<string, NameOnlyEntry>> {
  const results = new Map<string, NameOnlyEntry>();
  const searchUrl = `https://bandwagon.fm/artists?q=${encodeURIComponent(query)}`;

  try {
    const response = await fetchWithTimeout(searchUrl, {
      headers: {
        'User-Agent': FETCH_USER_AGENT,
      },
    }, 3000);

    if (!response.ok) return results;

    const html = await response.text();
    const root = parse(html);
    const queryNormalized = normalizeForComparison(query);

    const artistLinks = root.querySelectorAll('a[href*="bandwagon.fm/@"]');
    const seen = new Set<string>();

    for (const link of artistLinks) {
      const href = link.getAttribute('href');
      const nameEl = link.querySelector('.bold');
      const name = nameEl?.textContent?.trim();

      if (href && name && !seen.has(href) && name.length > 0 && name.length < 100) {
        seen.add(href);
        const normalizedName = normalizeForComparison(name);

        if (normalizedName === queryNormalized ||
            normalizedName.includes(queryNormalized) ||
            queryNormalized.includes(normalizedName)) {
          if (!results.has(normalizedName)) {
            // Keep the artist's real name: Bandwagon URLs can be opaque account
            // ids (bandwagon.fm/@695d15c1...), so the slug is not a display name.
            results.set(normalizedName, { url: href, displayName: name });
          }
          if (results.size >= 10) break;
        }
      }
    }
  } catch (error: unknown) {
    const err = error as { name?: string; message?: string };
    if (err.name !== 'AbortError') {
      console.error('Bandwagon search error:', err.message);
    }
  }

  return results;
}

// Search Mirlo through its public artist search API.
//
// This used to be a bare probe of mirlo.space/<query-with-spaces-removed>, which
// could only find an artist whose URL slug happened to equal the query spelling —
// partial queries and differently-slugged artists were invisible. The API matches
// server-side (loosely; parseMirloArtistSearch re-filters), so "argent" now finds
// "The Argent Grub" at mirlo.space/the-argent-grub.
async function searchMirlo(query: string, prefetched?: Promise<PrefetchedCache>): Promise<PlatformResult[]> {
  const cacheKey = artistCacheKey('mirlo', query);
  // Set when the upstream did not answer. A failure must not be cached as
  // "this artist isn't on mirlo" -- see the shouldCache predicate below.
  let fetchFailed = false;

  const { data } = await cacheGetOrFetch<PlatformResult[]>(
    cacheKey,
    async () => {
      try {
        const response = await fetchWithTimeout(
          `https://api.mirlo.space/v1/artists?name=${encodeURIComponent(query)}`,
          {
            headers: {
              'User-Agent': 'Unstream/1.0 (+https://unstream.stream)',
              'Accept': 'application/json',
            },
          },
          3000,
        );

        if (!response.ok) { fetchFailed = true; return []; }

        const json = await response.json();
        return parseMirloArtistSearch(json, query);
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string };
        fetchFailed = true;
        if (err.name !== 'AbortError') {
          console.error('Mirlo search error:', err.message);
        }
        return [];
      }
    },
    PLATFORM_CACHE_TTL,
    // A failed fetch must not be cached as "artist not on this platform"...
    () => !fetchFailed,
    // ...but remember it briefly so an outage doesn't cost every search the timeout.
    PLATFORM_FAILURE_CACHE_TTL,
    prefetched,
  );

  return data;
}

// The Faircamp webring and Jam.coop directories are constant payloads behind every search, but
// they used to live only in module scope — so every freshly recycled function container paid
// the whole directory fetch (5s timeout) before Phase 1 could answer. They now ride the same
// Redis prefetch MGET the cached platforms do (see searchAllPlatforms), which costs no extra
// command. Only an answer the directory DID give is cached; a failure is remembered for a
// minute (failureTtlSeconds) so a down directory costs one slow search per minute, the
// middle ground cache.ts documents.
const DIRECTORY_CACHE_TTL = 30 * 60; // matches PLATFORM_CACHE_TTL: same staleness window as every other cached platform
const DIRECTORY_FAILURE_TTL = 60;
const FAIRCAMP_DIRECTORY_KEY = 'directory:faircamp';
type FaircampDirectory = Record<string, { title: string; artists: string[]; description: string }>;

async function getFaircampDirectory(prefetched: Promise<PrefetchedCache>): Promise<FaircampDirectory> {
  const { data } = await cacheGetOrFetch<{ ok: true; directory: FaircampDirectory } | { ok: false }>(
    FAIRCAMP_DIRECTORY_KEY,
    async () => {
      try {
        const response = await fetchWithTimeout('https://faircamp.webr.ing/directory.json', {}, 5000);
        if (!response.ok) return { ok: false };
        return { ok: true, directory: await response.json() as FaircampDirectory };
      } catch (error: unknown) {
        const err = error as { message?: string };
        console.error('Faircamp directory fetch error:', err.message);
        return { ok: false };
      }
    },
    DIRECTORY_CACHE_TTL,
    result => result.ok,
    DIRECTORY_FAILURE_TTL,
    prefetched,
  );
  return data.ok ? data.directory : {};
}

async function searchFaircamp(query: string, prefetched: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const results = new Map<string, NameOnlyEntry>();
  const queryLower = query.toLowerCase();

  try {
    const directory = await getFaircampDirectory(prefetched);

    for (const [domain, info] of Object.entries(directory)) {
      for (const artist of info.artists || []) {
        if (artist.toLowerCase().includes(queryLower) || queryLower.includes(artist.toLowerCase())) {
          const normalizedArtist = artist.toLowerCase().replace(/[^a-z0-9]/g, '');
          results.set(normalizedArtist, { url: `https://${domain}`, displayName: artist });
        }
      }
      if (results.size >= 10) break;
    }
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Faircamp search error:', err.message);
  }

  return results;
}

// Scrape release titles from a Faircamp artist page
// Faircamp sites use a consistent static HTML structure: div.release > a (second <a> is the title)
//
// Memoized in-process for 10 minutes: the same artist-run server was re-fetched on every search
// that reached a Faircamp-matching branch, and concurrent searches now share one in-flight
// request instead of stacking their own. Only a page the site ANSWERED is memoized — a failed
// fetch (non-ok, timeout, network error) returns [] with no memo entry, because a failed fetch
// is not "no releases" ("never cache uncertainty"); the next search tries again.
const FAIRCAMP_TITLES_TTL = 10 * 60 * 1000;
const FAIRCAMP_TITLES_MAX = 200;
const faircampTitlesCache = new Map<string, { titles: string[]; at: number }>();
const faircampTitlesInFlight = new Map<string, Promise<string[]>>();

async function getFaircampReleaseTitles(url: string): Promise<string[]> {
  const memo = faircampTitlesCache.get(url);
  if (memo && Date.now() - memo.at < FAIRCAMP_TITLES_TTL) return memo.titles;

  // Concurrent requests for the same URL join the one in-flight fetch rather than stacking.
  const inFlight = faircampTitlesInFlight.get(url);
  if (inFlight) return inFlight;

  const pending = fetchFaircampReleaseTitles(url).finally(() => faircampTitlesInFlight.delete(url));
  faircampTitlesInFlight.set(url, pending);
  return pending;
}

async function fetchFaircampReleaseTitles(url: string): Promise<string[]> {
  try {
    // Domains come from the third-party Faircamp webring directory, so this goes through
    // safeFetch: a listed domain that resolves into private space is refused.
    const response = await safeFetch(url, 4000);

    if (!response?.ok) return [];

    const html = await response.text();
    const root = parse(html);
    const titles: string[] = [];

    // Faircamp uses div.release for each release, with the second <a> containing the title text
    const releases = root.querySelectorAll('.release');
    for (const release of releases) {
      const links = release.querySelectorAll('a');
      // The second <a> in a .release div is the title link (first is the cover image link)
      if (links.length >= 2) {
        const title = links[1].textContent?.trim();
        if (title) titles.push(normalizeForComparison(title));
      }
    }

    // The page answered, so the parse — titles or none — is cacheable.
    if (titles.length > 0) {
      console.log(`[Faircamp] Found ${titles.length} releases at ${url}`);
    }
    if (faircampTitlesCache.size >= FAIRCAMP_TITLES_MAX) {
      const oldest = faircampTitlesCache.keys().next().value;
      if (oldest !== undefined) faircampTitlesCache.delete(oldest);
    }
    faircampTitlesCache.set(url, { titles, at: Date.now() });
    return titles;
  } catch (error: unknown) {
    const err = error as { name?: string; message?: string };
    if (err.name !== 'AbortError') {
      console.error(`[Faircamp] Error fetching releases from ${url}:`, err.message);
    }
    return [];
  }
}

const JAMCOOP_DIRECTORY_KEY = 'directory:jamcoop';
type JamcoopEntry = { name: string; url: string };

async function getJamcoopDirectory(prefetched: Promise<PrefetchedCache>): Promise<Map<string, JamcoopEntry>> {
  const { data } = await cacheGetOrFetch<{ ok: true; entries: [string, JamcoopEntry][] } | { ok: false }>(
    JAMCOOP_DIRECTORY_KEY,
    async () => {
      try {
        const response = await fetchWithTimeout('https://jam.coop/artists', {
          headers: {
            'User-Agent': FETCH_USER_AGENT,
          },
        }, 5000);

        if (!response.ok) return { ok: false };

        const html = await response.text();
        const root = parse(html);
        const directory = new Map<string, JamcoopEntry>();

        // Find all artist links - they follow pattern /artists/[slug]
        const artistLinks = root.querySelectorAll('a[href^="/artists/"]');

        for (const link of artistLinks) {
          const href = link.getAttribute('href');
          if (!href || href === '/artists') continue;

          // Get artist name from link text (may need to clean up whitespace)
          const name = link.textContent?.trim();
          if (!name) continue;

          const normalizedName = normalizeForComparison(name);
          if (normalizedName && !directory.has(normalizedName)) {
            directory.set(normalizedName, {
              name,
              url: `https://jam.coop${href}`,
            });
          }
        }

        console.log(`[Jam.coop] Parsed ${directory.size} artists`);
        return { ok: true, entries: [...directory.entries()] };
      } catch (error: unknown) {
        const err = error as { message?: string };
        console.error('Jam.coop directory fetch error:', err.message);
        return { ok: false };
      }
    },
    DIRECTORY_CACHE_TTL,
    result => result.ok,
    DIRECTORY_FAILURE_TTL,
    prefetched,
  );
  return data.ok ? new Map(data.entries) : new Map();
}

async function searchJamcoop(query: string, prefetched: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const results = new Map<string, NameOnlyEntry>();
  const queryNormalized = normalizeForComparison(query);

  try {
    const directory = await getJamcoopDirectory(prefetched);

    for (const [normalizedName, artist] of directory) {
      // Exact match or close match (query contains name or name contains query)
      if (normalizedName === queryNormalized ||
          normalizedName.includes(queryNormalized) ||
          queryNormalized.includes(normalizedName)) {
        results.set(normalizedName, { url: artist.url, displayName: artist.name });
      }
      if (results.size >= 10) break;
    }
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Jam.coop search error:', err.message);
  }

  return results;
}

async function searchPatreon(query: string, prefetched?: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const cacheKey = artistCacheKey('patreon', query);
  // Set when the upstream did not answer. A failure must not be cached as
  // "this artist isn't on patreon" -- see the shouldCache predicate below.
  let fetchFailed = false;

  const { data } = await cacheGetOrFetch<[string, NameOnlyEntry | string][]>(
    cacheKey,
    async () => {
      const results: [string, NameOnlyEntry][] = [];
      const seen = new Set<string>();

      try {
        const searchUrl = `https://www.patreon.com/api/search?q=${encodeURIComponent(query)}`;
        const response = await fetchWithTimeout(searchUrl, {
          headers: {
            'User-Agent': FETCH_USER_AGENT,
            'Accept': 'application/json',
          },
        }, 5000);

        if (!response.ok) { fetchFailed = true; return results; }

        const data = await response.json() as {
          data?: {
            type: string;
            attributes?: {
              creator_name?: string;
              url?: string;
            };
          }[];
        };

        const campaigns = data.data || [];

        for (const campaign of campaigns) {
          if (campaign.type === 'campaign-document' && campaign.attributes) {
            const creatorName = campaign.attributes.creator_name;
            const url = campaign.attributes.url;

            if (creatorName && url) {
              const normalizedName = normalizeForComparison(creatorName);
              if (!seen.has(normalizedName)) {
                seen.add(normalizedName);
                results.push([normalizedName, { url, displayName: creatorName }]);
              }
              const urlSlug = url.split('/').pop();
              if (urlSlug) {
                const normalizedSlug = normalizeForComparison(urlSlug);
                if (!seen.has(normalizedSlug)) {
                  seen.add(normalizedSlug);
                  results.push([normalizedSlug, { url, displayName: creatorName }]);
                }
              }
            }
          }
          if (results.length >= 20) break;
        }
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string };
        fetchFailed = true;
        if (err.name !== 'AbortError') {
          console.error('Patreon search error:', err.message);
        }
      }

      return results;
    },
    PLATFORM_CACHE_TTL,
    // A failed fetch must not be cached as "artist not on this platform"...
    () => !fetchFailed,
    // ...but remember it briefly so an outage doesn't cost every search the timeout.
    PLATFORM_FAILURE_CACHE_TTL,
    prefetched,
  );

  return coerceNameOnlyCache(data);
}

// Cache entries written before display names were carried hold a bare URL string.
// Coerce them so a deploy doesn't invalidate every warm entry; the string form
// ages out with the 30-minute platform TTL.
function coerceNameOnlyCache(data: [string, NameOnlyEntry | string][]): Map<string, NameOnlyEntry> {
  return new Map(data.map(([name, entry]) =>
    [name, typeof entry === 'string' ? { url: entry } : entry] as [string, NameOnlyEntry]
  ));
}

// Ampwall has no public search API yet, so this is still a stub: it makes no outbound
// request and returns nothing.
//
// It used to run that empty result through Redis, which cost a GET on every search — and a
// SET on every miss — to remember an answer that is a compile-time constant. Upstash bills
// per command, so that was two commands per search buying nothing. Cache it again when there
// is a real fetch here to cache, and use the same shouldCache/failure-TTL shape the other
// platforms use so a failed Ampwall call is never stored as "artist not on Ampwall".
async function searchAmpwall(_query: string): Promise<Map<string, string>> {
  // TODO: Replace with a real Ampwall API call when one exists. Expected shape:
  //   GET https://api.ampwall.com/search?q=<query> -> { artists: [{ name, url }] }
  // keyed into the map as [normalizeForComparison(name), url].
  return new Map();
}

// Search Beatport via __NEXT_DATA__ JSON embedded in search page
async function searchBeatport(query: string, prefetched?: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const cacheKey = artistCacheKey('beatport', query);
  // Set when the upstream did not answer. A failure must not be cached as
  // "this artist isn't on beatport" -- see the shouldCache predicate below.
  let fetchFailed = false;

  const { data } = await cacheGetOrFetch<[string, NameOnlyEntry | string][]>(
    cacheKey,
    async () => {
      const results: [string, NameOnlyEntry][] = [];

      try {
        const searchUrl = `https://www.beatport.com/search?q=${encodeURIComponent(query)}`;
        const response = await fetchWithTimeout(searchUrl, {
          headers: {
            'User-Agent': FETCH_USER_AGENT,
          },
        }, 5000);

        if (!response.ok) { fetchFailed = true; return results; }

        const html = await response.text();
        const root = parse(html);
        const scriptEl = root.querySelector('script#__NEXT_DATA__');
        if (!scriptEl) return results;

        const json = JSON.parse(scriptEl.textContent);
        const queries = json?.props?.pageProps?.dehydratedState?.queries;
        // Find the query result that contains artist data
        let artists: { artist_id: number; artist_name: string; slug?: string }[] | undefined;
        for (const q of queries || []) {
          const data = q?.state?.data?.artists?.data;
          if (Array.isArray(data)) {
            artists = data;
            break;
          }
        }
        if (!artists) return results;

        const queryNormalized = normalizeForComparison(query);
        const seen = new Set<string>();

        for (const artist of artists.slice(0, 10)) {
          const { artist_name, artist_id } = artist;
          if (!artist_name || !artist_id) continue;

          const normalizedName = normalizeForComparison(artist_name);

          // Strict matching: exact, query prefix, or numeric suffix variation
          const isMatch = normalizedName === queryNormalized ||
            queryNormalized.startsWith(normalizedName) ||
            (normalizedName.startsWith(queryNormalized) && /^\d*$/.test(normalizedName.slice(queryNormalized.length)));

          if (isMatch && !seen.has(normalizedName)) {
            seen.add(normalizedName);
            const slug = artist_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
            results.push([normalizedName, {
              url: `https://www.beatport.com/artist/${slug}/${artist_id}`,
              displayName: artist_name,
            }]);
          }
        }
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string };
        fetchFailed = true;
        if (err.name !== 'AbortError') {
          console.error('Beatport search error:', err.message);
        }
      }

      return results;
    },
    PLATFORM_CACHE_TTL,
    // A failed fetch must not be cached as "artist not on this platform"...
    () => !fetchFailed,
    // ...but remember it briefly so an outage doesn't cost every search the timeout.
    PLATFORM_FAILURE_CACHE_TTL,
    prefetched,
  );

  return coerceNameOnlyCache(data);
}

/**
 * Even's own site search runs on Algolia, and this is the search-only key even.biz hands to every
 * visitor's browser for it, so it isn't a secret and needs no configuration. It was hardcoded when
 * Even was added (#114) and moved to an env var in a credentials sweep (#130), after which Netlify
 * held it misspelled (ALGOLAI_API_KEY) and then not at all, so Even search was off in production
 * for months. ALGOLIA_APP_ID / ALGOLIA_API_KEY still override these if Even ever changes them.
 */
const EVEN_ALGOLIA_APP_ID = 'S64VD9CU46';
const EVEN_ALGOLIA_SEARCH_KEY = 'eea52fd4a67d03678477ffdfbad362e2';

/** Reported once per isolate, so a rejected key is one Sentry event, not one per search. */
let reportedRejectedEvenKey = false;

/**
 * Shorter than the other platforms' 5 s, on purpose. From Cloudflare Workers, Algolia's DSN host
 * gets no response at all on roughly one request in four (staging, 2026-10-23: about 7 of 28),
 * while a healthy answer takes 70–260 ms, and every search waits for its slowest platform. A
 * timeout here isn't cached as "not on Even" (fetchFailed), so the next search simply asks again.
 */
const EVEN_TIMEOUT_MS = 1500;

// Search EVEN via Algolia API (direct-to-fan marketplace)
async function searchEven(query: string, prefetched?: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const cacheKey = artistCacheKey('even', query);
  // Set when the upstream did not answer. A failure must not be cached as
  // "this artist isn't on even" -- see the shouldCache predicate below.
  let fetchFailed = false;

  const { data } = await cacheGetOrFetch<[string, NameOnlyEntry | string][]>(
    cacheKey,
    async () => {
      const results: [string, NameOnlyEntry][] = [];

      try {
        const algoliaAppId = process.env.ALGOLIA_APP_ID || EVEN_ALGOLIA_APP_ID;
        const algoliaApiKey = process.env.ALGOLIA_API_KEY || EVEN_ALGOLIA_SEARCH_KEY;

        const response = await fetchWithTimeout('https://S64VD9CU46-dsn.algolia.net/1/indexes/Artist/query', {
          method: 'POST',
          headers: {
            'X-Algolia-Application-Id': algoliaAppId,
            'X-Algolia-API-Key': algoliaApiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ query, hitsPerPage: 10 }),
        }, EVEN_TIMEOUT_MS);

        if (!response.ok) {
          fetchFailed = true;
          // A rejected key means Even rotated it: every search now skips Even, which looks just
          // like "not on Even", so say so once.
          if ((response.status === 401 || response.status === 403) && !reportedRejectedEvenKey) {
            reportedRejectedEvenKey = true;
            const message = `[EVEN] Algolia rejected the search key (HTTP ${response.status}); Even search is off`;
            console.error(message);
            Sentry.captureMessage(message, { level: 'error', tags: { platform: 'even' } });
          }
          return results;
        }

        const json = await response.json() as { hits?: { name?: string; slug?: string; username?: string }[] };
        const queryNormalized = normalizeForComparison(query);
        const seen = new Set<string>();

        for (const hit of json.hits || []) {
          const name = hit.name;
          const slug = hit.slug || hit.username;
          if (!name || !slug) continue;

          const normalizedName = normalizeForComparison(name);

          // Strict matching: exact, query prefix, or numeric suffix variation
          const isMatch = normalizedName === queryNormalized ||
            queryNormalized.startsWith(normalizedName) ||
            (normalizedName.startsWith(queryNormalized) && /^\d*$/.test(normalizedName.slice(queryNormalized.length)));

          if (isMatch && !seen.has(normalizedName)) {
            seen.add(normalizedName);
            results.push([normalizedName, { url: `https://even.biz/artists/${slug}`, displayName: name }]);
          }
        }
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string };
        fetchFailed = true;
        if (err.name !== 'AbortError') {
          console.error('EVEN search error:', err.message);
        }
      }

      return results;
    },
    PLATFORM_CACHE_TTL,
    // A failed fetch must not be cached as "artist not on this platform"...
    () => !fetchFailed,
    // ...but remember it briefly so an outage doesn't cost every search the timeout.
    PLATFORM_FAILURE_CACHE_TTL,
    prefetched,
  );

  return coerceNameOnlyCache(data);
}

/**
 * Audius's public API answers in 150–600 ms; the default 3 s would let one slow answer hold up
 * the whole search. A timeout isn't cached as "not on Audius" (fetchFailed).
 */
const AUDIUS_TIMEOUT_MS = 2000;

// Search Audius through its public, keyless API (https://docs.audius.org). `app_name` is how
// Audius attributes API traffic; it is not a credential.
async function searchAudius(query: string, prefetched?: Promise<PrefetchedCache>): Promise<Map<string, NameOnlyEntry>> {
  const cacheKey = artistCacheKey('audius', query);
  // Set when the upstream did not answer. A failure must not be cached as
  // "this artist isn't on Audius" -- see the shouldCache predicate below.
  let fetchFailed = false;

  const { data } = await cacheGetOrFetch<[string, NameOnlyEntry | string][]>(
    cacheKey,
    async () => {
      try {
        const url = `https://api.audius.co/v1/users/search?query=${encodeURIComponent(query)}&app_name=unstream`;
        const response = await fetchWithTimeout(url, {
          headers: { 'User-Agent': FETCH_USER_AGENT, Accept: 'application/json' },
        }, AUDIUS_TIMEOUT_MS);
        if (!response.ok) {
          fetchFailed = true;
          console.error(`Audius search failed: HTTP ${response.status}`);
          return [];
        }
        const json: unknown = await response.json();
        // An answer without a `data` array isn't "no artists": Audius changed its shape.
        if (!Array.isArray((json as { data?: unknown })?.data)) {
          fetchFailed = true;
          const shouldCapture = await checkSentryDedup('audius:unexpected-shape', 24 * 60 * 60);
          if (shouldCapture) {
            Sentry.captureMessage('[Audius] user search answered without a data array', {
              level: 'warning',
              tags: { platform: 'audius' },
            });
          }
          return [];
        }
        return parseAudiusUserSearch(json, query);
      } catch (error: unknown) {
        const err = error as { name?: string; message?: string };
        fetchFailed = true;
        if (err.name !== 'AbortError') {
          console.error('Audius search error:', err.message);
        }
        return [];
      }
    },
    PLATFORM_CACHE_TTL,
    // A failed fetch must not be cached as "artist not on this platform"...
    () => !fetchFailed,
    // ...but remember it briefly so an outage doesn't cost every search the timeout.
    PLATFORM_FAILURE_CACHE_TTL,
    prefetched,
  );

  return coerceNameOnlyCache(data);
}

// Search Acid Nation through our copy of its catalogue (acidnation_artists, refreshed weekly from
// its sitemap by scripts/acidnation-index-refresh.ts): the site has no search endpoint to ask.
// A database read, not a fetch, so no Redis cache and no command against the Upstash budget. A
// failed read throws, so the search lists Acid Nation among the sources that didn't answer.
async function searchAcidNation(query: string): Promise<Map<string, NameOnlyEntry>> {
  const queryNorm = normalizeForComparison(query);
  const rows = await findAcidNationArtists(queryNorm);
  const results = new Map<string, NameOnlyEntry>();
  for (const row of rows) {
    // The exact name or the name plus digits only, never a shorter name the query starts with:
    // an Acid Nation hit can make a card on its own, and "Big" is not "Big Thief".
    const isMatch = row.name_norm.startsWith(queryNorm) && isStrictNameMatch(row.name_norm, queryNorm);
    if (!isMatch || results.has(row.name_norm)) continue;
    results.set(row.name_norm, {
      url: `https://acidnation.com/artist/${encodeURIComponent(row.slug)}`,
      displayName: row.name,
    });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Phase 3: Fetch releases & disambiguate
// ---------------------------------------------------------------------------

/**
 * Fetch Bandcamp release data used for disambiguation, bounded by one shared 4s race.
 */
async function fetchReleasesForDisambiguation(
  aggregated: AggregatedResult[],
): Promise<void> {
  const promises: Promise<void>[] = [];

  for (const result of aggregated) {
    if (result.type !== 'artist') continue;

    const bc = result.platforms.find(p => p.sourceId === 'bandcamp');
    if (bc) {
      promises.push(getBandcampLatestRelease(bc.url).then(r => { if (r) bc.latestRelease = r; }));
      // Skip when the probe already supplied titles — these fetches share one 4s race,
      // so a redundant request costs another artist its release data.
      if (!bc.allReleaseTitles || bc.allReleaseTitles.length === 0) {
        promises.push(getBandcampReleaseTitles(bc.url).then(t => { if (t.length > 0) bc.allReleaseTitles = t; }));
      }
    }
  }

  await Promise.race([
    Promise.allSettled(promises),
    new Promise(resolve => setTimeout(resolve, 4000)),
  ]);
}

// ---------------------------------------------------------------------------
// Phase 4: Attach deferred name-only platforms & final filter/sort
// ---------------------------------------------------------------------------

async function attachNameOnlyPlatforms(
  merged: AggregatedResult[],
  nameOnlyMaps: [string, Map<string, NameOnlyEntry>][],
): Promise<void> {
  // Step 1: Group all name-only platform matches by normalized artist name.
  // This ensures Faircamp + Jamcoop + Bandwagon for the same artist travel together.
  // Also track display names from the original match maps.
  const groupedByName = new Map<string, { sourceId: string; url: string }[]>();
  const displayNames = new Map<string, string>(); // normalizedName -> best display name
  for (const [platformId, matchMap] of nameOnlyMaps) {
    for (const [normalizedName, entry] of matchMap) {
      if (!groupedByName.has(normalizedName)) groupedByName.set(normalizedName, []);
      groupedByName.get(normalizedName)!.push({ sourceId: platformId, url: entry.url });
      // Prefer the name the platform actually displayed; reconstruct from the URL
      // slug only as a fallback, and never from an opaque account id — that's how
      // "@695d15c12f0f56fdced0a5e6" once shipped as a result name.
      if (entry.displayName) {
        displayNames.set(normalizedName, entry.displayName);
      } else if (!displayNames.has(normalizedName)) {
        try {
          const urlObj = new URL(entry.url);
          const slug = urlObj.pathname.split('/').filter(Boolean).pop() || '';
          if (slug && !looksLikeOpaqueId(slug)) {
            displayNames.set(normalizedName, displayNameFromSlug(slug));
          }
        } catch { /* ignore */ }
      }
    }
  }

  // Step 1.5: Faircamp title fetches gate the two slowest branches below, and they used to run
  // one name group at a time — serially, up to 4s each, with no shared deadline (Phase 3 wraps
  // its Bandcamp fetches in one 4s race; this loop had nothing). Whether a group needs its
  // Faircamp titles is decidable from `merged` alone, so decide it for every group up front and
  // start those fetches now: they share one 4s window instead of stacking, and the loop below
  // awaits the results in its original order. A group this misjudges (an earlier group pushed a
  // new same-name result, changing its matching) fetches inline like before — the decision logic
  // below always runs on live state, so only the fetch starts early, never a conclusion.
  const faircampTitlesPromises = new Map<string, Promise<string[]>>();
  for (const [normalizedName, platforms] of groupedByName) {
    let matching = merged.filter(
      r => r.type === 'artist' && normalizeForComparison(r.name) === normalizedName
    );
    if (matching.length === 0) {
      const displayName = displayNames.get(normalizedName);
      if (displayName) {
        matching = merged.filter(
          r => r.type === 'artist' && namesEqualIgnoringArticles(r.name, displayName)
        );
      }
    }
    if (matching.length === 1) continue; // unambiguous — the loop attaches without a fetch
    const toAttach = platforms.filter(
      p => !matching.some(r => r.platforms.some(rp => rp.sourceId === p.sourceId))
    );
    if (matching.length === 0 && !toAttach.some(p => CURATED_PLATFORMS.has(p.sourceId))) continue;
    const faircampEntry = toAttach.find(p => p.sourceId === 'faircamp');
    if (faircampEntry && !faircampTitlesPromises.has(faircampEntry.url)) {
      faircampTitlesPromises.set(faircampEntry.url, getFaircampReleaseTitles(faircampEntry.url));
    }
  }

  // Step 2: For each artist name group, attach or create a new result
  for (const [normalizedName, platforms] of groupedByName) {
    let matching = merged.filter(
      r => r.type === 'artist' && normalizeForComparison(r.name) === normalizedName
    );
    // No exact-name result: platforms disagree about leading articles often enough
    // ("Argent Grub" on Bandwagon, "The Argent Grub" on Bandcamp) that a hit is
    // also accepted when the names differ only by one. Anything looser than that
    // (substring, prefix) would attach one artist's links to another.
    if (matching.length === 0) {
      const displayName = displayNames.get(normalizedName);
      if (displayName) {
        matching = merged.filter(
          r => r.type === 'artist' && namesEqualIgnoringArticles(r.name, displayName)
        );
      }
    }

    // Filter out platforms already present on any matching result
    const toAttach = platforms.filter(
      p => !matching.some(r => r.platforms.some(rp => rp.sourceId === p.sourceId))
    );
    if (toAttach.length === 0) continue;

    // Unambiguous: only one result with this name
    if (matching.length === 1) {
      for (const p of toAttach) {
        matching[0].platforms.push({ sourceId: p.sourceId as SourceId, url: p.url });
      }
      continue;
    }

    if (matching.length === 0) {
      // No existing results — only create a new result if we have at least one curated platform.
      // Patreon returns fuzzy search results that often don't match by name, so Patreon alone
      // should never create a new result.
      const hasCuratedPlatform = toAttach.some(p => CURATED_PLATFORMS.has(p.sourceId));
      if (!hasCuratedPlatform) {
        console.log(`[Deferred Attach] Skipping "${normalizedName}" — no curated platform, no existing result`);
        continue;
      }

      const displayName = displayNames.get(normalizedName) || normalizedName;
      const faircampEntry = toAttach.find(p => p.sourceId === 'faircamp');

      const newResult: AggregatedResult = {
        id: `nameonly-${normalizedName}`,
        name: displayName,
        type: 'artist',
        platforms: toAttach.map(p => ({ sourceId: p.sourceId as SourceId, url: p.url })),
        matchConfidence: 'unverified',
        unverifiedReason: 'no-release-data',
      };

      // If we have Faircamp, fetch releases to seed the result
      if (faircampEntry) {
        const titles = await (faircampTitlesPromises.get(faircampEntry.url) ?? getFaircampReleaseTitles(faircampEntry.url));
        if (titles.length > 0) {
          const fcPlatform = newResult.platforms.find(p => p.sourceId === 'faircamp');
          if (fcPlatform) fcPlatform.allReleaseTitles = titles;
          newResult.matchConfidence = 'verified';
          newResult.unverifiedReason = undefined;
        }
      }

      merged.push(newResult);
      console.log(`[Deferred Attach] Created new result for "${displayName}" with ${toAttach.map(p => p.sourceId).join(', ')}`);
      continue;
    }

    // Ambiguous: multiple same-name results exist after disambiguation.
    // Use Faircamp release data to find the right match.
    const faircampPlatform = toAttach.find(p => p.sourceId === 'faircamp');
    let faircampTitles: string[] = [];

    if (faircampPlatform) {
      faircampTitles = await (faircampTitlesPromises.get(faircampPlatform.url) ?? getFaircampReleaseTitles(faircampPlatform.url));
    }

    if (faircampTitles.length > 0) {
      // Compare Faircamp releases against each existing result
      let bestResult: AggregatedResult | null = null;
      let bestOverlap = 0;

      for (const result of matching) {
        const resultTitles = collectReleaseTitles(result);
        if (resultTitles.size === 0) continue;

        const overlap = faircampTitles.filter(t => resultTitles.has(t)).length;
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestResult = result;
        }
      }

      if (bestResult && bestOverlap > 0) {
        // Found a match — attach all platforms in this group to that result
        for (const p of toAttach) {
          bestResult.platforms.push({ sourceId: p.sourceId as SourceId, url: p.url });
        }
        // Store Faircamp release titles for future disambiguation
        const fcPlatform = bestResult.platforms.find(p => p.sourceId === 'faircamp');
        if (fcPlatform) fcPlatform.allReleaseTitles = faircampTitles;
        console.log(`[Deferred Attach] Faircamp releases matched "${bestResult.name}" (${bestOverlap} overlapping titles) — attached ${toAttach.map(p => p.sourceId).join(', ')}`);
      } else {
        // No release overlap with any existing result — this is a DIFFERENT artist.
        // Create a new result with all the name-only platforms.
        // Reconstruct a display name from the first matching result (they share the same name)
        const displayName = matching[0].name;
        const newResult: AggregatedResult = {
          id: `nameonly-${normalizedName}-${Date.now()}`,
          name: displayName,
          type: 'artist',
          platforms: toAttach.map(p => ({ sourceId: p.sourceId as SourceId, url: p.url })),
          matchConfidence: 'verified',
        };
        // Seed Faircamp release titles
        const fcPlatform = newResult.platforms.find(p => p.sourceId === 'faircamp');
        if (fcPlatform) fcPlatform.allReleaseTitles = faircampTitles;

        merged.push(newResult);
        console.log(`[Deferred Attach] No release overlap — created new result for "${displayName}" with ${toAttach.map(p => p.sourceId).join(', ')} (${faircampTitles.length} Faircamp releases)`);
      }
    } else {
      // No Faircamp data available for disambiguation.
      // Only create a separate result if we have curated platforms — otherwise skip.
      const hasCuratedPlatform = toAttach.some(p => CURATED_PLATFORMS.has(p.sourceId));
      if (hasCuratedPlatform) {
        const displayName = matching[0].name;
        const newResult: AggregatedResult = {
          id: `nameonly-${normalizedName}-${Date.now()}`,
          name: displayName,
          type: 'artist',
          platforms: toAttach.map(p => ({ sourceId: p.sourceId as SourceId, url: p.url })),
          matchConfidence: 'unverified',
          unverifiedReason: 'no-release-data',
        };
        merged.push(newResult);
        console.log(`[Deferred Attach] Ambiguous "${displayName}" with no Faircamp data — created separate result with ${toAttach.map(p => p.sourceId).join(', ')}`);
      } else {
        console.log(`[Deferred Attach] Skipping ambiguous "${normalizedName}" — no Faircamp data, no curated platform`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
/**
 * Did MusicBrainz give us a rich answer for this artist — a confirmed name plus at
 * least one real destination?
 *
 * A name-only hit isn't enough: the card it produces is nothing but search links,
 * and calling that verified would overclaim. But once MB hands over an official
 * site, a Discogs page, a Qobuz page or a social profile, it has told us who the
 * artist is and where to find them, which is the question "verified" answers.
 */
function musicBrainzConfirmsIdentity(mbData: EnrichedMusicBrainzResult): boolean {
  if (!mbData.artistName) return false;
  return Boolean(
    mbData.officialUrl ||
    mbData.discogsUrl ||
    mbData.qobuzUrl ||
    (mbData.socialLinks && mbData.socialLinks.length > 0)
  );
}

/**
 * Phase 2.2: the card for a MusicBrainz artist who isn't any of the platform results —
 * nothing came back under their name, or only same-name strangers did. This ensures
 * prominent artists (like King Gizzard & the Lizard Wizard) are findable even when they're
 * not on any of our indie platforms, and that a homonym isn't dropped for want of a card.
 * Returns the id of the result that now carries the MB artist, or null when an existing
 * result already does.
 */
function addMusicBrainzCard(
  aggregated: AggregatedResult[],
  mbData: EnrichedMusicBrainzResult,
  id: string,
): string | null {
  if (mbData.artistName === null) return null;
  const mbNorm = normalizeForComparison(mbData.artistName);
  // Only a card shown to be this artist (a shared link or release title) covers them. A
  // same-name card without that evidence may be someone else, and counting it would leave
  // the artist with no card at all after Phase 2.1 refused to enrich it.
  const sameNameCards = aggregated.filter(r => r.type === 'artist' && normalizeForComparison(r.name) === mbNorm);
  const evidence = musicBrainzEvidence(mbData);
  if (sameNameCards.some(r => sameArtistByEvidence(mbData.artistName!, cardEvidence(r), evidence))) return null;
  // MusicBrainz knows nothing to link beyond the name: a card for it would only sit beside the
  // same-name card as a lookalike, with nowhere to send a fan.
  if (sameNameCards.length > 0 && !musicBrainzGaveLinks(mbData)) return null;

  const mbPlatforms = [];
  // Bandcamp only when MusicBrainz gave us a real artist URL. No search-link fallback —
  // see the note in attachAmpwallAndSearchLinks: a placeholder here is stored as an
  // ordinary bandcamp link and later crawled as if it were an artist page.
  if (mbData.bandcampUrl) {
    mbPlatforms.push({ sourceId: 'bandcamp' as SourceId, url: mbData.bandcampUrl });
  }
  mbPlatforms.push(
    { sourceId: 'ampwall' as SourceId, url: `https://ampwall.com/explore?searchStyle=search&query=${encodeURIComponent(mbData.artistName)}` },
    { sourceId: 'subvert' as SourceId, url: `https://www.subvert.fm/discover?q=${encodeURIComponent(mbData.artistName)}&type=artist` },
    { sourceId: 'kofi' as SourceId, url: `https://duckduckgo.com/?q=site:ko-fi.com+${encodeURIComponent(mbData.artistName)}` },
    { sourceId: 'buymeacoffee' as SourceId, url: 'https://buymeacoffee.com/explore-creators' },
  );
  // Add official site, Discogs, social links from enrichment
  if (mbData.officialUrl) {
    mbPlatforms.push({ sourceId: 'officialsite' as SourceId, url: mbData.officialUrl });
  }
  if (mbData.discogsUrl) {
    mbPlatforms.push({ sourceId: 'discogs' as SourceId, url: mbData.discogsUrl });
  }
  if (mbData.qobuzUrl) {
    mbPlatforms.push({ sourceId: 'qobuz' as SourceId, url: mbData.qobuzUrl });
  }
  if (mbData.socialLinks && mbData.socialLinks.length > 0) {
    for (const social of mbData.socialLinks) {
      if (!mbPlatforms.some(p => p.sourceId === social.platform)) {
        mbPlatforms.push({ sourceId: social.platform as SourceId, url: social.url });
      }
    }
  }
  // Sort: direct links before search-only
  const searchOnly = new Set(['ampwall', 'subvert', 'kofi', 'buymeacoffee', 'bandcamp']);
  mbPlatforms.sort((a, b) => {
    const aSearch = searchOnly.has(a.sourceId) && (a.url.includes('/search?') || a.url.includes('duckduckgo') || a.url.includes('/explore') || a.url.includes('/discover')) ? 1 : 0;
    const bSearch = searchOnly.has(b.sourceId) && (b.url.includes('/search?') || b.url.includes('duckduckgo') || b.url.includes('/explore') || b.url.includes('/discover')) ? 1 : 0;
    return aSearch - bSearch;
  });

  // This card exists because MusicBrainz knows the artist and our platforms
  // don't. When MB also handed over their real links, that is the verification
  // — there are no releases to cross-check and nothing to cross-check against.
  const mbConfirmed = musicBrainzConfirmsIdentity(mbData);
  const mbResult: AggregatedResult = {
    id,
    name: mbData.artistName,
    type: 'artist',
    platforms: mbPlatforms,
    matchConfidence: mbConfirmed ? 'verified' : 'unverified',
    unverifiedReason: mbConfirmed ? undefined : 'no-release-data',
    musicBrainzConfirmed: mbConfirmed,
    location: mbData.location,
    // From the Bandcamp page this card links; `?? undefined` for cache entries from before.
    imageUrl: mbData.bandcampUrl ? mbData.bandcampImageUrl ?? undefined : undefined,
    wikipediaSummary: mbData.wikipediaSummary || undefined,
    wikipediaUrl: mbData.wikipediaUrl || undefined,
  };
  aggregated.push(mbResult);
  return mbResult.id;
}

/** MusicBrainz handed over at least one real link for the artist, not just their name. */
function musicBrainzGaveLinks(mbData: EnrichedMusicBrainzResult): boolean {
  return !!(mbData.bandcampUrl || mbData.officialUrl || mbData.qobuzUrl || mbData.socialLinks.length > 0);
}

/**
 * Whether another artist by the name gets a card of their own: only with somewhere to support
 * or find them — a Bandcamp, an official site, Qobuz. Socials alone don't: the Sofia Paracosm's
 * MusicBrainz entry lists only an Instagram, not the Bandcamp the probe already found, so a card
 * for it would be a second Sofia card beside theirs.
 */
function homonymWorthACard(mbData: EnrichedMusicBrainzResult): boolean {
  return !!(mbData.bandcampUrl || mbData.officialUrl || mbData.qobuzUrl);
}

// ---------------------------------------------------------------------------
// Apply enrichment data to aggregated results (adds officialsite, discogs, social links, etc.)
// Returns the id of the result it enriched, or null — attachBios needs to know which card
// MusicBrainz's Discogs and Wikipedia bios describe.
function applyEnrichmentToResults(
  aggregated: AggregatedResult[],
  mbData: EnrichedMusicBrainzResult,
): string | null {
  if (!mbData.artistName) {
    // MB-miss path: no confirmed identity, but may still have location from Bandcamp/Mirlo fallback
    if (!mbData.location) return null;
    const queryNorm = normalizeForComparison(mbData.query);
    const exactIdx = aggregated.findIndex(r => r.type === 'artist' && normalizeForComparison(r.name) === queryNorm);
    const bestIdx = exactIdx !== -1 ? exactIdx : aggregated.findIndex(r => r.type === 'artist');
    if (bestIdx === -1) return null;
    aggregated[bestIdx].location = mbData.location;
    return null;
  }

  const mbNormalized = normalizeForComparison(mbData.artistName);
  const mbEvidence = musicBrainzEvidence(mbData);

  // Find which results match the MusicBrainz artist name
  const matchingIndices: number[] = [];
  for (let i = 0; i < aggregated.length; i++) {
    const result = aggregated[i];
    if (result.type !== 'artist') continue;
    const resultNormalized = normalizeForComparison(result.name);
    const isMatch =
      resultNormalized === mbNormalized ||
      (resultNormalized.includes(mbNormalized) && mbNormalized.length > resultNormalized.length * 0.7) ||
      (mbNormalized.includes(resultNormalized) && resultNormalized.length > mbNormalized.length * 0.7);
    if (!isMatch) continue;

    // The name is never enough: without a shared link or release title the card may be a
    // same-name stranger (Honeycrush / Honey Crush, the three Paracosms), and enriching it
    // would graft the MB artist's location, socials and Wikipedia entry onto them.
    if (!sameArtistByEvidence(mbData.artistName, cardEvidence(result), mbEvidence)) {
      console.log(`[MusicBrainz] "${result.name}" is not shown to be the "${mbData.artistName}" MB matched — not enriching`);
      continue;
    }

    matchingIndices.push(i);
  }

  // Disambiguate using MB platform URLs
  let bestMatchIndex = -1;
  if (matchingIndices.length === 1) {
    bestMatchIndex = matchingIndices[0];
  } else if (matchingIndices.length > 1) {
    const mbPlatformUrls = mbData.platformUrls || [];

    if (mbPlatformUrls.length > 0) {
      const normalizedMbUrls = new Set(mbPlatformUrls.map(u => u.replace(/\/+$/, '').toLowerCase()));

      for (const idx of matchingIndices) {
        const r = aggregated[idx];
        const hasDirectMatch = r.platforms.some(p => {
          const normalized = p.url.replace(/\/+$/, '').toLowerCase();
          return normalizedMbUrls.has(normalized);
        });
        if (hasDirectMatch) {
          bestMatchIndex = idx;
          break;
        }
      }
    }

    if (bestMatchIndex === -1) {
      let bestScore = -1;
      for (const idx of matchingIndices) {
        const r = aggregated[idx];
        const confidenceScore = r.matchConfidence === 'claimed' ? 100 : r.matchConfidence === 'verified' ? 50 : 0;
        const platformScore = r.platforms.filter(p => !['kofi', 'buymeacoffee', 'ampwall'].includes(p.sourceId)).length;
        const score = confidenceScore + platformScore;
        if (score > bestScore) {
          bestScore = score;
          bestMatchIndex = idx;
        }
      }
    }
  }

  if (bestMatchIndex === -1) return null;

  const result = aggregated[bestMatchIndex];
  // MB picked this result out of the same-name candidates and is about to attach
  // the artist's real links to it — that is an identity match, not a guess.
  if (musicBrainzConfirmsIdentity(mbData)) {
    result.musicBrainzConfirmed = true;
  }
  const newPlatforms = [...result.platforms];

  // Add official site if available and not already present
  if (mbData.officialUrl && !newPlatforms.some(p => p.sourceId === 'officialsite')) {
    newPlatforms.push({ sourceId: 'officialsite' as SourceId, url: mbData.officialUrl });
  }

  // Add Discogs if available and not already present
  if (mbData.discogsUrl && !newPlatforms.some(p => p.sourceId === 'discogs')) {
    newPlatforms.push({ sourceId: 'discogs' as SourceId, url: mbData.discogsUrl });
  }

  // Add Qobuz if available and not already present. MB relations are the only source of
  // Qobuz links — the artist URL needs an unguessable numeric ID and every Qobuz search
  // path is robots-disallowed. Authoritative by construction, so no validation needed.
  if (mbData.qobuzUrl && !newPlatforms.some(p => p.sourceId === 'qobuz')) {
    newPlatforms.push({ sourceId: 'qobuz' as SourceId, url: mbData.qobuzUrl });
  }

  // Add library services for artists with pre-2005 releases
  if (mbData.hasPre2005Release) {
    if (!newPlatforms.some(p => p.sourceId === 'hoopla')) {
      newPlatforms.push({
        sourceId: 'hoopla' as SourceId,
        url: `https://www.hoopladigital.com/search?q=${encodeURIComponent(result.name)}&type=music`,
      });
    }
    if (!newPlatforms.some(p => p.sourceId === 'freegal')) {
      newPlatforms.push({
        sourceId: 'freegal' as SourceId,
        url: `https://www.freegalmusic.com/search-page/${encodeURIComponent(result.name)}`,
      });
    }
  }

  // Add social links if available
  if (mbData.socialLinks && mbData.socialLinks.length > 0) {
    for (const social of mbData.socialLinks) {
      const existingIndex = newPlatforms.findIndex(p => p.sourceId === social.platform);
      if (existingIndex === -1) {
        newPlatforms.push({ sourceId: social.platform as SourceId, url: social.url });
      } else {
        const existingUrl = newPlatforms[existingIndex].url.toLowerCase();
        const isExistingSearchUrl = existingUrl.includes('duckduckgo.com') ||
          existingUrl.includes('/search') ||
          existingUrl.includes('?q=') ||
          existingUrl.includes('?query=') ||
          existingUrl.includes('/explore');
        if (isExistingSearchUrl) {
          newPlatforms[existingIndex] = { sourceId: social.platform as SourceId, url: social.url };
        }
      }
    }
  }

  // Add Bandcamp URL from MB platform relations if available
  if (mbData.platformUrls && mbData.platformUrls.length > 0) {
    const bandcampUrl = mbData.platformUrls.find(u => {
      try { return new URL(u).hostname.endsWith('.bandcamp.com'); } catch { return false; }
    });
    if (bandcampUrl) {
      const existingBandcamp = newPlatforms.findIndex(p => p.sourceId === 'bandcamp');
      if (existingBandcamp === -1) {
        newPlatforms.push({ sourceId: 'bandcamp' as SourceId, url: bandcampUrl });
      } else if (isBandcampSearchLink(newPlatforms[existingBandcamp].url)) {
        // Only a "go search Bandcamp yourself" placeholder is worth replacing.
        newPlatforms[existingBandcamp] = { sourceId: 'bandcamp' as SourceId, url: bandcampUrl };
      }
      // Otherwise the existing link came from the probe, which fetched the page and
      // verified the account's identity against the query. An MB relation is a stored
      // string nobody re-checked. Overwriting the verified one with it was how a fan
      // searching "Honeycrush" got sent to a Bandcamp signup form.
    }

    // Add Subvert URL from MB platform relations if available
    const subvertUrl = mbData.platformUrls.find(u => {
      try { const h = new URL(u).hostname; return h === 'www.subvert.fm' || h === 'subvert.fm'; } catch { return false; }
    });
    if (subvertUrl) {
      newPlatforms.push({ sourceId: 'subvert' as SourceId, url: subvertUrl });
    }
  }

  // Sort platforms: real platforms first, then official, then social, then search-only
  const searchOnlyPlatforms = new Set(['ampwall', 'subvert', 'kofi', 'buymeacoffee', 'bandcamp']);
  const officialPlatforms = new Set(['officialsite', 'discogs', 'hoopla', 'freegal']);
  const socialPlatforms = new Set(['instagram', 'facebook', 'tiktok', 'youtube', 'threads', 'bluesky', 'mastodon', 'peertube']);

  newPlatforms.sort((a, b) => {
    const aIsSocial = socialPlatforms.has(a.sourceId);
    const bIsSocial = socialPlatforms.has(b.sourceId);
    if (aIsSocial && !bIsSocial) return 1;
    if (!aIsSocial && bIsSocial) return -1;
    if (aIsSocial && bIsSocial) {
      const order = ['instagram', 'tiktok', 'youtube', 'peertube', 'threads', 'bluesky', 'mastodon', 'facebook'];
      return order.indexOf(a.sourceId) - order.indexOf(b.sourceId);
    }

    const aIsOfficial = officialPlatforms.has(a.sourceId);
    const bIsOfficial = officialPlatforms.has(b.sourceId);
    if (aIsOfficial && bIsOfficial) {
      const order = ['officialsite', 'discogs', 'hoopla', 'freegal'];
      return order.indexOf(a.sourceId) - order.indexOf(b.sourceId);
    }
    if (aIsOfficial) return 1;
    if (bIsOfficial) return -1;
    const aIsSearchOnly = searchOnlyPlatforms.has(a.sourceId);
    const bIsSearchOnly = searchOnlyPlatforms.has(b.sourceId);
    if (aIsSearchOnly && !bIsSearchOnly) return 1;
    if (!aIsSearchOnly && bIsSearchOnly) return -1;
    return 0;
  });

  result.platforms = newPlatforms;
  result.wikipediaSummary = mbData.wikipediaSummary || undefined;
  result.wikipediaUrl = mbData.wikipediaUrl || undefined;
  result.location = mbData.location || result.location;
  // MusicBrainz's Bandcamp photo, only for a card with none and only when the card links that
  // same account — a photo from a page the card doesn't link would be unexplained.
  const cardBandcamp = bandcampSubdomainOf(newPlatforms.find(p => p.sourceId === 'bandcamp')?.url);
  if (!result.imageUrl && mbData.bandcampImageUrl && cardBandcamp && cardBandcamp === mbData.bandcampSubdomain) {
    result.imageUrl = mbData.bandcampImageUrl;
  }
  return result.id;
}

// Bandcamp bios by subdomain: the probe's (verified against the query) plus the one from
// MusicBrainz's own Bandcamp relation page, when that account isn't retired.
function collectBandcampBios(allResults: PlatformResult[], mbData: EnrichedMusicBrainzResult | null): Map<string, string> {
  const bios = new Map<string, string>();
  const mbSubdomain = bandcampSubdomainOf(mbData?.bandcampUrl);
  if (mbSubdomain && mbData?.bandcampBio) bios.set(mbSubdomain, mbData.bandcampBio);
  for (const result of allResults) {
    const subdomain = result.sourceId === 'bandcamp' ? bandcampSubdomainOf(result.url) : null;
    if (subdomain && result.bio) bios.set(subdomain, result.bio);
  }
  return bios;
}

// Main search orchestrator
// ---------------------------------------------------------------------------

async function searchAllPlatforms(
  query: string,
  mode: SearchMode,
  deferEnrichment: boolean,
  timer: SearchTimer,
): Promise<{ results: AggregatedResult[]; enrichmentApplied: boolean; failedSources: string[] }> {
  // Merge overrides come from Supabase and are needed in Phase 2.5 — start the
  // fetch now so it rides along with the platform fan-out instead of adding a
  // round-trip afterwards. getMergeOverrides catches its own errors ([] on failure).
  const overridesPromise = getMergeOverrides();
  // Same for admin link suppressions, applied last (Phase 5).
  const suppressionsPromise = getLinkSuppressions();

  // Every Redis-cached platform reads one key derived from this same query, so read them all
  // in one MGET rather than one GET per platform. Upstash bills per command and this is the
  // busiest endpoint on the site: five commands and five round trips became one. The fetchers
  // below still own their own TTLs, shouldCache predicates and write-backs — only the read is
  // shared.
  //
  // Deliberately not awaited: the platforms with no cached lookup (Bandcamp, Bandwagon) would
  // otherwise all start a round trip later than they do today, paying latency for a saving
  // they have no part in. cacheGetOrFetch awaits this promise itself.
  const prefetched = cachePrefetch([
    artistCacheKey('mirlo', query),
    artistCacheKey('patreon', query),
    artistCacheKey('beatport', query),
    artistCacheKey('even', query),
    artistCacheKey('audius', query),
    musicBrainzEnrichmentCacheKey(query),
    // Constants the fan-out needs rather than per-query keys: the Faircamp and Jam.coop
    // directories ride this same MGET, protecting a real per-search fetch at no extra command.
    FAIRCAMP_DIRECTORY_KEY,
    JAMCOOP_DIRECTORY_KEY,
  ]);

  // MusicBrainz enrichment is the slowest leg by far on a cache miss — a search, a 1.1s
  // rate-limit gap, a lookup, then Discogs, Wikipedia, the official site and Linktree.
  // A client that runs Phase 2 asks us not to wait for it: we use the cached answer if
  // there is one and otherwise return without it (hasPendingEnrichment), and Phase 2
  // fetches it and fills the shared cache for the next search. Everyone else (v1 API,
  // edge pages, older app builds) still gets the full answer inline.
  const mbStartedAt = Date.now();
  const mbPromise: Promise<EnrichedMusicBrainzResult | null> = deferEnrichment
    ? peekMusicBrainzEnrichment(query, prefetched).then(data => {
        timer.record('mb', Date.now() - mbStartedAt, data ? 'cached' : 'deferred');
        return data;
      })
    : getMusicBrainzEnrichment(query, prefetched).then(({ data, cached }) => {
        timer.record('mb', Date.now() - mbStartedAt, cached ? 'cached' : 'fetched');
        return data;
      });

  // Phase 1: Search all platforms in parallel and aggregate Bandcamp/Mirlo results
  const [bandcampResults, bandwagonResults, mirloResults, faircampResults, jamcoopResults, patreonResults, ampwallResults, beatportResults, evenResults, audiusResults, acidnationResults, musicbrainzResult] = await Promise.allSettled([
    timer.time('bandcamp', searchBandcamp(query)),
    timer.time('bandwagon', searchBandwagon(query)),
    timer.time('mirlo', searchMirlo(query, prefetched)),
    timer.time('faircamp', searchFaircamp(query, prefetched)),
    timer.time('jamcoop', searchJamcoop(query, prefetched)),
    timer.time('patreon', searchPatreon(query, prefetched)),
    timer.time('ampwall', searchAmpwall(query)),
    timer.time('beatport', searchBeatport(query, prefetched)),
    timer.time('even', searchEven(query, prefetched)),
    timer.time('audius', searchAudius(query, prefetched)),
    timer.time('acidnation', searchAcidNation(query)),
    mbPromise,
  ]);

  // UC6: Capture partial platform failures for monitoring
  const platformSettledResults: [string, PromiseSettledResult<unknown>][] = [
    ['bandcamp', bandcampResults],
    ['bandwagon', bandwagonResults],
    ['mirlo', mirloResults],
    ['faircamp', faircampResults],
    ['jamcoop', jamcoopResults],
    ['patreon', patreonResults],
    ['ampwall', ampwallResults],
    ['beatport', beatportResults],
    ['even', evenResults],
    ['audius', audiusResults],
    ['acidnation', acidnationResults],
    ['musicbrainz', musicbrainzResult],
  ];
  // Sources that didn't answer this search, so an empty answer can say it isn't the whole story.
  // MusicBrainz reports a failed search as a resolved `searchFailed` rather than a rejection.
  const failedSources: string[] = [];
  for (const [platform, result] of platformSettledResults) {
    if (result.status === 'rejected') failedSources.push(platform);
  }
  if (musicbrainzResult.status === 'fulfilled' && musicbrainzResult.value?.searchFailed) {
    failedSources.push('musicbrainz');
  }

  for (const [platform, result] of platformSettledResults) {
    if (result.status === 'rejected') {
      const error = result.reason as Error;
      const errorMessage = error?.message || String(result.reason);
      // Dedupe: only capture once per (platform, error message) pair per 24h
      const shouldCapture = await checkSentryDedup(`uc6:${platform}:${errorMessage}`, 24 * 60 * 60);
      if (shouldCapture) {
        Sentry.captureMessage('Search platform failed', {
          level: 'warning',
          extra: { platform, query, errorMessage },
          tags: { platform },
        });
      }
    }
  }

  // Upstream fetchers (and their caches) always hold the full fuzzy result set;
  // exact mode narrows here, downstream, so both modes share every cache entry.
  const exact = mode === 'exact';

  const allResults: PlatformResult[] = [];
  if (bandcampResults.status === 'fulfilled') allResults.push(...bandcampResults.value.filter(r => r.type === 'artist'));
  if (mirloResults.status === 'fulfilled') {
    const mirloArtists = mirloResults.value.filter(r => r.type === 'artist');
    allResults.push(...(exact ? mirloArtists.filter(r => isExactNameMatch(r.name, query)) : mirloArtists));
  }

  const nameOnlyMapsAll: [string, Map<string, NameOnlyEntry>][] = [
    ['bandwagon', bandwagonResults.status === 'fulfilled' ? bandwagonResults.value : new Map()],
    ['faircamp', faircampResults.status === 'fulfilled' ? faircampResults.value : new Map()],
    ['jamcoop', jamcoopResults.status === 'fulfilled' ? jamcoopResults.value : new Map()],
    ['patreon', patreonResults.status === 'fulfilled' ? patreonResults.value : new Map()],
    ['beatport', beatportResults.status === 'fulfilled' ? beatportResults.value : new Map()],
    ['even', evenResults.status === 'fulfilled' ? evenResults.value : new Map()],
    ['audius', audiusResults.status === 'fulfilled' ? audiusResults.value : new Map()],
    ['acidnation', acidnationResults.status === 'fulfilled' ? acidnationResults.value : new Map()],
  ];
  const nameOnlyMaps = exact
    ? nameOnlyMapsAll.map(([id, m]) => [id, filterNameOnlyMapToExact(m, query)] as [string, Map<string, NameOnlyEntry>])
    : nameOnlyMapsAll;
  const ampwallMatches = ampwallResults.status === 'fulfilled' ? ampwallResults.value : new Map<string, string>();

  const mbData = musicbrainzResult.status === 'fulfilled' ? musicbrainzResult.value : null;

  // Phase 1.5: Probe Bandcamp for artist names the fan-out discovered.
  // Fuzzy mode only — in exact mode a discovered name that isn't the query is by
  // definition a different artist than the one playing.
  // Candidate order encodes trust: Mirlo and Bandwagon hits are confirmed platform
  // presences; MB suggestions are name-similarity only. Only the first
  // MAX_CANDIDATE_PROBES distinct names are probed.
  if (!exact) {
    const candidateNames: string[] = [];
    if (mirloResults.status === 'fulfilled') {
      candidateNames.push(...mirloResults.value.map(r => r.name));
    }
    if (bandwagonResults.status === 'fulfilled') {
      for (const entry of bandwagonResults.value.values()) {
        if (entry.displayName) candidateNames.push(entry.displayName);
      }
    }
    if (mbData) candidateNames.push(...mbData.suggestedNames);

    const existingBandcampUrls = new Set(
      (bandcampResults.status === 'fulfilled' ? bandcampResults.value : []).map(r => r.url)
    );
    const discoveredBandcamp = await timer.time('probe', probeBandcampForCandidates(query, candidateNames, existingBandcampUrls));
    allResults.push(...discoveredBandcamp);
  }

  const aggregated = aggregateResults(allResults, query);

  // Phase 2: Attach Ampwall + search-only links
  attachAmpwallAndSearchLinks(aggregated, ampwallMatches, mbData);

  // Phase 2.1: Apply MusicBrainz enrichment (social links, location, Wikipedia, Bandcamp),
  // once for the artist MB matched and once for each other artist it lists by this name.
  // Phase 2.2: an MB artist no card turned out to be gets a card of their own.
  let mbResultId: string | null = null;
  if (mbData && mbData.artistName !== null) {
    // `?? []`: cache entries written before homonyms existed lack the field.
    const homonyms = mbData.homonyms ?? [];
    const nameIsShared = homonyms.length > 0;
    const enrichedId = applyEnrichmentToResults(aggregated, mbData);
    // With the name shared, a card needs at least one real link — one that says only "Paracosm"
    // (a lookup that didn't answer, say) can't be told apart from the others.
    const primaryCardId = !nameIsShared || musicBrainzGaveLinks(mbData)
      ? addMusicBrainzCard(aggregated, mbData, `mb-${normalizeForComparison(mbData.artistName)}`)
      : null;
    mbResultId = primaryCardId ?? enrichedId;
    for (const homonym of homonyms) {
      const identity = homonymAsEnrichment(homonym, mbData.query);
      applyEnrichmentToResults(aggregated, identity);
      if (!homonymWorthACard(identity)) continue;
      addMusicBrainzCard(aggregated, identity, `mb-${normalizeForComparison(homonym.name)}-${homonym.mbid.slice(0, 8)}`);
    }
  }

  // Phase 2.5: Apply manual merge overrides before release-based disambiguation.
  // Overrides authoritatively create their own result and strip their URLs
  // from all other results — no reservation needed.
  const overrides = await overridesPromise;
  if (overrides.length > 0) {
    applyMergeOverrides(aggregated, overrides);
  }

  // Phase 3: Fetch releases, then disambiguate using release data
  await timer.time('releases', fetchReleasesForDisambiguation(aggregated));
  const disambiguated = splitSuspiciousPlatforms(aggregated);
  const merged = mergeByReleaseOverlap(disambiguated);

  // Phase 4: Attach deferred name-only platforms, filter, and sort
  await timer.time('name-only', attachNameOnlyPlatforms(merged, nameOnlyMaps));
  // Re-merge: new results from Phase 4 may overlap with existing ones
  const finalMerged = mergeByReleaseOverlap(merged);

  // Phase 5: Drop admin-suppressed links. Deliberately the last step before
  // filtering — every earlier phase can add links (probe, enrichment, overrides,
  // name-only platforms), and a suppression applied mid-pipeline would be undone
  // by whichever phase ran after it.
  applyLinkSuppressions(finalMerged, await suppressionsPromise);

  const finalResults = filterAndSort(finalMerged, query);

  // Phase 6: Bios and Commons photos. Last, because splits and merges rebuild result objects.
  const mbInput = mbData && mbData.artistName !== null ? {
    resultId: mbResultId,
    discogsUrl: mbData.discogsUrl,
    officialUrl: mbData.officialUrl,
    // `?? null`: an 'mb-enriched' cache entry written before bios existed lacks these fields.
    discogsProfile: mbData.discogsProfile ?? null,
    wikipediaSummary: mbData.wikipediaSummary,
    wikipediaUrl: mbData.wikipediaUrl,
  } : null;
  attachBios(finalResults, collectBandcampBios(allResults, mbData), mbInput);
  // `?? null`: likewise for entries written before photos existed.
  attachCommonsPhoto(finalResults, mbInput, mbData?.commonsPhoto ?? null);

  // Enrichment counts as applied only when the identity matched AND the
  // url-rels data actually arrived. Claiming completion on a partial fetch is
  // how artists shipped without their official site: the client saw
  // hasPendingEnrichment: false and never called Phase 2 to fill the gap.
  const enrichmentApplied = mbData !== null && mbData.artistName !== null && mbData.enrichmentComplete;
  return { results: finalResults, enrichmentApplied, failedSources };
}

/**
 * Give every placeable artist result the slug of their page, in place.
 *
 * Without this a native client has no way to reach an artist's releases at all: only
 * `toStoredResult` set a slug, and that runs solely on the DB-served path, so a live-resolved
 * search returned none. Measured on production before the fix — of six real searches only the one
 * *claimed* artist came back with a slug, while all six had rows carrying 16-21 catalogued
 * releases apiece. The data was there; the address for it wasn't.
 *
 * Deriving the slug client-side was the alternative, and is rejected on purpose: `artistSlug`
 * would then have to be reimplemented in Swift and in the extension's JavaScript, which is the
 * same hand-copied-rule drift that `/api/release`'s server-side `payoutPercent` exists to prevent.
 * One definition, on the server.
 *
 * The slug is the one `persistSearchResults` is handed for the same card (`recordSlugs`), so it
 * names the row that search writes rather than guessing at one: the name, or for cards that share
 * a name, an address that tells them apart (`xparacosm`, `paracosm-orlando`). That write lands in a
 * background function moments after the response; a click that beats it gets the page's 404.
 *
 * Rules, all about not handing out an address that 404s or belongs to someone else:
 * - **Never overwrite.** A claimed artist keeps `claimedSlug`; a stored card keeps its `knownSlug`.
 * - **Skip unverified results.** `persistSearchResults` doesn't write them, so they have no row.
 * - **No slug without a row of its own.** A same-name card with nothing to tell it apart is not
 *   written, so it gets no slug — handing it the name's would link it to another artist's page.
 * - **No slug for a card the write will skip** (`searchPersistSkipReason`: no direct link, a
 *   non-artist or excluded name). Its Claim link would end at "Artist not found".
 */
export function attachArtistPageSlugs(
  results: AggregatedResult[],
  slugs: Map<AggregatedResult, string | null> = recordSlugs(results),
): void {
  for (const result of results) {
    if (result.type !== 'artist') continue;
    if (result.claimedSlug || result.knownSlug) continue;
    if (result.matchConfidence === 'unverified') continue;
    if (searchPersistSkipReason(result)) continue;
    const slug = slugs.get(result);
    if (slug) result.knownSlug = slug;
  }
}

/**
 * One search, answered. The endpoint below is this behind its rate limit; the v1 API
 * (search-sources-v1.ts) calls it directly, behind its own key check and quota, so one search is
 * never counted against two limits.
 */
export async function searchSources(
  params: Record<string, string | undefined>,
  timer: SearchTimer = new SearchTimer(),
): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
  const queryResult = validateQuery(params.query);
  if ('error' in queryResult) {
    return { status: 400, body: { error: queryResult.error } };
  }
  const query = queryResult.query;

  // 'exact' is sent by playback-detection clients (extension, Mac app), where the
  // query is the artist name from track metadata and partial-name discovery would
  // surface the wrong artist. Anything else — including absence — means a human
  // typed the query, so fuzzy is the default.
  const mode: SearchMode = params.mode === 'exact' ? 'exact' : 'fuzzy';

  // 'deferred' is sent only by clients that call /api/search/musicbrainz themselves when
  // hasPendingEnrichment is true — they would rather see results now and enrichment a
  // moment later. Absent, we wait for MusicBrainz as before: the v1 API, the edge-rendered
  // pages and shipped app builds never make that second call.
  const deferEnrichment = params.enrichment === 'deferred';

  try {
    // Normalize the query to handle accented characters (e.g., "Tanerélle" -> "Tanerelle")
    const normalizedQuery = normalizeSearchQuery(query);

    // Claimed and verified artists we already hold, looked up concurrently with the
    // platform fan-out and folded in at the end. The web client also fetches these on
    // their own from /api/search/stored, to show them before the fan-out finishes.
    const storedArtistsPromise = timer.time('stored', findStoredArtists(normalizedQuery, mode));

    const searchResult = await searchAllPlatforms(normalizedQuery, mode, deferEnrichment, timer);
    const storedArtists = await storedArtistsPromise;
    const results = searchResult.results;

    // Fold stored artists in: claimed cards replace generic same-name results
    // in place, known artists fill holes the platforms missed.
    const finalResults = mergeStoredArtistsIntoResults(results, storedArtists, normalizedQuery);

    // UC5: Capture zero-result searches for monitoring (volume signal for coverage gaps)
    //
    // Counted after stored artists are folded in: a fan who got a stored card did not get an
    // empty page, and counting before the merge reported searches answered from storage as
    // coverage gaps.
    //
    // An empty answer from a search where a source didn't answer, or where MusicBrainz was left
    // for the client's Phase 2, isn't a coverage gap either; it is captured all the same, but
    // tagged `search_complete:no` so `search_complete:yes` is the real gap list. Sampled in
    // November 2026, zero-result events for Grateful Dead and BTS both followed a MusicBrainz 503.
    if (finalResults.length === 0) {
      const incompleteReasons = [
        ...searchResult.failedSources,
        ...(deferEnrichment && !searchResult.enrichmentApplied ? ['musicbrainz-deferred'] : []),
      ];
      const searchComplete = incompleteReasons.length === 0;
      // Dedupe: only capture once per unique normalized query per 24h. Incomplete answers
      // keep their own key, so an outage doesn't hide the same query's real gap for a day.
      const dedupKey = searchComplete ? `uc5:${normalizedQuery}` : `uc5:incomplete:${normalizedQuery}`;
      const shouldCapture = await checkSentryDedup(dedupKey, 24 * 60 * 60);
      if (shouldCapture) {
        Sentry.captureMessage('Search returned 0 results', {
          level: 'info',
          // Grouped by this constant fingerprint, not the bundle's stack frames:
          // a redeploy shifted bundle line numbers and regrouped the signal into
          // a fresh issue ID, orphaning the issue's per-query history every time.
          fingerprint: ['search-zero-results'],
          // The query has to be a TAG, not just an extra. Every zero-result event
          // shares one message, so Sentry folds them into a single issue where
          // `extra` is only readable one event at a time — you can't see which
          // searches came back empty without paging through them. Tags get an
          // aggregated value distribution on the issue page and are searchable
          // (`search_query:radiohead`), which is the whole point of this signal.
          // Both values are already length-capped by validateQuery (200 chars),
          // which is also Sentry's tag-value limit.
          tags: {
            search_query: normalizedQuery,
            // 'exact' means a playback-detection client (extension, Mac app) sent a
            // real artist name and we have no coverage; 'fuzzy' means a human typed
            // it and it may just be a typo. Very different follow-ups.
            search_mode: mode,
            search_complete: searchComplete ? 'yes' : 'no',
            ...(searchComplete ? {} : { incomplete_sources: incompleteReasons.join(',') }),
          },
          extra: {
            query,
            normalizedQuery,
          },
        });
      }
    }

    // Where each artist card is stored, decided once: the save below writes there, and the card's
    // links point there (attachArtistPageSlugs).
    const slugs = recordSlugs(finalResults);

    // Persist artist results to the database. Skip claimed results (already in
    // DB) and known- cards (served FROM the DB — persisting them back would
    // refresh updated_at without re-verifying anything).
    //
    // Handed to a background function rather than awaited here, so the response doesn't wait on
    // Supabase; `persist` in Server-Timing is the handoff, and its desc says if it fell back to
    // persisting inline. See request-persist.ts. Never throws.
    const persistStartedAt = Date.now();
    const persistMode = await requestSearchPersist(finalResults
      .filter(r => r.matchConfidence !== 'claimed' && !r.id.startsWith('known-'))
      .map(r => ({ ...r, slug: slugs.get(r) ?? null })));
    timer.record('persist', Date.now() - persistStartedAt, persistMode);

    // Tell the client where each artist's page lives.
    //
    // Without this a native client has no way to reach an artist's releases at all: only
    // `toStoredResult` set a slug, and that runs solely on the DB-served path, so a live-resolved
    // search returned none. Measured on production before the fix — of six real searches, only
    // the one *claimed* artist came back with a slug, while all six had rows carrying 16-21
    // catalogued releases apiece. The data was there; the address for it wasn't.
    //
    // Deriving it client-side was the alternative and is rejected on purpose: `artistSlug` would
    // then have to be reimplemented in Swift and in the extension's JavaScript, which is the same
    // hand-copied-rule drift that the release endpoint's server-side `payoutPercent` exists to
    // prevent. One definition, on the server.
    //
    attachArtistPageSlugs(finalResults, slugs);

    // Which of these artists take tips, so a result card can show Tip without a request per
    // card. One read for the whole page; an empty set, with no read, while tips are off.
    //
    // UNS-215: the fan-facing tips flag (tipsFans) gates this surface too. Read it first, so a flag
    // that is off — or a flag store that cannot be read, since that store fails closed — costs no
    // Supabase query and leaves no result carrying tipsEnabled.
    const tipsFlagOn = await getFeatureFlag('tipsFans');
    const artistSlugs = finalResults
      .filter(r => r.type === 'artist')
      .map(resultPageSlug)
      .filter((s): s is string => !!s);
    attachTipsEnabled(
      finalResults,
      tipsFlagOn ? await getTipsLiveSlugs(artistSlugs) : null,
      tipsFlagOn,
    );

    const response: SearchResponse = {
      query, // Return original query for display
      results: finalResults,
      // Signal client whether enrichment is still pending (true = MB enrichment failed/timed out,
      // client should call /api/search/musicbrainz as fallback; false = enrichment was applied server-side)
      hasPendingEnrichment: !searchResult.enrichmentApplied,
    };

    // Complete responses get a longer CDN life; incomplete ones (enrichment
    // still pending) a short one, so a degraded answer isn't what repeat
    // searchers see for the next five minutes. Both SWR windows are bounded —
    // the old bare `stale-while-revalidate` allowed indefinitely stale
    // responses to keep being served, which let buggy results linger long
    // after the code that produced them was fixed.
    const cacheControl = response.hasPendingEnrichment
      ? 's-maxage=60, stale-while-revalidate=300'
      : 's-maxage=300, stale-while-revalidate=3600';

    console.log(`[search-timing] query=${JSON.stringify(normalizedQuery)} mode=${mode}${deferEnrichment ? ' deferred' : ''} ${timer.toLogLine()}`);

    return {
      status: 200,
      headers: {
        'Cache-Control': cacheControl,
        'Server-Timing': timer.toServerTiming(),
      },
      body: response,
    };
  } catch (error) {
    console.error('Search error:', error);
    return {
      status: 500,
      body: {
        error: 'Failed to search',
        query,
        results: [],
      },
    };
  }
}

// GET only, and any origin: the web app, the Mac app, the extension and the edge-rendered pages
// all search here. 'strict' is the one tier with a daily quota; it fronts search on purpose
// (api/functions/CLAUDE.md, "Redis is metered").
export const handler = withSentry(endpoint({
  cors: 'public',
  methods: ['GET'],
  auth: 'none',
  rateLimit: 'strict',
  jsonBody: false,
}, async ({ query, rateLimitMs }) => {
  const timer = new SearchTimer();
  timer.record('ratelimit', rateLimitMs);
  return searchSources(query, timer);
}));
