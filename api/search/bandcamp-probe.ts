// Find a Bandcamp artist URL by probing candidate subdomains.
//
// bandcamp.com/search is behind a Fastly bot challenge and is Disallow'ed in
// Bandcamp's robots.txt, so it cannot be used to look artists up. Instead we
// derive candidate slugs from the artist name and ask <slug>.bandcamp.com/music
// directly — a path robots.txt permits.
//
// One request per candidate answers everything we need:
//   - HTTP 404                      -> no such account
//   - data-band="{id,name}"         -> authoritative identity
//   - .music-grid-item data-item-id -> album / track counts
//
// Both verification steps are load-bearing. A slug existing does not mean it is
// the right artist (thebeths.bandcamp.com is an unrelated account named "no
// content"), and a matching name does not mean it is a real presence — the
// accounts at beyonce, sufjan and jackwhite all match by name and hold no
// releases at all. The real Jack White is at officialjackwhite.
//
// See docs/specs/bandcamp-coverage-research.md for the measurements behind this.

import { Sentry } from '../lib/sentry';
import { getBandcampProbe, putBandcampProbe } from '../functions/db';
import { isUrlHostnameAllowed } from '../functions/middleware';
import { checkSentryDedup } from '../functions/ratelimit';
import {
  bandcampSlugCandidates,
  namesMatch,
  normalizeForComparison,
} from '../functions/search-utils';
import {
  isBandcampChallenge,
  parseBandcampBandIdentity,
  parseBandcampCommunityName,
  parseBandcampSitemap,
  parseBandcampBio,
  parseBandcampBandLinks,
  parseBandcampImage,
  parseBandcampPageLocation,
  parseBandcampReleaseCounts,
  parseBandcampReleaseTitles,
} from '../functions/search-parsers';

/**
 * Outcome of probing for an artist.
 *
 * `undecided` means we could not find out — a network error, a timeout, or a bot
 * challenge. It is deliberately NOT a value the cache accepts: caching it would
 * turn a transient outage into a permanent "this artist isn't on Bandcamp".
 */
export type BandcampProbeVerdict =
  | 'accepted'
  | 'absent'
  | 'rejected_empty'
  | 'rejected_name'
  | 'undecided';

export interface BandcampProbeResult {
  verdict: BandcampProbeVerdict;
  /** Resolved artist URL. Non-null only when verdict is 'accepted'. */
  artistUrl: string | null;
  bandName?: string;
  bandId?: number;
  albumCount: number;
  trackCount: number;
  matchedSlug?: string;
  /**
   * Raw location string from the same /music response, e.g. "Northampton, Massachusetts".
   * Free — the page is already in hand — so callers never need a second fetch just for it.
   */
  location?: string;
  /**
   * Normalized release titles from the same /music response.
   *
   * Also free, and load-bearing: disambiguation fetches release data inside one fixed 4s
   * race, so a Bandcamp platform arriving without titles forces two more requests into
   * that budget and starves every other artist's lookups.
   */
  releaseTitles?: string[];
  /** Artist photo from the page's og:image. Replaced Qobuz as the image source. */
  imageUrl?: string;
  /** The artist's own sidebar bio, raw text; '' when the page shows none. */
  bio?: string;
  /** The links in the artist's sidebar (their site, socials); [] when it lists none. */
  bandLinks?: string[];
  /**
   * The custom domain the account sits behind (e.g. "music.zoekeating.com"). Such an
   * account was read from /community and /sitemap.xml, so it has no bio or band id.
   */
  customDomain?: string;
  /**
   * Slug candidates actually attempted, in order.
   *
   * Cached so a negative can be reused only for queries whose candidates it covers.
   * `query_norm` strips punctuation, so "Morice" (['morice']) and "Mo-Rice"
   * (['morice', 'mo-rice']) share a cache row — without this the first spelling's
   * miss answers for the second and hides a real artist.
   */
  probedSlugs: string[];
}

const DEFAULT_BUDGET_MS = 5000;
const MIN_REQUEST_MS = 1200;

interface CandidateOutcome {
  verdict: Exclude<BandcampProbeVerdict, 'absent'>;
  /** `id` is null for an account read through /community, which doesn't carry it. */
  identity?: { id: number | null; name: string };
  counts: { albums: number; tracks: number };
  location?: string;
  releaseTitles?: string[];
  imageUrl?: string;
  bio?: string;
  bandLinks?: string[];
  /** The account sits behind this custom domain; see probeCustomDomainAccount. */
  customDomain?: string;
  /** Bandcamp asked us to back off. Stop the whole round, don't try more candidates. */
  rateLimited?: boolean;
}

