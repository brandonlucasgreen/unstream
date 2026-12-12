// NOTE: Platform name, color, icon, and category are defined in api/shared/platform-registry.ts
// as the single source of truth. When updating these fields, update the shared registry too.
// The sources below add client-only fields (description, searchUrlTemplate, hasEmbed, aiPolicy, etc.).
import type { Source, SourceId, SearchResponse, SearchResult } from '../types';
import * as Sentry from '@sentry/react';
import { bandcampSubdomainOf, sameArtistByEvidence, cardEvidence, musicBrainzEvidence } from '../../../../api/shared/bandcamp-identity';

export const sources: Record<SourceId, Source> = {
  bandcamp: {
    id: 'bandcamp',
    name: 'Bandcamp',
    description: 'Artist-friendly music marketplace',
    color: '#1da0c3',
    icon: '🎵',
    category: 'marketplace',
    hasEmbed: true,
    searchOnly: true,
    searchUrlTemplate: 'https://bandcamp.com/search?q={query}',
    homepageUrl: 'https://bandcamp.com',
    artistPayoutPercent: '80-85%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://blog.bandcamp.com/2026/01/13/keeping-bandcamp-human/',
  },
  mirlo: {
    id: 'mirlo',
    name: 'Mirlo',
    description: 'Open source patronage platform',
    color: '#BE3455',
    icon: '🐦‍⬛',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://mirlo.space/search?query={query}',
    homepageUrl: 'https://mirlo.space',
    artistPayoutPercent: '86-90%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://mirlo.space/pages/content-policy',
  },
  ampwall: {
    id: 'ampwall',
    name: 'Ampwall',
    description: 'Modern independent music platform',
    color: '#1E1E24',
    icon: '🔊',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://ampwall.com/explore?searchStyle=search&query={query}',
    searchOnly: true,
    homepageUrl: 'https://ampwall.com',
    artistPayoutPercent: '92-95%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://ampwall.com/content-policy',
  },
  subvert: {
    id: 'subvert',
    name: 'Subvert',
    description: 'Collectively owned music marketplace — 0% platform fees',
    color: '#D9DBDD',
    icon: '🌐',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.subvert.fm/discover?q={query}&type=artist',
    searchOnly: true,
    homepageUrl: 'https://www.subvert.fm',
    artistPayoutPercent: '97%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://www.subvert.fm/pages/ai-policy',
  },
  bandwagon: {
    id: 'bandwagon',
    name: 'Bandwagon',
    description: 'ActivityPub-based music community',
    color: '#8b5cf6',
    icon: '🚐',
    // Bandwagon is a buy-music storefront (UNS-222): fans buy directly from artists, so it
    // renders in the same group as Bandcamp/Mirlo on cards and the Platforms page. Absent
    // `sectionCategory` keeps it in the artist page's `marketplaces` section.
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://bandwagon.fm/artists?q={query}',
    homepageUrl: 'https://bandwagon.fm',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://bandwagon.fm/acceptable-use',
  },
  faircamp: {
    id: 'faircamp',
    name: 'Faircamp',
    description: 'Decentralized static music sites',
    color: '#22c55e',
    icon: '⛺️',
    // The artist's self-hosted page IS their official page (UNS-221).
    category: 'official',
    sectionCategory: 'official',
    hasEmbed: false,
    searchUrlTemplate: 'https://duckduckgo.com/?q=site:*.faircamp+{query}',
    homepageUrl: 'https://simonrepp.com/faircamp',
    artistPayoutPercent: '90-97%',
  },
  patreon: {
    id: 'patreon',
    name: 'Patreon',
    description: 'Creator subscription platform',
    color: '#ff424d',
    icon: '🎨',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.patreon.com/search?q={query}',
    homepageUrl: 'https://www.patreon.com',
    artistPayoutPercent: '86-90%',
  },
  buymeacoffee: {
    id: 'buymeacoffee',
    name: 'Buy Me a Coffee',
    description: 'Creator support platform',
    color: '#ffdd00',
    icon: '☕',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: 'https://buymeacoffee.com/explore-creators',
    searchOnly: true,
    homepageUrl: 'https://buymeacoffee.com',
    artistPayoutPercent: '~92%',
  },
  kofi: {
    id: 'kofi',
    name: 'Ko-fi',
    description: 'Creator tip jar and shop',
    color: '#29abe0',
    icon: '🍵',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: 'https://duckduckgo.com/?q=site:ko-fi.com+{query}',
    searchOnly: true,
    homepageUrl: 'https://ko-fi.com',
    artistPayoutPercent: '92-97%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://help.ko-fi.com/hc/en-us/articles/19789627403293-Ko-fi-s-stance-on-AI',
  },
  hoopla: {
    id: 'hoopla',
    name: 'Hoopla',
    description: 'Library streaming service',
    color: '#9333ea',
    icon: '🎧',
    category: 'library',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.hoopladigital.com/search?q={query}&type=music',
    homepageUrl: 'https://www.hoopladigital.com',
  },
  freegal: {
    id: 'freegal',
    name: 'Freegal',
    description: 'Free library music streaming',
    color: '#e91e63',
    icon: '🎵',
    category: 'library',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.freegalmusic.com/search-page/{query}',
    homepageUrl: 'https://www.freegalmusic.com',
  },
  qobuz: {
    id: 'qobuz',
    name: 'Qobuz',
    description: 'Hi-res music downloads store',
    color: '#0070f3',
    icon: '💿',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.qobuz.com/us-en/search/artists/{query}',
    homepageUrl: 'https://www.qobuz.com',
    artistPayoutPercent: '~70%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://community.qobuz.com/ai-charter',
  },
  beatport: {
    id: 'beatport',
    name: 'Beatport',
    description: 'DRM-free DJ & electronic music store',
    color: '#01FF95',
    icon: '🎛️',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.beatport.com/search?q={query}',
    homepageUrl: 'https://www.beatport.com',
    artistPayoutPercent: '55-70%',
    // Formal ban on fully/majority AI-generated tracks (Aug 2026): withheld at ingestion,
    // rights holders notified. AI-assisted tracks (mixing/mastering/stem separation) are
    // still allowed but tagged as such. Detection via Beatdapp.
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://support.beatport.com/hc/en-us/articles/52381231418004-Beatport-s-Stance-on-Artificial-Intelligence',
  },
  even: {
    id: 'even',
    name: 'EVEN',
    description: 'Direct-to-fan music marketplace',
    color: '#000000',
    icon: '🎤',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://even.biz/search?q={query}',
    homepageUrl: 'https://even.biz',
    artistPayoutPercent: '~80%',
  },
  audius: {
    id: 'audius',
    name: 'Audius',
    description: 'Artist-run music streaming and downloads',
    color: '#CC0FE0',
    icon: '🎶',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://audius.co/search/{query}',
    homepageUrl: 'https://audius.co',
    // Sales only (10% network fee). Streams pay in token rewards and tips, not a percentage.
    artistPayoutPercent: '~90%',
  },
  acidnation: {
    id: 'acidnation',
    name: 'Acid Nation',
    // The stream rate lives here, not in artistPayoutPercent: it's paid only to artists on the
    // $10/mo plan, so the headline figure is sales (Brandon, 2026-12-12).
    description: 'Vinyl, downloads and streaming; $0.01 per stream for artists on its paid plan',
    color: '#0049FF',
    icon: '🧪',
    category: 'marketplace',
    hasEmbed: false,
    // No on-site search URL to template (/search is a 404), so the Ko-fi-style fallback.
    searchUrlTemplate: 'https://duckduckgo.com/?q=site:acidnation.com+{query}',
    homepageUrl: 'https://acidnation.com',
    artistPayoutPercent: '100%',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://hello.acidnation.support/article/72-terms-conditions-of-publishing-music-on-acid-nation',
  },
  jamcoop: {
    id: 'jamcoop',
    name: 'Jam.coop',
    description: 'Artist-owned music cooperative',
    color: '#D97706',
    icon: '🎸',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://jam.coop/artists',
    homepageUrl: 'https://jam.coop',
    // Range, not a flat 85%: 15% fee with a 20p minimum (https://jam.coop/docs/about),
    // so cheap releases pay out less. See api/shared/platform-registry.ts.
    artistPayoutPercent: '82-85%',
  },
  officialsite: {
    id: 'officialsite',
    name: 'Official Site',
    description: 'Artist\'s official website',
    color: '#71717a',
    icon: '⭐',
    category: 'official',
    sectionCategory: 'official',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: '',
  },
  discogs: {
    id: 'discogs',
    name: 'Discogs',
    description: 'Music database and marketplace',
    color: '#333333',
    icon: '💿',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: 'https://www.discogs.com/search/?q={query}&type=artist',
    homepageUrl: 'https://www.discogs.com',
  },
  // Social platforms
  instagram: {
    id: 'instagram',
    name: 'Instagram',
    description: 'Photo and video sharing',
    color: '#E4405F',
    icon: 'instagram',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.instagram.com',
  },
  facebook: {
    id: 'facebook',
    name: 'Facebook',
    description: 'Social networking',
    color: '#1877F2',
    icon: 'facebook',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.facebook.com',
  },
  tiktok: {
    id: 'tiktok',
    name: 'TikTok',
    description: 'Short-form video',
    color: '#E0E0E0',
    icon: 'tiktok',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.tiktok.com',
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    description: 'Video platform',
    color: '#FF0000',
    icon: 'youtube',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.youtube.com',
  },
  threads: {
    id: 'threads',
    name: 'Threads',
    description: 'Text-based social network',
    color: '#E0E0E0',
    icon: 'threads',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.threads.net',
  },
  bluesky: {
    id: 'bluesky',
    name: 'Bluesky',
    description: 'Decentralized social network',
    color: '#0085FF',
    icon: 'bluesky',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://bsky.app',
  },
  mastodon: {
    id: 'mastodon',
    name: 'Mastodon',
    description: 'Decentralized social network',
    color: '#6364FF',
    icon: 'mastodon',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://joinmastodon.org',
  },
  peertube: {
    id: 'peertube',
    name: 'PeerTube',
    description: 'Decentralized video platform',
    color: '#F1680D',
    icon: 'peertube',
    category: 'social',
    sectionCategory: 'social',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://joinpeertube.org',
  },
  newsletter: {
    id: 'newsletter',
    name: 'Newsletter',
    description: 'Artist newsletter',
    color: '#666666',
    icon: '📧',
    // The artist's own mailings are an official channel, not social (UNS-221).
    category: 'official',
    sectionCategory: 'official',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: '',
  },
  wikipedia: {
    id: 'wikipedia',
    name: 'Wikipedia',
    description: 'Wikipedia article',
    color: '#636466',
    icon: '📖',
    category: 'official',
    sectionCategory: 'official',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.wikipedia.org',
  },
  liberapay: {
    id: 'liberapay',
    name: 'Liberapay',
    description: 'Recurring donations platform',
    color: '#F6C915',
    icon: '🤝',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://liberapay.com',
    artistPayoutPercent: '~97%',
  },
  // Patronage options with no search/discovery surface (UNS-217): the search backend never
  // returns links for these, artists add them as profile links from the edit page.
  venmo: {
    id: 'venmo',
    name: 'Venmo',
    description: 'Peer payment and tip link',
    color: '#3D95CE',
    icon: '💵',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://venmo.com',
  },
  paypal: {
    id: 'paypal',
    name: 'PayPal',
    description: 'Payment and tip link (PayPal.me)',
    color: '#0070BA',
    icon: '🅿️',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.paypal.com',
  },
  cashapp: {
    id: 'cashapp',
    name: 'Cash App',
    description: 'Peer payment and tip link ($cashtag)',
    color: '#00C244',
    icon: '💲',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://cash.app',
  },
  steady: {
    id: 'steady',
    name: 'Steady',
    description: 'Memberships and recurring support',
    color: '#954FCF',
    icon: '💜',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://steady.page',
  },
  tipeee: {
    id: 'tipeee',
    name: 'Tipeee',
    description: 'One-off and monthly tips',
    color: '#D84556',
    icon: '🎁',
    category: 'patronage',
    sectionCategory: 'patronage',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://tipeee.com',
  },
  // The artist's own shop. Like the patronage links above, artists add it from the edit page.
  bigcartel: {
    id: 'bigcartel',
    name: 'Big Cartel',
    description: "Artist's own shop for records and merch",
    color: '#222222',
    icon: '🛒',
    category: 'marketplace',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: 'https://www.bigcartel.com',
  },
  other: {
    id: 'other',
    name: 'Link',
    description: 'Custom link added by artist',
    color: '#888888',
    icon: '🔗',
    category: 'curated',
    hasEmbed: false,
    searchUrlTemplate: '',
    homepageUrl: '',
  },
};

