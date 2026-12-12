// V1 API: /api/v1/platforms
// Returns the list of supported platforms with their IDs, names, and categories.
// No authentication required — this is public metadata.

import { withSentry } from '../lib/sentry';
import { CURATED_PLATFORMS, SEARCH_ONLY_PLATFORMS } from './search-utils';
import { endpoint, type EndpointResult } from './http/endpoint';

export interface PlatformInfo {
  id: string;
  name: string;
  category: 'curated' | 'search_only';
  url?: string;
}

/**
 * Every platform Unstream searches, curated first. The endpoint below and the MCP tool
 * `list_platforms` (api/lib/tools/) both answer from this.
 */
export function listPlatforms(): PlatformInfo[] {
  const platforms: PlatformInfo[] = [];

  for (const id of CURATED_PLATFORMS) {
    platforms.push({
      id,
      name: getPlatformName(id),
      category: 'curated',
    });
  }

  for (const id of SEARCH_ONLY_PLATFORMS) {
    platforms.push({
      id,
      name: getPlatformName(id),
      category: 'search_only',
    });
  }

  // Add additional platforms not in the curated/search-only sets
  const additionalPlatforms: PlatformInfo[] = [
    { id: 'bandcamp', name: 'Bandcamp', category: 'curated' },
    { id: 'qobuz', name: 'Qobuz', category: 'curated' },
    { id: 'beatport', name: 'Beatport', category: 'curated' },
    { id: 'even', name: 'EVEN', category: 'curated' },
    { id: 'audius', name: 'Audius', category: 'curated' },
    { id: 'acidnation', name: 'Acid Nation', category: 'curated' },
    { id: 'artcore', name: 'Artcore', category: 'curated' },
    { id: 'ampwall', name: 'Ampwall', category: 'curated' },
    { id: 'patreon', name: 'Patreon', category: 'curated' },
    { id: 'officialsite', name: 'Official Website', category: 'curated' },
    { id: 'discogs', name: 'Discogs', category: 'curated' },
  ];

  // Merge, deduplicating by id
  const seen = new Set(platforms.map(p => p.id));
  for (const p of additionalPlatforms) {
    if (!seen.has(p.id)) {
      platforms.push(p);
      seen.add(p.id);
    }
  }

  // Sort: curated first, then search_only, alphabetically within each
  platforms.sort((a, b) => {
    if (a.category !== b.category) return a.category === 'curated' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return platforms;
}

async function handleRequest(): Promise<EndpointResult> {
  return {
    status: 200,
    body: { platforms: listPlatforms() },
    headers: {
      'Cache-Control': 'public, max-age=3600',
      'CDN-Cache-Control': 's-maxage=86400',
    },
  };
}

function getPlatformName(id: string): string {
  const names: Record<string, string> = {
    'mirlo': 'Mirlo',
    'faircamp': 'Faircamp',
    'jamcoop': 'Jam.coop',
    'kofi': 'Ko-fi',
    'buymeacoffee': 'Buy Me a Coffee',
    'bandcamp': 'Bandcamp',
    'qobuz': 'Qobuz',
    'beatport': 'Beatport',
    'even': 'EVEN',
    'audius': 'Audius',
    'acidnation': 'Acid Nation',
    'artcore': 'Artcore',
    'ampwall': 'Ampwall',
    'patreon': 'Patreon',
    'officialsite': 'Official Website',
    'discogs': 'Discogs',
    'bandwagon': 'Bandwagon',
  };
  return names[id] || id.charAt(0).toUpperCase() + id.slice(1);
}

export const handler = withSentry(endpoint({
  cors: 'public',
  methods: ['GET'],
  auth: 'none',
  rateLimit: 'none',
  jsonBody: false,
  envelope: 'v1',
}, handleRequest));
