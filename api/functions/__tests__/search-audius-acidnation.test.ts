import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Audius (a public API) and Acid Nation (our copy of its sitemap) as search sources.
//
// The rule both are held to is "never cache uncertainty": an Audius outage must not be cached as
// "not on Audius", and a database that doesn't answer must not read as "nobody on Acid Nation".
// Both must instead show up as a source that failed, which keeps the empty-results message honest.

vi.mock('../redis', () => ({
  getRedis: () => null,
  reportRedisFailure: vi.fn(),
}));

const { captureMessage } = vi.hoisted(() => ({ captureMessage: vi.fn() }));
vi.mock('../../lib/sentry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/sentry')>();
  return { ...actual, Sentry: { ...actual.Sentry, captureMessage } };
});

const { cacheDecisions } = vi.hoisted(() => ({ cacheDecisions: new Map<string, boolean>() }));
vi.mock('../cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cache')>();
  return {
    ...actual,
    cacheGetOrFetch: async <T>(key: string, fetchFn: () => Promise<T>, _ttl?: number, shouldCache?: (data: T) => boolean) => {
      const data = await fetchFn();
      cacheDecisions.set(key, shouldCache ? shouldCache(data) : true);
      return { data, cached: false };
    },
  };
});

const { findAcidNationArtists } = vi.hoisted(() => ({
  findAcidNationArtists: vi.fn<typeof import('../db').findAcidNationArtists>(),
}));
vi.mock('../db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db')>();
  return { ...actual, findAcidNationArtists };
});

import { handler } from '../search-sources';
import { answered } from './answered';
import {
  acidNationArtistSlug,
  isStrictNameMatch,
  parseAcidNationArtistName,
  parseAudiusUserSearch,
  parseSitemapEntries,
} from '../search-parsers';
import { sourceIdFromUrl } from '../search-utils';
import { isAudiusProfileUrl } from '../../search/enrichment';

const AUDIUS_KEY = 'artist:audius:zzqx_test_artist';

function audiusUser(overrides: Record<string, unknown>) {
  return {
    name: 'Zzqx Test Artist', handle: 'zzqx', track_count: 4, album_count: 0, follower_count: 10,
    is_verified: false, is_deactivated: false, is_available: true, ...overrides,
  };
}