export const sourceCategories = {
  marketplace: {
    name: 'Music Marketplaces',
    description: 'Buy music directly from artists',
    sources: ['bandcamp', 'mirlo', 'ampwall', 'subvert', 'qobuz', 'beatport', 'even', 'audius', 'acidnation', 'jamcoop', 'discogs', 'bandwagon', 'bigcartel'] as SourceId[],
  },
  patronage: {
    name: 'Patronage Platforms',
    description: 'Support artists directly',
    sources: ['patreon', 'buymeacoffee', 'kofi', 'liberapay', 'steady', 'tipeee', 'venmo', 'paypal', 'cashapp'] as SourceId[],
  },
  decentralized: {
    name: 'Self-hosted & Decentralized',
    description: 'ActivityPub and self-hosted platforms',
    // Faircamp moved to `official` (UNS-221, a Faircamp site is the artist's own page) and
    // Bandwagon to `marketplace` (UNS-222). No searchable platform remains here: funkwhale
    // and friends are MusicBrainz-enrichment-only, so the bucket is kept for their future.
    // UNS-226: no listing page renders it until a searchable platform re-enters (an empty
    // cell read as "there is nothing here", which had become the homepage's story).
    sources: [] as SourceId[],
  },
  library: {
    name: 'Library Services',
    description: 'Access through your local library',
    sources: ['hoopla', 'freegal'] as SourceId[],
  },
  official: {
    // UNS-226: the homepage grid renders this as one combined section — official pages and
    // self-hosted platforms together (a Faircamp site IS the artist's own page, UNS-221).
    name: 'Official & Self-Hosted',
    description: 'Artist websites and self-hosted pages',
    // Newsletter is an official channel, not social (UNS-221).
    sources: ['officialsite', 'wikipedia', 'faircamp', 'newsletter'] as SourceId[],
  },
  social: {
    name: 'Social',
    description: 'Artist social media profiles',
    sources: ['instagram', 'facebook', 'tiktok', 'youtube', 'threads', 'bluesky', 'mastodon', 'peertube'] as SourceId[],
  },
  curated: {
    name: 'Links',
    description: 'Custom links added by the artist',
    sources: ['other'] as SourceId[],
  },
};