const PROBE_HEADERS = { 'User-Agent': 'Unstream/1.0 (+https://unstream.stream)' };

// Bandcamp redirects some alias slugs to the right account on another subdomain, which the
// probe follows. A redirect anywhere else is a custom domain.
const MAX_BANDCAMP_HOPS = 3;

const UNDECIDED: CandidateOutcome = { verdict: 'undecided', counts: { albums: 0, tracks: 0 } };

/** Fetch and classify a single candidate slug. Returns null if the slug has no account. */
async function probeCandidate(slug: string, timeoutMs: number): Promise<CandidateOutcome | null> {
  const url = `https://${slug}.bandcamp.com/music`;

  // Slugs come from normalizeForComparison / accent-stripping, so they contain
  // only [a-z0-9-] and cannot alter the host. Validated anyway as defence in depth.
  if (!isUrlHostnameAllowed(url)) return null;

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let fetched: MusicPageFetch;
  try {
    fetched = await fetchMusicPage(url, controller.signal);
  } finally {
    clearTimeout(timeout);
  }

  if (fetched.kind === 'custom-domain') {
    return probeCustomDomainAccount(slug, fetched.host, timeoutMs - (Date.now() - startedAt));
  }
  const response = fetched.response;

  // No such account. This is a real answer, not a failure.
  if (response.status === 404) return null;

  if (isRateLimited(response)) return rateLimitedOutcome(url, response);

  if (!response.ok) return UNDECIDED;

  const html = await response.text();

  if (isBandcampChallenge(html)) return challengeOutcome(url, html);

  const identity = parseBandcampBandIdentity(html);
  // A 200 with no identity block isn't a page we understand; don't treat it as absent.
  if (!identity) return UNDECIDED;

  const counts = parseBandcampReleaseCounts(html);
  const location = parseBandcampPageLocation(html) ?? undefined;
  const releaseTitles = parseBandcampReleaseTitles(html);
  const imageUrl = parseBandcampImage(html) ?? undefined;
  const bio = parseBandcampBio(html);
  const bandLinks = parseBandcampBandLinks(html);
  return { verdict: 'accepted', identity, counts, location, releaseTitles, imageUrl, bio, bandLinks };
}

type MusicPageFetch =
  | { kind: 'page'; response: Response }
  | { kind: 'custom-domain'; host: string };

/**
 * GET an account's /music page, following redirects by hand.
 *
 * Automatic following is what hid custom domains. A Bandcamp Pro artist can put their own
 * domain in front of their account (music.zoekeating.com is a CNAME to dom.bandcamp.com).
 * For a server-side request, <slug>.bandcamp.com then redirects to that domain and the
 * domain redirects straight back, forever; a browser gets the page. fetch gave up after 20
 * hops and the probe answered "undecided" — never cached, so every search re-ran the loop,
 * and the artist went missing whenever MusicBrainz didn't list their Bandcamp.
 */
async function fetchMusicPage(url: string, signal: AbortSignal): Promise<MusicPageFetch> {
  let current = url;
  for (let hop = 0; hop <= MAX_BANDCAMP_HOPS; hop++) {
    const response = await globalThis.fetch(current, { signal, redirect: 'manual', headers: PROBE_HEADERS });
    const target = redirectTarget(response, current);
    if (!target) return { kind: 'page', response };
    if (!isBandcampHost(target.hostname)) return { kind: 'custom-domain', host: target.hostname };
    current = target.toString();
  }
  // Thrown, not returned: the caller treats a throw as "couldn't find out".
  throw new Error(`more than ${MAX_BANDCAMP_HOPS} Bandcamp redirects from ${url}`);
}

function redirectTarget(response: Response, from: string): URL | null {
  if (response.status < 300 || response.status >= 400) return null;
  const location = response.headers.get('location');
  if (!location) return null;
  try {
    const target = new URL(location, from);
    return target.protocol === 'https:' || target.protocol === 'http:' ? target : null;
  } catch {
    return null;
  }
}

function isBandcampHost(hostname: string): boolean {
  return hostname === 'bandcamp.com' || hostname.endsWith('.bandcamp.com');
}

