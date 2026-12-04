import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockCreateClient: vi.fn(() => ({ from: mocks.mockFrom })),
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: mocks.mockCreateClient,
}));

// A Redis that misses unless a test says otherwise, so the real cacheGetOrFetch runs and what it
// writes can be checked. Never the real one: the environment may hold production credentials.
vi.mock('../redis', () => ({
  getRedis: () => ({ get: mocks.cacheGet, set: mocks.cacheSet }),
  reportRedisFailure: vi.fn(),
}));

vi.mock('../ratelimit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ratelimit')>()),
  checkRateLimit: vi.fn(async () => ({ limited: false })),
}));

import { handler } from '../artist-directory';

/** PostgREST's `max-rows` on this project. Reads above it are truncated silently. */
const CAP = 1000;

/**
 * A filtered query that behaves the way PostgREST really does.
 *
 * Awaiting it directly — the bare `.select().eq()` this endpoint used to do — resolves to the
 * *first `CAP` rows only*, with `error: null`, exactly as production would. `.range(from, to)`
 * returns that window instead. So a handler that forgets to page still gets a successful-looking
 * response here and fails on the row count, which is the failure that matters.
 */
function cappedQuery<T>(rows: T[]) {
  const respond = (data: T[]) => Promise.resolve({ data, error: null });
  return {
    range: vi.fn((from: number, to: number) => respond(rows.slice(from, to + 1))),
    then: (
      onFulfilled: (value: { data: T[]; error: null }) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) => respond(rows.slice(0, CAP)).then(onFulfilled, onRejected),
  };
}

/** A Bandcamp link, which is what makes an artist eligible for this index at all. */
const bandcamp = (sub: string) => [{ platform: 'bandcamp', url: `https://${sub}.bandcamp.com` }];

function verifiedArtists(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    slug: `artist-${String(i).padStart(4, '0')}`,
    name: `Artist ${String(i).padStart(4, '0')}`,
    image_url: null,
    died_on: null,
    artist_links: bandcamp(`artist${i}`),
  }));
}