function mockUpstreams(audius: Response | (() => Response)) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.audius.co/v1/users/search')) {
      return typeof audius === 'function' ? audius() : audius.clone();
    }
    if (url.startsWith('https://musicbrainz.org/ws/2/artist/?query=')) {
      return new Response(JSON.stringify({ artists: [] }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
}

async function search(query = 'zzqx test artist') {
  const res = await answered(handler({ httpMethod: 'GET', queryStringParameters: { query, enrichment: 'deferred' } }));
  return JSON.parse(res.body) as { results: { name: string; platforms: { sourceId: string; url: string }[] }[] };
}

const failedPlatformReports = (platform: string) =>
  captureMessage.mock.calls.filter(([message, ctx]) =>
    message === 'Search platform failed' && (ctx as { tags?: { platform?: string } })?.tags?.platform === platform);

beforeEach(() => {
  cacheDecisions.clear();
  captureMessage.mockClear();
  findAcidNationArtists.mockReset();
  findAcidNationArtists.mockResolvedValue([]);
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_KEY', '');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('isStrictNameMatch', () => {
  it('takes the same name, a name the query starts with, and the query plus digits', () => {
    expect(isStrictNameMatch('bigthief', 'bigthief')).toBe(true);
    expect(isStrictNameMatch('bigthief', 'bigthiefliveinparis')).toBe(true);
    expect(isStrictNameMatch('bigthief2', 'bigthief')).toBe(true);
  });

  it('refuses a longer name that is not just digits, and empty names', () => {
    expect(isStrictNameMatch('bigthieftribute', 'bigthief')).toBe(false);
    expect(isStrictNameMatch('', 'bigthief')).toBe(false);
    expect(isStrictNameMatch('bigthief', '')).toBe(false);
  });
});

describe('parseAudiusUserSearch', () => {
  it('keeps the verified account over a same-name lookalike with more followers', () => {
    const entries = parseAudiusUserSearch({
      data: [
        audiusUser({ name: 'deadmau5', handle: 'deadmau54321', follower_count: 900_000 }),
        audiusUser({ name: 'deadmau5', handle: 'deadmau5', follower_count: 95_060, is_verified: true }),
      ],
    }, 'deadmau5');
    expect(entries).toEqual([['deadmau5', { url: 'https://audius.co/deadmau5', displayName: 'deadmau5' }]]);
  });

  it('among unverified accounts, keeps the one with the most followers', () => {
    const entries = parseAudiusUserSearch({
      data: [
        audiusUser({ handle: 'small', follower_count: 3 }),
        audiusUser({ handle: 'big', follower_count: 300 }),
      ],
    }, 'Zzqx Test Artist');
    expect(entries[0][1].url).toBe('https://audius.co/big');
  });

  it('skips listener accounts with nothing published, deactivated ones and other names', () => {
    const entries = parseAudiusUserSearch({
      data: [
        audiusUser({ handle: 'listener', track_count: 0, album_count: 0 }),
        audiusUser({ handle: 'gone', is_deactivated: true }),
        audiusUser({ handle: 'hidden', is_available: false }),
        audiusUser({ name: 'Zzqx Test Artist Fan Club', handle: 'fanclub' }),
      ],
    }, 'zzqx test artist');
    expect(entries).toEqual([]);
  });

  it('refuses a handle that is not a plain path segment', () => {
    expect(parseAudiusUserSearch({ data: [audiusUser({ handle: '../evil' })] }, 'zzqx test artist')).toEqual([]);
  });

  it('reads an answer without a data array as nothing', () => {
    expect(parseAudiusUserSearch({ error: 'nope' }, 'x')).toEqual([]);
    expect(parseAudiusUserSearch(null, 'x')).toEqual([]);
  });
});

describe('Acid Nation parsing', () => {
  it('reads loc and lastmod from a sitemap and a sitemap index', () => {
    expect(parseSitemapEntries(`<urlset><url><loc>https://acidnation.com/artist/Veiga</loc>
      <lastmod>2026-08-31</lastmod></url><url><loc>https://acidnation.com/artist/satin</loc></url></urlset>`))
      .toEqual([
        { loc: 'https://acidnation.com/artist/Veiga', lastmod: '2026-08-31' },
        { loc: 'https://acidnation.com/artist/satin', lastmod: null },
      ]);
    expect(parseSitemapEntries('<sitemapindex><sitemap><loc>https://acidnation.com/sitemap/artists/0</loc></sitemap></sitemapindex>'))
      .toEqual([{ loc: 'https://acidnation.com/sitemap/artists/0', lastmod: null }]);
  });

  it('takes the slug only from an artist page on Acid Nation, case kept', () => {
    expect(acidNationArtistSlug('https://acidnation.com/artist/Veiga')).toBe('Veiga');
    expect(acidNationArtistSlug('https://www.acidnation.com/artist/sol-theory/')).toBe('sol-theory');
    expect(acidNationArtistSlug('https://acidnation.com/release/123')).toBeNull();
    expect(acidNationArtistSlug('https://acidnation.com/artist/a/b')).toBeNull();
    expect(acidNationArtistSlug('https://acidnation.com.evil.example/artist/x')).toBeNull();
  });

  it("reads the name from og:title, decoding entities, and falls back to the title", () => {
    expect(parseAcidNationArtistName('<meta property="og:title" content="Fraud AKA F-17"/>')).toBe('Fraud AKA F-17');
    expect(parseAcidNationArtistName('<meta property="og:title" content="Guns &amp; Roses"/>')).toBe('Guns & Roses');
    expect(parseAcidNationArtistName('<title>Veiga | Acid Nation</title>')).toBe('Veiga');
  });

  it('gives no name for a page that is not an artist page', () => {
    expect(parseAcidNationArtistName('<title>Just a moment...</title>')).toBeNull();
    expect(parseAcidNationArtistName('')).toBeNull();
  });
});

describe('links to the two platforms', () => {
  it('maps their hosts to their platforms', () => {
    expect(sourceIdFromUrl('https://audius.co/deadmau5')).toBe('audius');
    expect(sourceIdFromUrl('https://audius.com/deadmau5')).toBe('audius');
    expect(sourceIdFromUrl('https://www.acidnation.com/artist/Veiga')).toBe('acidnation');
    expect(sourceIdFromUrl('https://notaudius.co/x')).toBeNull();
  });

  it("counts an Audius profile on an artist's site, not a track or one of Audius's own pages", () => {
    expect(isAudiusProfileUrl('https://audius.co/deadmau5')).toBe(true);
    expect(isAudiusProfileUrl('https://audius.co/deadmau5/some-track')).toBe(false);
    expect(isAudiusProfileUrl('https://audius.co/trending')).toBe(false);
    expect(isAudiusProfileUrl('https://audius.co/')).toBe(false);
  });
});

describe('Audius in search', () => {
  it("joins a matching Audius artist to that artist's card, and caches the answer", async () => {
    mockUpstreams(new Response(JSON.stringify({ data: [audiusUser({ is_verified: true })] }), { status: 200 }));
    findAcidNationArtists.mockResolvedValue([{ slug: 'ZzqxTest', name: 'Zzqx Test Artist', name_norm: 'zzqxtestartist' }]);

    const body = await search();

    const links = body.results.flatMap((r) => r.platforms).filter((p) => p.sourceId === 'audius');
    expect(links.map((p) => p.url)).toEqual(['https://audius.co/zzqx']);
    expect(cacheDecisions.get(AUDIUS_KEY)).toBe(true);
  });

  it('makes no card of its own: an Audius account alone is not enough evidence', async () => {
    mockUpstreams(new Response(JSON.stringify({ data: [audiusUser({ is_verified: true })] }), { status: 200 }));
    const body = await search();
    expect(body.results.flatMap((r) => r.platforms).filter((p) => p.sourceId === 'audius')).toEqual([]);
  });

  it('an Audius error is not cached as "not on Audius"', async () => {
    mockUpstreams(() => new Response('upstream down', { status: 503 }));
    await search();
    expect(cacheDecisions.get(AUDIUS_KEY)).toBe(false);
  });

  it('an answer in an unexpected shape is not cached, and is reported', async () => {
    mockUpstreams(() => new Response(JSON.stringify({ users: [] }), { status: 200 }));
    await search();
    expect(cacheDecisions.get(AUDIUS_KEY)).toBe(false);
    expect(captureMessage.mock.calls.some(([m]) => String(m).startsWith('[Audius]'))).toBe(true);
  });
});

describe('Acid Nation in search', () => {
  it('puts a matching catalogue artist on the results, with its page link', async () => {
    mockUpstreams(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    findAcidNationArtists.mockResolvedValue([
      { slug: 'ZzqxTest', name: 'Zzqx Test Artist', name_norm: 'zzqxtestartist' },
      // The database applies the name rule; search applies it again and drops this one.
      { slug: 'other', name: 'Zzqx Test Artist Tribute', name_norm: 'zzqxtestartisttribute' },
      // A shorter name the query starts with: fine for joining a card elsewhere, never for making one.
      { slug: 'short', name: 'Zzqx', name_norm: 'zzqx' },
    ]);

    const body = await search();

    expect(findAcidNationArtists).toHaveBeenCalledWith('zzqxtestartist');
    const links = body.results.flatMap((r) => r.platforms).filter((p) => p.sourceId === 'acidnation');
    expect(links.map((p) => p.url)).toEqual(['https://acidnation.com/artist/ZzqxTest']);
  });

  it('a catalogue read that fails is a failed source, not "nobody on Acid Nation"', async () => {
    mockUpstreams(new Response(JSON.stringify({ data: [] }), { status: 200 }));
    findAcidNationArtists.mockRejectedValue(new Error('acidnation_artist_matches failed: timeout'));

    await search();

    expect(failedPlatformReports('acidnation')).toHaveLength(1);
  });
});