/**
 * Read an account that sits behind a custom domain from the two pages that don't loop.
 *
 * - `/community` names the artist in its og:title, so the usual name check still runs, and
 *   carries the same og:image photo and location as /music. It has no band id and no bio.
 * - `/sitemap.xml`, which the account's robots.txt advertises, lists every release URL: the
 *   release count that keeps out parked accounts, and titles for disambiguation.
 *
 * The account's artist URL stays <slug>.bandcamp.com, which opens normally in a browser.
 */
async function probeCustomDomainAccount(slug: string, customDomain: string, timeoutMs: number): Promise<CandidateOutcome> {
  const base = `https://${slug}.bandcamp.com`;
  if (timeoutMs <= 0) return UNDECIDED;
  console.log(`[Bandcamp probe] ${slug} is behind the custom domain ${customDomain}`);

  const signal = AbortSignal.timeout(timeoutMs);
  const [communityResponse, sitemapResponse] = await Promise.all([
    globalThis.fetch(`${base}/community`, { signal, redirect: 'manual', headers: PROBE_HEADERS }),
    globalThis.fetch(`${base}/sitemap.xml`, { signal, redirect: 'manual', headers: PROBE_HEADERS }),
  ]);

  for (const response of [communityResponse, sitemapResponse]) {
    if (isRateLimited(response)) return rateLimitedOutcome(response.url || base, response);
  }
  if (!communityResponse.ok || !sitemapResponse.ok) {
    return reportCustomDomainGap(slug, customDomain, `community ${communityResponse.status}, sitemap ${sitemapResponse.status}`);
  }

  const [html, xml] = await Promise.all([communityResponse.text(), sitemapResponse.text()]);
  if (isBandcampChallenge(html)) return challengeOutcome(`${base}/community`, html);

  const name = parseBandcampCommunityName(html);
  // Every sitemap lists at least the account's home page. One with no <loc> at all is not a
  // sitemap we understand, and must not be read as "no releases".
  if (!name || !xml.includes('<loc>')) {
    return reportCustomDomainGap(slug, customDomain, !name ? 'no name on /community' : 'unreadable sitemap');
  }

  const { albums, tracks, releaseTitles } = parseBandcampSitemap(xml);
  return {
    verdict: 'accepted',
    identity: { id: null, name },
    counts: { albums, tracks },
    location: parseBandcampPageLocation(html) ?? undefined,
    releaseTitles,
    imageUrl: parseBandcampImage(html) ?? undefined,
    // The bio and sidebar links are only on the pages that loop. '' and [] rather than undefined
    // so the cache row reads "nothing to read here" and isn't re-probed for them on every search.
    bio: '',
    bandLinks: [],
    customDomain,
  };
}

// A page we expected to read on a custom-domain account wasn't there. Unknown, not a miss:
// reported, because it means Bandcamp changed one of the two pages this path relies on.
async function reportCustomDomainGap(slug: string, customDomain: string, reason: string): Promise<CandidateOutcome> {
  const shouldCapture = await checkSentryDedup(`bandcamp-custom-domain:${reason}`, 6 * 60 * 60);
  if (shouldCapture) {
    Sentry.captureMessage('Bandcamp custom-domain account could not be read', {
      level: 'warning',
      extra: { slug, customDomain, reason },
      tags: { platform: 'bandcamp' },
    });
  }
  return UNDECIDED;
}

function isRateLimited(response: Response): boolean {
  return response.status === 429 || response.status === 503;
}

// Bandcamp does rate-limit, and firing the remaining candidates into an active
// 429 is both rude and pointless. Flag it so the caller abandons the round.
async function rateLimitedOutcome(url: string, response: Response): Promise<CandidateOutcome> {
  const shouldCapture = await checkSentryDedup('uns152:bandcamp-rate-limited', 60 * 60);
  if (shouldCapture) {
    Sentry.captureMessage('Bandcamp rate-limited the probe', {
      level: 'warning',
      extra: { url, status: response.status, retryAfter: response.headers.get('retry-after') },
      tags: { platform: 'bandcamp' },
    });
  }
  return { ...UNDECIDED, rateLimited: true };
}