describe('artist-directory handler', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.mockCreateClient.mockReturnValue({ from: mocks.mockFrom });
    mocks.cacheGet.mockResolvedValue(null);
    mocks.cacheSet.mockResolvedValue('OK');
    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_KEY = 'service-key';
  });

  it('scope=known lists verified (unclaimed) artists, sorted by name, with no join', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        eq: vi.fn((column: string, value: string) => {
          expect(column).toBe('match_confidence');
          expect(value).toBe('verified');
          return cappedQuery([
            { slug: 'zzz-artist', name: 'ZZZ Artist', image_url: null, died_on: null, artist_links: bandcamp('zzz') },
            { slug: 'patrick-hardy', name: 'Patrick Hardy', image_url: 'https://img/p.jpg', died_on: null, artist_links: bandcamp('patrickhardy') },
          ]);
        }),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.artists).toEqual([
      { slug: 'patrick-hardy', name: 'Patrick Hardy', imageUrl: 'https://img/p.jpg' },
      { slug: 'zzz-artist', name: 'ZZZ Artist', imageUrl: null },
    ]);
    // Only one table touched — no artist_profiles join for the known scope.
    expect(mocks.mockFrom).toHaveBeenCalledWith('artists');
    expect(mocks.mockFrom).not.toHaveBeenCalledWith('artist_profiles');
  });

  // The regression this endpoint was one page away from: 958 verified artists in production on
  // 2026-08-04, and a bare .select() drops everything past 1,000 with no error to notice.
  it('scope=known pages past the 1,000-row PostgREST cap instead of truncating', async () => {
    const rows = verifiedArtists(1042);
    const eq = vi.fn(() => cappedQuery(rows));
    mocks.mockFrom.mockReturnValue({ select: vi.fn(() => ({ eq })) });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    expect(res.statusCode).toBe(200);

    const body = JSON.parse(res.body);
    expect(body.artists).toHaveLength(1042);
    // The tail is the part a truncated read loses.
    expect(body.artists[1041]).toEqual({ slug: 'artist-1041', name: 'Artist 1041', imageUrl: null });
    expect(new Set(body.artists.map((a: { slug: string }) => a.slug)).size).toBe(1042);

    // Two ranged pages: rows 0–999 (full, so keep going) then 1000–1999 (short, so stop).
    const ranges = eq.mock.results.flatMap(r => (r.value as { range: { mock: { calls: number[][] } } }).range.mock.calls);
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it('scope=known returns 500 on a query error', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          range: vi.fn(() => Promise.resolve({ data: null, error: { message: 'boom' } })),
        })),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    expect(res.statusCode).toBe(500);
  });

  it('leaves out artists who have died', async () => {
    // Their /artist/ pages stay — an estate really does sell the music, and pointing a fan there is
    // the point of the site. It is this index that would misrepresent them, because its subtitle
    // addresses them as artists available to support.
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        eq: vi.fn(() =>
          cappedQuery([
            { slug: 'living', name: 'Living Artist', image_url: null, died_on: null, artist_links: bandcamp('living') },
            { slug: 'elliott-smith', name: 'Elliott Smith', image_url: null, died_on: '2003-10-21', artist_links: bandcamp('elliottsmith') },
          ])
        ),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    expect(JSON.parse(res.body).artists.map((a: { slug: string }) => a.slug)).toEqual(['living']);
  });

  it('leaves out artists with nothing a fan can buy from', async () => {
    // The page promises these artists "have music available for direct purchase". Instagram and a
    // Subvert search placeholder are not that — three rows had exactly this shape.
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        eq: vi.fn(() =>
          cappedQuery([
            { slug: 'smashcolor', name: 'Smashcolor', image_url: null, died_on: null, artist_links: [
              { platform: 'instagram', url: 'https://instagram.com/smashcolor' },
              { platform: 'subvert', url: 'https://www.subvert.fm/discover?q=Smashcolor&type=artist' },
            ] },
            { slug: 'nine-inch-nails', name: 'Nine Inch Nails', image_url: null, died_on: null, artist_links: [
              { platform: 'youtube', url: 'https://youtube.com/nin' },
              { platform: 'qobuz', url: 'https://www.qobuz.com/us-en/interpreter/nine-inch-nails/12345' },
            ] },
            { slug: 'no-links', name: 'No Links', image_url: null, died_on: null, artist_links: null },
          ])
        ),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    // Qobuz is a marketplace, so Nine Inch Nails qualifies; a social account and a search URL do not.
    expect(JSON.parse(res.body).artists.map((a: { slug: string }) => a.slug)).toEqual(['nine-inch-nails']);
  });

  it('still serves the index if died_on does not exist yet', async () => {
    // A push to main deploys the functions and runs supabase-migrate concurrently, so there is a
    // window where this function is live and migration 20260804130000 has not run. Degrade to an
    // unfiltered index rather than a 500.
    const selects: string[] = [];
    mocks.mockFrom.mockReturnValue({
      select: vi.fn((columns: string) => {
        selects.push(columns);
        return {
          eq: vi.fn(() =>
            columns.includes('died_on')
              ? { range: vi.fn(() => Promise.resolve({ data: null, error: { message: 'column artists.died_on does not exist' } })) }
              : cappedQuery([{ slug: 'a', name: 'A', image_url: null, artist_links: bandcamp('a') }])
          ),
        };
      }),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'known' } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).artists.map((a: { slug: string }) => a.slug)).toEqual(['a']);
    expect(selects[0]).toContain('died_on');
    expect(selects[selects.length - 1]).not.toContain('died_on');
  });

  /** A claimed profile row as the embedded read returns it. */
  function claimedProfile(slug: string, name: string, imageUrl: string | null, customImageUrl: string | null = null) {
    return { custom_image_url: customImageUrl, artists: { slug, name, image_url: imageUrl } };
  }

  it('default scope lists claimed artists in one embedded read, sorted, custom photo first', async () => {
    const selects: string[] = [];
    mocks.mockFrom.mockReturnValue({
      select: vi.fn((columns: string) => {
        selects.push(columns);
        return {
          not: vi.fn((column: string) => {
            expect(column).toBe('verified_at');
            return cappedQuery([
              claimedProfile('zola', 'Zola', null),
              claimedProfile('kid-lightbulbs', 'Kid Lightbulbs', 'https://img/k.jpg', 'https://img/custom.jpg'),
              claimedProfile('beths', 'The Beths', 'https://img/b.jpg'),
            ]);
          }),
        };
      }),
    });

    const res = await handler({ httpMethod: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).artists).toEqual([
      { slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', imageUrl: 'https://img/custom.jpg' },
      { slug: 'beths', name: 'The Beths', imageUrl: 'https://img/b.jpg' },
      { slug: 'zola', name: 'Zola', imageUrl: null },
    ]);
    // One table, one select: profiles-then-artists was two database round trips per visit.
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    expect(mocks.mockFrom).toHaveBeenCalledWith('artist_profiles');
    expect(selects).toEqual(['custom_image_url, artists!inner(slug, name, image_url)']);
  });

  it('default scope pages past the 1,000-row PostgREST cap instead of truncating', async () => {
    const profiles = Array.from({ length: 1150 }, (_, i) =>
      claimedProfile(`artist-${String(i).padStart(4, '0')}`, `Artist ${String(i).padStart(4, '0')}`, null),
    );
    mocks.mockFrom.mockReturnValue({ select: vi.fn(() => ({ not: vi.fn(() => cappedQuery(profiles)) })) });

    const res = await handler({ httpMethod: 'GET' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).artists).toHaveLength(1150);
  });

  it('default scope caches the list under its own key, and answers from it without the database', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({ not: vi.fn(() => cappedQuery([claimedProfile('zola', 'Zola', null)])) })),
    });
    await handler({ httpMethod: 'GET' });
    expect(mocks.cacheSet).toHaveBeenCalledWith(
      'artist-directory:claimed',
      [{ slug: 'zola', name: 'Zola', imageUrl: null }],
      { ex: 3600 },
    );

    mocks.mockFrom.mockClear();
    mocks.cacheGet.mockResolvedValue([{ slug: 'cached', name: 'Cached', imageUrl: null }]);
    const res = await handler({ httpMethod: 'GET' });
    expect(JSON.parse(res.body).artists).toEqual([{ slug: 'cached', name: 'Cached', imageUrl: null }]);
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('serves both lists from one durable, tagged CDN entry that a purge can clear', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        not: vi.fn(() => cappedQuery([claimedProfile('zola', 'Zola', null)])),
        eq: vi.fn(() => cappedQuery(verifiedArtists(1))),
      })),
    });

    for (const scope of [undefined, 'known']) {
      const res = await handler({ httpMethod: 'GET', queryStringParameters: scope ? { scope } : {} });
      expect(res.statusCode).toBe(200);
      expect(res.headers['Netlify-CDN-Cache-Control']).toBe('public, durable, s-maxage=3600, stale-while-revalidate=86400');
      expect(res.headers['Cache-Tag']).toBe('artist-directory');
      expect(res.headers['Cache-Control']).toBe('public, max-age=300');
    }
  });

  it('default scope returns an uncacheable 500 when the profile read fails, not an empty list', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        not: vi.fn(() => ({
          range: vi.fn(() => Promise.resolve({ data: null, error: { message: 'boom' } })),
        })),
      })),
    });

    const res = await handler({ httpMethod: 'GET' });
    expect(res.statusCode).toBe(500);
    // A 200 here would be cached for an hour as "there are no claimed artists".
    expect(res.headers['Cache-Control']).toBeUndefined();
    expect(res.headers['Netlify-CDN-Cache-Control']).toBeUndefined();
    // And nothing went to Redis: a failed read is not a result.
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it('an unrecognized scope value falls back to the claimed (default) path', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        not: vi.fn(() => cappedQuery([])),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'bogus' } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).artists).toEqual([]);
    expect(mocks.mockFrom).toHaveBeenCalledWith('artist_profiles');
  });

  // The weekly social-posts Action reads this instead of holding the service key.
  it('scope=aliases maps each retired slug to the current one, and only that', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn((columns: string) => {
        expect(columns).toBe('alias, artists!inner(slug)');
        return cappedQuery([
          { alias: 'trentem-ller', artists: { slug: 'trentemoller' } },
          { alias: 'orphan', artists: null },
        ]);
      }),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'aliases' } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ aliases: [{ alias: 'trentem-ller', slug: 'trentemoller' }] });
    expect(mocks.mockFrom).toHaveBeenCalledWith('artist_slug_aliases');
    expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
  });

  it('scope=aliases answers a failed read with an uncached 500, not an empty list', async () => {
    mocks.mockFrom.mockReturnValue({
      select: vi.fn(() => ({
        range: vi.fn(() => Promise.resolve({ data: null, error: { message: 'boom' } })),
      })),
    });

    const res = await handler({ httpMethod: 'GET', queryStringParameters: { scope: 'aliases' } });
    expect(res.statusCode).toBe(500);
    expect(res.headers['Cache-Control']).toBeUndefined();
  });
});