/**
 * The homepage "Available sources" grid (App.tsx), in display order — UNS-226.
 *
 * Everything `sourceCategories` has is a *search-result* bucket; the homepage renders a curated
 * subset as one chip grid: official becomes the combined "Official & Self-Hosted" section
 * (search cards keep showing it as plain "Official" — those labels are separate), and the empty
 * `decentralized` bucket drops out rather than rendering a heading with no chips under it.
 * An entry here with zero linkable chips fails the uns226-homepage-sections pin, so a future
 * recategorization can't strand an empty cell here again.
 */
export const HOMEPAGE_SOURCE_CATEGORIES = [
  'marketplace',
  'patronage',
  'official',
  'library',
] as const satisfies readonly (keyof typeof sourceCategories)[];

/**
 * Parse a query to extract multiple artist names from collaborative tracks.
 * Handles patterns like:
 * - "Mo-Rice and Babebee"
 * - "Mo-Rice feat. Babebee"
 * - "Mo-Rice, Babebee"
 * - "Mo-Rice + Babebee"
 * - "Kid Lightbulbs x ilyBBY"
 *
 * Returns an array of individual artist names. If no separators found, returns the original query.
 */
export function parseMultiArtistQuery(query: string): string[] {
  // Pattern matches common collaboration separators
  // Note: " x " requires spaces to avoid splitting names like "The xx"
  const separatorPattern = /\s+(?:and|&|feat\.?|featuring|,|\+|x)\s+/gi;

  const parts = query.split(separatorPattern)
    .map(part => part.trim())
    .filter(part => part.length > 0);

  return parts.length > 1 ? parts : [query];
}