async function challengeOutcome(url: string, html: string): Promise<CandidateOutcome> {
  const shouldCapture = await checkSentryDedup('uns152:bandcamp-music-challenge', 6 * 60 * 60);
  if (shouldCapture) {
    Sentry.captureMessage('Bandcamp /music blocked by bot challenge', {
      level: 'warning',
      extra: { url, responseBytes: html.length },
      tags: { platform: 'bandcamp' },
    });
  }
  return UNDECIDED;
}

/**
 * Probe up to three candidate slugs for `query` and return the first verified match.
 *
 * Stops at the first acceptance. If no candidate is accepted, reports the most
 * informative rejection so the cache records *why* — and so an 'undecided' is
 * never mistaken for a genuine miss.
 */
export async function probeBandcampArtist(
  query: string,
  budgetMs = DEFAULT_BUDGET_MS,
): Promise<BandcampProbeResult> {
  const candidates = bandcampSlugCandidates(query);
  const empty = { albumCount: 0, trackCount: 0 };
  if (candidates.length === 0) {
    return { verdict: 'absent', artistUrl: null, ...empty, probedSlugs: [] };
  }

  const deadline = Date.now() + budgetMs;
  // Rejections are remembered so a later 'absent' can't overwrite a more
  // specific reason; 'undecided' outranks both so we never cache a false miss.
  let fallback: BandcampProbeResult = { verdict: 'absent', artistUrl: null, ...empty, probedSlugs: [] };
  let sawUndecided = false;
  // Only the slugs we really requested. A round cut short by budget or a 429 must not
  // claim coverage it does not have.
  const probedSlugs: string[] = [];

  for (const slug of candidates) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_REQUEST_MS) {
      // Out of budget with candidates left — that's unknown, not a miss.
      sawUndecided = true;
      break;
    }

    let outcome: CandidateOutcome | null;
    probedSlugs.push(slug);
    try {
      outcome = await probeCandidate(slug, remaining);
    } catch {
      // Network error or abort. Unknown, not a miss.
      sawUndecided = true;
      continue;
    }

    if (outcome === null) continue; // 404 — try the next candidate

    // Back off immediately rather than spending the remaining candidates on a
    // service that has just told us to stop.
    if (outcome.rateLimited) {
      return { verdict: 'undecided', artistUrl: null, ...empty, probedSlugs };
    }

    if (outcome.verdict === 'undecided' || !outcome.identity) {
      sawUndecided = true;
      continue;
    }

    const { identity, counts } = outcome;

    if (!namesMatch(identity.name, query)) {
      if (fallback.verdict === 'absent') {
        fallback = {
          verdict: 'rejected_name',
          artistUrl: null,
          bandName: identity.name,
          bandId: identity.id ?? undefined,
          albumCount: counts.albums,
          trackCount: counts.tracks,
          matchedSlug: slug,
          probedSlugs,
        };
      }
      continue;
    }

    // Name matches but the account holds nothing — a parked squatter.
    if (counts.albums === 0 && counts.tracks === 0) {
      fallback = {
        verdict: 'rejected_empty',
        artistUrl: null,
        bandName: identity.name,
        bandId: identity.id ?? undefined,
        albumCount: 0,
        trackCount: 0,
        matchedSlug: slug,
        probedSlugs,
      };
      continue;
    }

    return {
      verdict: 'accepted',
      artistUrl: `https://${slug}.bandcamp.com`,
      bandName: identity.name,
      bandId: identity.id ?? undefined,
      albumCount: counts.albums,
      trackCount: counts.tracks,
      matchedSlug: slug,
      location: outcome.location,
      releaseTitles: outcome.releaseTitles,
      imageUrl: outcome.imageUrl,
      bio: outcome.bio,
      bandLinks: outcome.bandLinks,
      customDomain: outcome.customDomain,
      probedSlugs,
    };
  }

  if (sawUndecided && fallback.verdict === 'absent') {
    return { verdict: 'undecided', artistUrl: null, ...empty, probedSlugs };
  }
  return { ...fallback, probedSlugs };
}

/** What a cached lookup yields for an artist that is on Bandcamp. */
export interface BandcampArtistMatch {
  url: string;
  bandName: string | null;
  /** Raw location string as Bandcamp renders it, e.g. "Oxford, UK". */
  location: string | null;
  /** Normalized release titles, so disambiguation need not refetch /music. */
  releaseTitles: string[];
  /** Artist photo (og:image), or null when the page shows none. */
  imageUrl: string | null;
  /**
   * The artist's own sidebar bio, raw text. '' when the page shows none; null only for a
   * cached row from before bios were read, when the probe has since been unable to answer.
   */
  bio: string | null;
  /**
   * The links in the artist's sidebar: evidence that a same-name MusicBrainz artist listing the
   * same site is them. [] when it lists none; null for a cached row from before they were read.
   */
  bandLinks: string[] | null;
}

