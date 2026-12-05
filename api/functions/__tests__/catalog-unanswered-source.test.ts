// A source that was never asked is not a source that said zero.
//
// Discogs shares one fetch budget across the whole batch. An artist late in a batch can find it
// already spent, and before this fix that run was recorded as a *successful* catalogue of 0
// releases: it overwrote the stored count and fired "[catalog] release count dropped to zero"
// for artists whose catalogue was fine (Bob Mould, Mat Zo, IDEMI in December 2026, all
// Discogs-only). These tests pin the difference between "no answer" and "answered with nothing".

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  claimArtistForCatalog: vi.fn(),
  getArtistForCatalog: vi.fn(),
  persistReleases: vi.fn(),
  persistFaircampReleases: vi.fn(),
  persistReleaseDetail: vi.fn(),
  recordCatalogOutcome: vi.fn(),
  attachDiscoveredSource: vi.fn(),
  persistDiscogsReleases: vi.fn(),
  persistJamcoopReleases: vi.fn(),
  persistMirloReleases: vi.fn(),
  persistMusicBrainzEnrichment: vi.fn(),
  safeFetch: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('../db', () => ({
  claimArtistForCatalog: mocks.claimArtistForCatalog,
  getArtistForCatalog: mocks.getArtistForCatalog,
  persistReleases: mocks.persistReleases,
  persistFaircampReleases: mocks.persistFaircampReleases,
  persistReleaseDetail: mocks.persistReleaseDetail,
  recordCatalogOutcome: mocks.recordCatalogOutcome,
  attachDiscoveredSource: mocks.attachDiscoveredSource,
  persistDiscogsReleases: mocks.persistDiscogsReleases,
  persistJamcoopReleases: mocks.persistJamcoopReleases,
  persistMirloReleases: mocks.persistMirloReleases,
  persistMusicBrainzEnrichment: mocks.persistMusicBrainzEnrichment,
}));

vi.mock('../safe-fetch', () => ({
  safeFetch: mocks.safeFetch,
  safeHostname: (u: string) => {
    try {
      return new URL(u).hostname;
    } catch {
      return '<unparseable>';
    }
  },
}));

import { handler } from '../catalog-artist-background';

const SECRET = 'test-secret-value';
const ARTIST = '00000001-1111-1111-1111-111111111111';

async function run(artistIds: string[]) {
  const promise = handler({
    httpMethod: 'POST',
    headers: { authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({ artistIds, trigger: 'scheduled' }),
  });
  await vi.runAllTimersAsync();
  return promise;
}

function discogsOnly(id: string) {
  return { id, name: `Artist ${id.slice(0, 8)}`, discogsUrl: `https://www.discogs.com/artist/${Number(id.slice(0, 8))}-Someone` };
}

/** Every recordCatalogOutcome call that claims a successful zero. */
function recordedZeros() {
  return mocks.recordCatalogOutcome.mock.calls.filter(
    ([, outcome]) => 'releasesFound' in outcome && outcome.releasesFound === 0
  );
}

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  process.env.INTERNAL_FUNCTION_SECRET = SECRET;
  process.env.RELEASE_CATALOG_ENABLED = 'true';
  process.env.URL = 'https://unstream.stream';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.claimArtistForCatalog.mockResolvedValue(true);
  mocks.getArtistForCatalog.mockImplementation((id: string) => Promise.resolve(discogsOnly(id)));
  mocks.persistDiscogsReleases.mockResolvedValue([]);
  vi.stubGlobal('fetch', mocks.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.env = { ...originalEnv };
});

function discogsResponds(handlerFn: (url: string) => { ok: boolean; status: number; json?: () => Promise<unknown> }) {
  mocks.fetch.mockImplementation((url: string) => {
    if (String(url).includes('api.discogs.com')) return Promise.resolve(handlerFn(String(url)));
    // MusicBrainz and anything else: unreachable, which those passes already tolerate.
    return Promise.resolve({ ok: false, status: 503 });
  });
}

describe('a Discogs-only artist with no answer from Discogs', () => {
  it('does not record a zero when Discogs refuses the listing', async () => {
    discogsResponds(() => ({ ok: false, status: 429 }));

    const response = await run([ARTIST]);

    expect(response.statusCode).toBe(200);
    expect(recordedZeros()).toEqual([]);
  });

  it('does not record a zero when the shared Discogs budget is already spent', async () => {
    // Each artist has two (empty) listing pages, so each costs two fetches. The budget is 30, so
    // the 16th and 17th artists find it spent before they are ever asked about.
    discogsResponds(() => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ releases: [], pagination: { pages: 2 } }),
    }));
    const ids = Array.from({ length: 17 }, (_, i) => `${String(i + 1).padStart(8, '0')}-1111-1111-1111-111111111111`);

    await run(ids);

    const discogsCalls = mocks.fetch.mock.calls.filter(([u]) => String(u).includes('api.discogs.com'));
    expect(discogsCalls).toHaveLength(30);
    // The 15 that were asked answered "nothing" and are recorded as such; the 2 that were never
    // asked are not.
    const zeroIds = recordedZeros().map(([id]) => id);
    expect(zeroIds).toEqual(ids.slice(0, 15));
  });
});

describe('a Discogs-only artist Discogs answers for', () => {
  it('still records a genuine zero', async () => {
    discogsResponds(() => ({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ releases: [], pagination: { pages: 1 } }),
    }));

    await run([ARTIST]);

    expect(mocks.recordCatalogOutcome).toHaveBeenCalledWith(ARTIST, { releasesFound: 0, releasesDetailed: 0 });
  });
});
