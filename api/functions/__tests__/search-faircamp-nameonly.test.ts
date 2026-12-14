// The Faircamp name-only path — the one search phase that fetched artist-run Faircamp servers
// serially, once per search, even for repeat queries. What must hold after the memo and the
// parallel pre-pass:
//
//   - A page the site ANSWERED is memoized: a second search for the same query does not
//     refetch it, whether it carried release titles or none.
//   - A page the site did NOT answer (non-ok) is never memoized: the next search tries again,
//     which is "never cache uncertainty" in miniature.
//   - Both decisions the titles gate (verified name-only card, release-title merge evidence)
//     still come out as they did before the fetch moved earlier.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../redis', () => ({
  getRedis: () => null,
  reportRedisFailure: vi.fn(),
}));

const safeFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../safe-fetch', () => ({
  safeFetch: safeFetchMock,
  FETCH_USER_AGENT: 'Unstream test',
}));

vi.mock('../../search/bandcamp-probe', () => ({
  findBandcampArtist: vi.fn(async () => null),
}));

const mocks = vi.hoisted(() => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
  getArtistBySlug: vi.fn(async (): ReturnType<typeof import('../db').getArtistBySlug> => null),
  getArtistsBySlugs: vi.fn(async () => new Map()),
  findKnownArtistSlugsByName: vi.fn(async () => [] as string[]),
}));

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureMessage: mocks.captureMessage, captureException: mocks.captureException },
  withSentry: <T>(fn: T) => fn,
}));

vi.mock('../db', async (importOriginal) => {
  const original = await importOriginal<typeof import('../db')>();
  return {
    ...original,
    getArtistBySlug: mocks.getArtistBySlug,
    getArtistsBySlugs: mocks.getArtistsBySlugs,
    findKnownArtistSlugsByName: mocks.findKnownArtistSlugsByName,
    persistSearchResults: vi.fn(async () => {}),
    getMergeOverrides: vi.fn(async () => []),
    getLinkSuppressions: vi.fn(async () => []),
  };
});

vi.mock('../request-persist', () => ({ requestSearchPersist: vi.fn(async () => 'background') }));

import { handler } from '../search-sources';

/** Faircamp pages are `div.release > a` pairs: cover link first, title link second. */
const RELEASES_HTML = `<html><body>
  <div class="release"><a href="/cover1"></a><a href="/r/first-tape">First Tape</a></div>
  <div class="release"><a href="/cover2"></a><a href="/r/second-tape">Second Tape</a></div>
</body></html>`;
const EMPTY_PAGE_HTML = '<html><body><p>no releases here</p></body></html>';

function mockDirectoryFetch(directory: Record<string, { title: string; artists: string[]; description: string }>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === 'https://faircamp.webr.ing/directory.json') return Response.json(directory);
    if (url === 'https://jam.coop/artists') return new Response('<html><body></body></html>');
    if (url.startsWith('https://musicbrainz.org/')) return Response.json({ artists: [] });
    return new Response('not found', { status: 404 });
  });
}

function faircampCallsTo(url: string): number {
  return safeFetchMock.mock.calls.filter(([calledUrl]) => calledUrl === url).length;
}

interface SearchPlatform { sourceId?: string; allReleaseTitles?: string[] }
interface SearchHit { name?: string; platforms?: SearchPlatform[] }

async function search(query: string): Promise<SearchHit[]> {
  const response = await handler({ httpMethod: 'GET', queryStringParameters: { query } });
  if (!response) throw new Error('search handler returned no response');
  return JSON.parse(response.body).results;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getArtistBySlug.mockResolvedValue(null);
  mocks.getArtistsBySlugs.mockResolvedValue(new Map());
  mocks.findKnownArtistSlugsByName.mockResolvedValue([]);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Faircamp name-only results', () => {
  it('memoizes a page that answered, and retries one that did not', async () => {
    mockDirectoryFetch({
      'zzqx.example': { title: 'Zzqx', artists: ['Zzqx'], description: '' },
      'zzqxfox.example': { title: 'Zzqx Fox', artists: ['Zzqx Fox'], description: '' },
    });
    safeFetchMock.mockImplementation(async (url: string) => {
      if (url === 'https://zzqx.example') return new Response(RELEASES_HTML);
      return new Response('down', { status: 500 });
    });

    const first = await search('Zzqx');

    const answered = first.find(r => r.name === 'Zzqx');
    const failed = first.find(r => r.name === 'Zzqx Fox');
    expect(answered?.platforms?.find(p => p.sourceId === 'faircamp')?.allReleaseTitles)
      .toEqual(['firsttape', 'secondtape']);
    expect(failed?.platforms?.find(p => p.sourceId === 'faircamp')?.allReleaseTitles)
      .toBeUndefined();
    // Both groups fetched in the first search, concurrently.
    expect(faircampCallsTo('https://zzqx.example')).toBe(1);
    expect(faircampCallsTo('https://zzqxfox.example')).toBe(1);

    await search('Zzqx');

    // The page that answered is served from the memo; the one that failed is retried —
    // a failed fetch is not "no releases", so it was never cached.
    expect(faircampCallsTo('https://zzqx.example')).toBe(1);
    expect(faircampCallsTo('https://zzqxfox.example')).toBe(2);
  });

  it('memoizes a page that answered with no releases', async () => {
    mockDirectoryFetch({
      'zzqxb.example': { title: 'Zzqxb', artists: ['Zzqxb'], description: '' },
    });
    safeFetchMock.mockImplementation(async () => new Response(EMPTY_PAGE_HTML));

    await search('Zzqxb');
    expect(faircampCallsTo('https://zzqxb.example')).toBe(1);

    await search('Zzqxb');
    // Answered-empty is an answer: within the TTL the page is not refetched.
    expect(faircampCallsTo('https://zzqxb.example')).toBe(1);
  });
});