/**
 * Normalize a string for comparison (lowercase, alphanumeric only)
 */
export function normalizeForComparison(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Pick the best Qobuz artist link out of a set of MusicBrainz relation URLs.
 *
 * MusicBrainz stores two shapes for the same artist. Prefer the www one — it is the
 * human-readable web page — and fall back to open.qobuz.com when that is all MB has.
 * Mirrors pickQobuzUrl in api/functions/search-utils.ts.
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

/**
 * Score how well a result name matches the query (higher = better)
 */
export function textMatchScore(name: string, normQuery: string): number {
  const normName = normalizeForComparison(name);
  if (normName === normQuery) return 3;
  if (normName.startsWith(normQuery)) return 2;
  if (normName.includes(normQuery)) return 1;
  return 0;
}

/**
 * Merge multiple search responses, deduplicating results by normalized name
 */
export function mergeSearchResponses(responses: SearchResponse[], originalQuery: string): SearchResponse {
  const resultMap = new Map<string, SearchResult>();

  for (const response of responses) {
    for (const result of response.results) {
      // Generate a key for deduplication based on normalized name + artist
      const key = normalizeForComparison(result.artist ? `${result.artist}-${result.name}` : result.name);

      if (resultMap.has(key)) {
        // Merge platforms from duplicate result
        const existing = resultMap.get(key)!;
        for (const platform of result.platforms) {
          if (!existing.platforms.some(p => p.sourceId === platform.sourceId)) {
            existing.platforms.push(platform);
          }
        }
        // Use image if we don't have one
        if (!existing.imageUrl && result.imageUrl) {
          existing.imageUrl = result.imageUrl;
        }
        if (!existing.commonsPhoto && result.commonsPhoto) {
          existing.commonsPhoto = result.commonsPhoto;
        }
        // Upgrade match confidence if verified
        if (result.matchConfidence === 'verified') {
          existing.matchConfidence = 'verified';
        }
      } else {
        // Add new result (clone to avoid mutation)
        resultMap.set(key, {
          ...result,
          platforms: [...result.platforms],
        });
      }
    }
  }

  // Sort by text match relevance first, then by platform count
  const normQuery = normalizeForComparison(originalQuery);
  const mergedResults = Array.from(resultMap.values())
    .sort((a, b) => {
      const scoreA = textMatchScore(a.name, normQuery);
      const scoreB = textMatchScore(b.name, normQuery);
      if (scoreA !== scoreB) return scoreB - scoreA;
      return b.platforms.length - a.platforms.length;
    });

  return {
    query: originalQuery,
    results: mergedResults,
  };
}

/**
 * A search request that didn't answer: a network error, a 429 or a 5xx. Thrown rather than
 * returned as an empty result list, because "nothing came back" and "the search didn't run"
 * must look different to a fan — the first is "no results", the second is "try again".
 * `status` is the HTTP status, or undefined when the request never got a response.
 */
export class SearchRequestError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'SearchRequestError';
    this.status = status;
  }
}

/**
 * Perform a single search API call.
 *
 * `deferEnrichment` tells the server not to wait for an uncached MusicBrainz lookup —
 * results come back in a second or two with hasPendingEnrichment set, and App.tsx
 * fetches the enrichment itself from /api/search/musicbrainz. Only for a query whose
 * response reaches that Phase 2 call.
 *
 * Throws SearchRequestError when the request fails; see that class for why.
 */
async function searchSingle(query: string, deferEnrichment = false): Promise<SearchResponse> {
  const params = new URLSearchParams({ query });
  if (deferEnrichment) params.set('enrichment', 'deferred');

  let response: Response;
  try {
    response = await fetch(`/api/search/sources?${params.toString()}`);
  } catch (error) {
    Sentry.captureException(error, { extra: { context: 'search.platformSearch' } });
    throw new SearchRequestError('Search request failed to send');
  }
  if (!response.ok) {
    // A 429 is the rate limiter doing its job, not a fault worth an alert.
    if (response.status !== 429) {
      Sentry.captureException(new Error(`Search API error: ${response.status}`), {
        extra: { context: 'search.platformSearch' },
      });
    }
    throw new SearchRequestError(`Search API error: ${response.status}`, response.status);
  }
  // A 200 that isn't JSON (a CDN or bot-challenge page) is a failed search, and a silent one
  // unless reported here: App.tsx leaves Sentry to this function.
  try {
    return await response.json();
  } catch (error) {
    Sentry.captureException(error, { extra: { context: 'search.platformSearch.parse' } });
    throw new SearchRequestError('Search API returned an unreadable response', response.status);
  }
}

/**
 * The claimed and verified artists Unstream already holds for a query — database reads
 * only, so it answers well before the full search. Shown while that search runs; the
 * full results carry the same cards under the same ids and replace them in place.
 * An empty list on any failure: this is a preview, and the full search still runs.
 */
export async function fetchStoredArtists(query: string): Promise<SearchResult[]> {
  try {
    const response = await fetch(`/api/search/stored?query=${encodeURIComponent(query)}`);
    if (!response.ok) return [];
    const data = await response.json() as { results?: SearchResult[] };
    return data.results ?? [];
  } catch (error) {
    Sentry.captureException(error, { extra: { context: 'search.storedArtists' } });
    return [];
  }
}