/**
 * Cached artist lookup. Replaces the blocked bandcamp.com/search scrape.
 *
 * Every distinct query costs at most one round of probes, ever — negatives are
 * cached too, so repeated searches for an artist who isn't on Bandcamp are free
 * after the first. Undecided outcomes are never cached, so a transient failure
 * doesn't become a permanent miss.
 *
 * `budgetMs` caps the whole probe round, not each request. Callers running inside
 * a Netlify function's 10s ceiling should pass their own budget rather than take
 * the default — measured latency is 270-980ms, but the cap is what bounds the bad
 * case if Bandcamp is slow.
 */
export async function findBandcampArtist(
  query: string,
  budgetMs = DEFAULT_BUDGET_MS,
): Promise<BandcampArtistMatch | null> {
  const queryNorm = normalizeForComparison(query);
  if (!queryNorm) return null;

  // The cache key drops punctuation, so it cannot distinguish "Morice" from
  // "Mo-Rice" — but their candidate sets differ. Pass the candidates so a negative
  // recorded for a narrower set is not reused for a wider one.
  const cached = await getBandcampProbe(queryNorm, bandcampSlugCandidates(query));
  const cachedMatch: BandcampArtistMatch | null = cached?.artist_url
    ? {
        url: cached.artist_url,
        bandName: cached.band_name,
        location: cached.location,
        releaseTitles: cached.release_titles ?? [],
        imageUrl: cached.image_url,
        bio: cached.bio,
        // `?? null`: absent until the band_links migration has run.
        bandLinks: cached.band_links ?? null,
      }
    : null;

  // A positive cached before bios or sidebar links were read has NULL there — "never checked",
  // not "none". Positives never expire, so without this the artists searched most would never
  // get either. They are re-probed once, and the new row only replaces the old one when it is
  // accepted again: a challenge or timeout must not cost an artist their Bandcamp link.
  const needsRefresh = cachedMatch !== null && cached?.verdict === 'accepted' &&
    (cached.bio === null || (cached.band_links ?? null) === null);
  if (cached && !needsRefresh) return cachedMatch;

  const result = await probeBandcampArtist(query, budgetMs);

  if (needsRefresh && result.verdict !== 'accepted') return cachedMatch;

  // Don't know != not there. Leave the cache empty so we retry next time.
  if (result.verdict === 'undecided') return null;

  await putBandcampProbe({
    query_norm: queryNorm,
    artist_url: result.artistUrl,
    band_name: result.bandName ?? null,
    band_id: result.bandId ?? null,
    album_count: result.albumCount,
    track_count: result.trackCount,
    matched_slug: result.matchedSlug ?? null,
    verdict: result.verdict,
    location: result.location ?? null,
    release_titles: result.releaseTitles ?? null,
    image_url: result.imageUrl ?? null,
    // '' for "checked, no bio" on every row this code writes, negatives included, so NULL
    // keeps meaning only "written before bios existed".
    bio: result.bio ?? '',
    // [] for "checked, none listed", as with the bio, so NULL keeps meaning "never read".
    band_links: result.bandLinks ?? [],
    probed_slugs: result.probedSlugs,
    // Only when set, so a write for an ordinary account never depends on the column existing
    // (migration 20261026120000 and this code deploy separately).
    ...(result.customDomain ? { custom_domain: result.customDomain } : {}),
  });

  return result.artistUrl
    ? {
        url: result.artistUrl,
        bandName: result.bandName ?? null,
        location: result.location ?? null,
        releaseTitles: result.releaseTitles ?? [],
        imageUrl: result.imageUrl ?? null,
        bio: result.bio ?? '',
        bandLinks: result.bandLinks ?? [],
      }
    : null;
}

/** Convenience wrapper for callers that only want the URL. */
export async function findBandcampArtistUrl(
  query: string,
  budgetMs = DEFAULT_BUDGET_MS,
): Promise<string | null> {
  return (await findBandcampArtist(query, budgetMs))?.url ?? null;
}