// Search all platforms via the unified API
// Handles multi-artist queries by searching each artist separately and merging results
export async function searchPlatforms(query: string): Promise<SearchResponse> {
  const artistQueries = parseMultiArtistQuery(query);

  // If single artist (no separators found), do a simple search
  if (artistQueries.length === 1) {
    return searchSingle(query, true);
  }

  // Multi-artist query: search for the full query AND each individual artist
  // This handles both "Artist1 feat. Artist2" collabs AND bands with conjunctions
  // like "Daryl Hall & John Oates" (which should also return the full band name)
  const allQueries = [query, ...artistQueries];

  // Deduplicate queries (in case parsing produced the same string)
  const uniqueQueries = [...new Set(allQueries.map(q => q.toLowerCase()))]
    .map(lowerQ => allQueries.find(q => q.toLowerCase() === lowerQ)!);

  // Search all queries in parallel. Not deferred: the merged response carries no
  // hasPendingEnrichment, so Phase 2 never runs for the individual artists and the
  // server has to enrich each one inline.
  const settled = await Promise.allSettled(uniqueQueries.map(q => searchSingle(q)));
  const responses = settled
    .filter((s): s is PromiseFulfilledResult<SearchResponse> => s.status === 'fulfilled')
    .map(s => s.value);

  // Every part failed: that is a failed search, not an empty one.
  if (responses.length === 0) {
    throw (settled[0] as PromiseRejectedResult).reason;
  }

  // Merge and deduplicate results; flag them partial when some parts didn't answer.
  const merged = mergeSearchResponses(responses, query);
  return responses.length < settled.length ? { ...merged, partial: true } : merged;
}

/**
 * An artist looking for their own page to claim (/for-artists). Never split like a fan's
 * multi-artist query, since a band called "Hall & Oates" is one name, and not deferred: Phase 1
 * waits for MusicBrainz, whose homonyms are what give same-name artists separate cards and
 * slugs. Claiming the wrong one of two same-name artists is the mistake this page can't make.
 */
export function searchArtistsToClaim(query: string): Promise<SearchResponse> {
  return searchSingle(query);
}

// Resolve artist name from a Spotify or Apple Music URL
export interface ResolveResult {
  artistName: string;
  source: 'spotify' | 'apple';
}

export async function resolveArtistUrl(url: string): Promise<ResolveResult | null> {
  try {
    const response = await fetch(`/api/resolve/url?url=${encodeURIComponent(url)}`);
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch (error) {
    Sentry.captureException(error, { extra: { context: 'search.resolveUrl' } });
    console.error('Failed to resolve URL:', error);
    return null;
  }
}

// Fetch MusicBrainz data for lazy loading enrichment. Throws when the request fails, so the
// caller can tell "MusicBrainz doesn't know this artist" (a normal answer) from "we couldn't
// ask" — only the first may end in "No results found". App.tsx reports the failure.
export async function fetchMusicBrainzData(query: string): Promise<import('../types').MusicBrainzData> {
  const response = await fetch(`/api/search/musicbrainz?query=${encodeURIComponent(query)}`);
  if (!response.ok) {
    throw new SearchRequestError(`MusicBrainz enrichment error: ${response.status}`, response.status);
  }
  return await response.json();
}

/**
 * Did MusicBrainz give us a rich answer — a confirmed name plus at least one real
 * destination? If so the artist's identity is settled and the result is verified,
 * regardless of whether any platform we can parse releases from has listed them.
 * A name-only hit is not enough; that card is nothing but search links.
 *
 * Mirrors musicBrainzConfirmsIdentity in api/functions/search-sources.ts, minus
 * the Qobuz check — the client gets Qobuz from platformUrls via pickQobuzUrl
 * rather than a qobuzUrl field, and a Qobuz relation with no official site, no
 * Discogs and no socials isn't a case worth mirroring the plumbing for.
 */
function musicBrainzConfirmsIdentity(mbData: import('../types').MusicBrainzData): boolean {
  if (!mbData.artistName) return false;
  return Boolean(
    mbData.officialUrl ||
    mbData.discogsUrl ||
    (mbData.socialLinks && mbData.socialLinks.length > 0)
  );
}

// Build a result card from MusicBrainz data alone, for searches where no
// platform returned anything. Mirrors the server-side Phase 2.2 fallback in
// api/functions/search-sources.ts: a prominent artist who isn't on any indie
// platform should still get their official site, socials, and search links
// instead of an empty results page.
export function buildMusicBrainzFallbackResult(
  mbData: import('../types').MusicBrainzData,
  id?: string,
): import('../types').SearchResult | null {
  if (!mbData.artistName) return null;
  const name = mbData.artistName;
  const encoded = encodeURIComponent(name);

  const platforms: import('../types').PlatformLink[] = [];
  // The Bandcamp account MusicBrainz lists, when it has one. Phase 2 has already dropped a
  // retired subdomain from platformUrls, so this is a live artist page, not a guess.
  const bandcampUrl = mbData.platformUrls?.find(u => bandcampSubdomainOf(u) !== null);
  if (bandcampUrl) {
    platforms.push({ sourceId: 'bandcamp', url: bandcampUrl });
  }
  if (mbData.officialUrl) {
    platforms.push({ sourceId: 'officialsite', url: mbData.officialUrl });
  }
  if (mbData.discogsUrl) {
    platforms.push({ sourceId: 'discogs', url: mbData.discogsUrl });
  }
  for (const social of mbData.socialLinks || []) {
    if (!platforms.some(p => p.sourceId === social.platform)) {
      platforms.push({ sourceId: social.platform, url: social.url });
    }
  }
  // Search links last, so real destinations stay on top. No Bandcamp one: a
  // `bandcamp.com/search` placeholder claims a presence we haven't found, and the backend
  // stores it as an ordinary bandcamp link that later gets crawled as an artist page (#407).
  platforms.push(
    { sourceId: 'ampwall', url: `https://ampwall.com/explore?searchStyle=search&query=${encoded}` },
    { sourceId: 'subvert', url: `https://www.subvert.fm/discover?q=${encoded}&type=artist` },
    { sourceId: 'kofi', url: `https://duckduckgo.com/?q=site:ko-fi.com+${encoded}` },
    { sourceId: 'buymeacoffee', url: 'https://buymeacoffee.com/explore-creators' },
  );

  // This card exists because no result is this artist — either nothing came back, or
  // only same-name strangers on other Bandcamp accounts did. There are no releases to
  // cross-check, so MusicBrainz naming the artist and handing over their real links is
  // the verification.
  const confirmed = musicBrainzConfirmsIdentity(mbData);

  return {
    id: id ?? `mb-${normalizeForComparison(name)}`,
    name,
    type: 'artist',
    // From the Bandcamp page this card links, and only then.
    imageUrl: bandcampUrl ? mbData.imageUrl ?? undefined : undefined,
    platforms,
    matchConfidence: confirmed ? 'verified' : 'unverified',
    unverifiedReason: confirmed ? undefined : 'no-release-data',
    musicBrainzConfirmed: confirmed,
    location: mbData.location,
    wikipediaSummary: mbData.wikipediaSummary || undefined,
    wikipediaUrl: mbData.wikipediaUrl || undefined,
    bio: mbData.bio || undefined,
    commonsPhoto: mbData.commonsPhoto || undefined,
  };
}

// Merge MusicBrainz data with existing search results
// Adds officialsite, discogs, hoopla, and freegal platforms to matching artist results.
// When artistName is null (MB had no match), applies location-only enrichment matched by query.
// Then the same for each other artist MusicBrainz lists under this name, as the server does
// in Phase 2.1/2.2: into the card on their Bandcamp account, or a card of their own.
export function mergeWithMusicBrainzData(
  results: import('../types').SearchResult[],
  mbData: import('../types').MusicBrainzData
): import('../types').SearchResult[] {
  const homonyms = mbData.homonyms ?? [];
  const nameIsShared = homonyms.length > 0;
  // With the name shared, a card needs at least one real link; one that says only the name
  // can't be told apart from the others.
  const primaryHasLinks = Boolean(mbData.officialUrl || mbData.discogsUrl || mbData.socialLinks.length > 0 ||
    mbData.platformUrls?.some(u => bandcampSubdomainOf(u) !== null));
  let merged = mergeOneMusicBrainzArtist(results, mbData,
    nameIsShared && !primaryHasLinks ? null : undefined);
  for (const homonym of homonyms) {
    const homonymData: import('../types').MusicBrainzData = {
      query: mbData.query,
      artistName: homonym.name,
      officialUrl: homonym.officialUrl,
      discogsUrl: null,
      hasPre2005Release: false,
      socialLinks: homonym.socialLinks,
      platformUrls: homonym.platformUrls,
      location: homonym.location,
      bandcampSubdomain: homonym.bandcampSubdomain,
      imageUrl: homonym.imageUrl,
      releaseTitles: homonym.releaseTitles,
      relationUrls: homonym.relationUrls,
    };
    // A card of their own only with somewhere to support or find them, as on the server
    // (homonymWorthACard): socials alone would duplicate a card whose Bandcamp MusicBrainz
    // doesn't know. The rest only mark the name as shared.
    const worthACard = Boolean(homonym.bandcampUrl || homonym.officialUrl || pickQobuzUrl(homonym.platformUrls));
    merged = mergeOneMusicBrainzArtist(merged, homonymData,
      worthACard ? `mb-${normalizeForComparison(homonym.name)}-${homonym.mbid.slice(0, 8)}` : null);
  }
  return merged;
}

// `fallbackId`: the id of the card to add when no result is this artist; null adds none.
function mergeOneMusicBrainzArtist(
  results: import('../types').SearchResult[],
  mbData: import('../types').MusicBrainzData,
  fallbackId?: string | null,
): import('../types').SearchResult[] {
  // MB-miss path: no confirmed identity, but may still have location from Bandcamp/Mirlo fallback
  if (!mbData.artistName) {
    if (!mbData.location) return results;
    const queryNorm = normalizeForComparison(mbData.query);
    const exactIdx = results.findIndex(r => r.type === 'artist' && normalizeForComparison(r.name) === queryNorm);
    const bestIdx = exactIdx !== -1 ? exactIdx : results.findIndex(r => r.type === 'artist');
    if (bestIdx === -1) return results;
    return results.map((r, i) =>
      i === bestIdx && !r.location ? { ...r, location: mbData.location } : r
    );
  }

  const mbNormalized = normalizeForComparison(mbData.artistName);
  const mbEvidence = musicBrainzEvidence(mbData);

  // Find which results match the MusicBrainz artist name
  const matchingIndices: number[] = [];
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (result.type !== 'artist') continue;
    const resultNormalized = normalizeForComparison(result.name);
    const isMatch =
      resultNormalized === mbNormalized ||
      (resultNormalized.includes(mbNormalized) && mbNormalized.length > resultNormalized.length * 0.7) ||
      (mbNormalized.includes(resultNormalized) && resultNormalized.length > mbNormalized.length * 0.7);
    if (!isMatch) continue;

    // The name is never enough: without a shared link or release title the card may be a
    // same-name stranger, and merging would graft the MusicBrainz artist's location, socials
    // and Wikipedia entry onto them — the Honeycrush (Brooklyn) / Honey Crush (Orlando) report,
    // the three Paracosms. Same rule as the server's applyEnrichmentToResults.
    if (!sameArtistByEvidence(mbData.artistName, cardEvidence(result), mbEvidence)) continue;

    matchingIndices.push(i);
  }

  // Disambiguate: use MusicBrainz platform URLs (bandcamp, streaming, etc.) to find
  // the correct result by direct URL matching. Falls back to heuristic scoring only
  // when no platform URLs are available.
  let bestMatchIndex = -1;
  if (matchingIndices.length === 1) {
    bestMatchIndex = matchingIndices[0];
  } else if (matchingIndices.length > 1) {
    const mbPlatformUrls = mbData.platformUrls || [];

    // Try direct URL matching first: check if any result has a platform URL
    // that matches one of the MusicBrainz relation URLs
    if (mbPlatformUrls.length > 0) {
      // Normalize MB URLs for comparison (strip trailing slashes, lowercase hostname)
      const normalizedMbUrls = new Set(mbPlatformUrls.map(u => u.replace(/\/+$/, '').toLowerCase()));

      for (const idx of matchingIndices) {
        const r = results[idx];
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

    // Fallback: score by confidence + platform count if no direct URL match found
    if (bestMatchIndex === -1) {
      let bestScore = -1;
      for (const idx of matchingIndices) {
        const r = results[idx];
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

  // No result is shown to be this artist: nothing matched the name, or no same-name result
  // shares a link or release title with them. Give the MusicBrainz artist a card of their own,
  // as the server does when it enriches inline (Phase 2.2 in search-sources.ts), rather than
  // dropping them — unless MusicBrainz has nothing to link beyond the name, when that card would
  // only sit beside a same-name card as a lookalike (the server's addMusicBrainzCard, same rule).
  if (bestMatchIndex === -1) {
    if (fallbackId === null) return results;
    const gaveLinks = Boolean(mbData.officialUrl || mbData.socialLinks?.length ||
      mbData.platformUrls?.some(u => bandcampSubdomainOf(u) !== null) || pickQobuzUrl(mbData.platformUrls ?? []));
    if (!gaveLinks && results.some(r => r.type === 'artist' && normalizeForComparison(r.name) === mbNormalized)) return results;
    const fallback = buildMusicBrainzFallbackResult(mbData, fallbackId);
    return fallback && !results.some(r => r.id === fallback.id) ? [...results, fallback] : results;
  }

  return results.map((result, index) => {
    if (index !== bestMatchIndex) return result;

    // Clone platforms array for immutable update
    const newPlatforms = [...result.platforms];

    // Add official site if available and not already present
    if (mbData.officialUrl && !newPlatforms.some(p => p.sourceId === 'officialsite')) {
      newPlatforms.push({ sourceId: 'officialsite', url: mbData.officialUrl });
    }

    // Add Discogs if available and not already present
    if (mbData.discogsUrl && !newPlatforms.some(p => p.sourceId === 'discogs')) {
      newPlatforms.push({ sourceId: 'discogs', url: mbData.discogsUrl });
    }

    // Add library services for artists with pre-2005 releases
    if (mbData.hasPre2005Release) {
      if (!newPlatforms.some(p => p.sourceId === 'hoopla')) {
        newPlatforms.push({
          sourceId: 'hoopla',
          url: `https://www.hoopladigital.com/search?q=${encodeURIComponent(result.name)}&type=music`,
        });
      }
      if (!newPlatforms.some(p => p.sourceId === 'freegal')) {
        newPlatforms.push({
          sourceId: 'freegal',
          url: `https://www.freegalmusic.com/search-page/${encodeURIComponent(result.name)}`,
        });
      }
    }

    // Add social links if available
    // These are direct links from official sites, so they should replace search URLs
    if (mbData.socialLinks && mbData.socialLinks.length > 0) {
      for (const social of mbData.socialLinks) {
        const existingIndex = newPlatforms.findIndex(p => p.sourceId === social.platform);
        if (existingIndex === -1) {
          // Platform doesn't exist yet, add it
          newPlatforms.push({ sourceId: social.platform, url: social.url });
        } else {
          // Platform exists - replace if existing URL is a search URL and new one is direct
          const existingUrl = newPlatforms[existingIndex].url.toLowerCase();
          const isExistingSearchUrl = existingUrl.includes('duckduckgo.com') ||
            existingUrl.includes('/search') ||
            existingUrl.includes('?q=') ||
            existingUrl.includes('?query=') ||
            existingUrl.includes('/explore');
          if (isExistingSearchUrl) {
            newPlatforms[existingIndex] = { sourceId: social.platform, url: social.url };
          }
        }
      }
    }

    // Add the Bandcamp URL from MusicBrainz's platform relations, if it has one.
    //
    // This replacement is load-bearing, not cosmetic. Phase 1's Bandcamp link comes
    // from the slug probe, which derives a subdomain from the artist's name and
    // verifies it by page identity and release count. Those guards catch squatters,
    // but they cannot catch two real artists sharing a name: measured 2026-07-26,
    // the probe returns a different artist about 4% of the time (e.g. `abhorrence`,
    // Pennsylvania, when the artist is `abhorrencefin`, Helsinki).
    //
    // MusicBrainz relations are human-curated, so where one exists it is ground
    // truth and must win over the probe's guess. Don't reduce this to "only fill in
    // when Bandcamp is missing" — overwriting is the point.
    // See docs/specs/bandcamp-coverage-research.md §10.4.
    if (mbData.platformUrls && mbData.platformUrls.length > 0) {
      const bandcampUrl = mbData.platformUrls.find(u => {
        try { return new URL(u).hostname.endsWith('.bandcamp.com'); } catch { return false; }
      });
      if (bandcampUrl) {
        const existingBandcamp = newPlatforms.findIndex(p => p.sourceId === 'bandcamp');
        if (existingBandcamp !== -1) {
          newPlatforms[existingBandcamp] = { sourceId: 'bandcamp', url: bandcampUrl };
        } else {
          newPlatforms.push({ sourceId: 'bandcamp', url: bandcampUrl });
        }
      }

      // Add Qobuz URL from MB relations. MB is our only source of Qobuz links — the
      // artist URL needs an unguessable numeric ID and every Qobuz search path is
      // robots-disallowed. Mirrors pickQobuzUrl in api/functions/search-utils.ts.
      const qobuzUrl = pickQobuzUrl(mbData.platformUrls);
      if (qobuzUrl && !newPlatforms.some(p => p.sourceId === 'qobuz')) {
        newPlatforms.push({ sourceId: 'qobuz', url: qobuzUrl });
      }
    }
    const searchOnlyPlatforms = new Set(['ampwall', 'kofi', 'buymeacoffee', 'bandcamp']);
    const officialPlatforms = new Set(['officialsite', 'discogs', 'hoopla', 'freegal']);
    const socialPlatforms = new Set(['instagram', 'facebook', 'tiktok', 'youtube', 'threads', 'bluesky', 'mastodon', 'peertube']);
    newPlatforms.sort((a, b) => {
      const aIsSocial = socialPlatforms.has(a.sourceId);
      const bIsSocial = socialPlatforms.has(b.sourceId);
      // Social platforms come last
      if (aIsSocial && !bIsSocial) return 1;
      if (!aIsSocial && bIsSocial) return -1;
      if (aIsSocial && bIsSocial) {
        // Order social platforms consistently
        const order = ['instagram', 'tiktok', 'youtube', 'peertube', 'threads', 'bluesky', 'mastodon', 'facebook'];
        return order.indexOf(a.sourceId) - order.indexOf(b.sourceId);
      }

      const aIsOfficial = officialPlatforms.has(a.sourceId);
      const bIsOfficial = officialPlatforms.has(b.sourceId);
      if (aIsOfficial && bIsOfficial) {
        // Order: officialsite, discogs, hoopla, freegal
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

    // MusicBrainz picked this result out of the same-name candidates and just
    // attached the artist's real links to it. That settles identity, so a card
    // still labelled "unverified" only for want of parseable releases is now
    // verified. A claimed profile already outranks both and is left alone.
    // A card split off for conflicting releases keeps its warning: that split came
    // from comparing actual release titles, and a name-level match is not grounds
    // to throw that evidence away.
    const confirmed = musicBrainzConfirmsIdentity(mbData);
    const upgradedConfidence = confirmed &&
      result.matchConfidence !== 'claimed' &&
      result.unverifiedReason !== 'conflicting-releases'
      ? ('verified' as const)
      : result.matchConfidence;

    return {
      ...result,
      platforms: newPlatforms,
      matchConfidence: upgradedConfidence,
      musicBrainzConfirmed: confirmed || result.musicBrainzConfirmed,
      unverifiedReason: upgradedConfidence === 'unverified' ? result.unverifiedReason : undefined,
      wikipediaSummary: mbData.wikipediaSummary || undefined,
      wikipediaUrl: mbData.wikipediaUrl || undefined,
      bio: result.bio ?? (canFillBio(result, mbNormalized) ? mbData.bio ?? undefined : undefined),
      commonsPhoto: result.commonsPhoto ?? (canFillPhoto(result, mbNormalized) ? mbData.commonsPhoto ?? undefined : undefined),
      // MusicBrainz's Bandcamp photo, only when the card links that same account (as on the server).
      imageUrl: result.imageUrl ?? (
        result.matchConfidence !== 'claimed' && mbData.imageUrl && mbData.bandcampSubdomain &&
        bandcampSubdomainOf(newPlatforms.find(p => p.sourceId === 'bandcamp')?.url) === mbData.bandcampSubdomain.toLowerCase()
          ? mbData.imageUrl
          : undefined
      ),
      location: mbData.location || result.location,
    };
  });
}

// Phase 2's bio only fills a gap: Phase 1's sources outrank it, so a bio already on screen is
// never replaced. A claimed card is never filled — the artist may have turned bios off — and the
// name must match exactly, since the match above is loose enough to pair "Ruby" with
// "Synthetic Ruby".
function canFillBio(result: import('../types').SearchResult, mbNormalized: string): boolean {
  return !result.bioSuppressed &&
    result.matchConfidence !== 'claimed' &&
    normalizeForComparison(result.name) === mbNormalized;
}

// The Commons photo follows the same rule, and also never displaces a photo the card already
// has: a Bandcamp, admin or artist-chosen picture always wins.
function canFillPhoto(result: import('../types').SearchResult, mbNormalized: string): boolean {
  return !result.imageUrl &&
    result.matchConfidence !== 'claimed' &&
    normalizeForComparison(result.name) === mbNormalized;
}
