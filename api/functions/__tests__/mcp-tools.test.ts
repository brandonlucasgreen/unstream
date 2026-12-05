import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AggregatedResult } from '../search-utils';

// The tools in api/lib/tools/: each calls an endpoint's plain function and shapes its answer.
// The plain functions are mocked here; what they answer is their own tests' business.

const mocks = vi.hoisted(() => ({
  searchSources: vi.fn(),
  findStoredArtists: vi.fn(),
  resolveUrl: vi.fn(),
  getFeatureFlag: vi.fn(),
  tipEligibility: vi.fn(),
  getTipsLiveSlugs: vi.fn(),
  artistPage: vi.fn(),
  publicSavedArtists: vi.fn(),
}));

vi.mock('../search-sources', () => ({ searchSources: mocks.searchSources }));
vi.mock('../stored-artists', () => ({ findStoredArtists: mocks.findStoredArtists }));
vi.mock('../resolve-url', () => ({ resolveUrl: mocks.resolveUrl }));
vi.mock('../feature-flags', () => ({ getFeatureFlag: mocks.getFeatureFlag }));
vi.mock('../tips-db', () => ({ tipEligibility: mocks.tipEligibility, getTipsLiveSlugs: mocks.getTipsLiveSlugs }));
vi.mock('../artist-page', () => ({ artistPage: mocks.artistPage }));
vi.mock('../public-saved-artists', () => ({ publicSavedArtists: mocks.publicSavedArtists }));

const { searchArtists, SEARCH_DEADLINE_MS } = await import('../../lib/tools/search-artists');
const { lookupArtists, LIVE_SEARCH_LIMIT, MAX_LINKS_PER_CALL } = await import('../../lib/tools/lookup-artists');
const { getArtist } = await import('../../lib/tools/get-artist');
const { listArtistReleases } = await import('../../lib/tools/list-artist-releases');
const { getTipLink } = await import('../../lib/tools/get-tip-link');
const { getPublicList } = await import('../../lib/tools/get-public-list');

const call = { clientName: 'test' };

function card(name: string, extra: Partial<AggregatedResult> = {}): AggregatedResult {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    id: `id-${slug}`,
    name,
    type: 'artist',
    platforms: [
      { sourceId: 'mirlo', url: `https://mirlo.space/${slug}` },
      { sourceId: 'bandcamp', url: `https://bandcamp.com/search?q=${slug}` },
    ],
    matchConfidence: 'verified',
    knownSlug: slug,
    ...extra,
  } as AggregatedResult;
}

const searchAnswer = (results: AggregatedResult[]) => ({ status: 200, body: { query: 'q', results, hasPendingEnrichment: false } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getFeatureFlag.mockResolvedValue(true);
  mocks.getTipsLiveSlugs.mockResolvedValue(new Set());
  mocks.findStoredArtists.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('search_artists', () => {
  it('describes artist cards only, with payouts and search links marked', async () => {
    mocks.searchSources.mockResolvedValue(searchAnswer([
      card('Kid Lightbulbs', { location: { city: 'Brooklyn', country: 'United States' } }),
      { ...card('An Album'), type: 'album' },
    ]));

    const outcome = await searchArtists.handler({ query: 'kid lightbulbs' }, call);

    expect(mocks.searchSources).toHaveBeenCalledWith({ query: 'kid lightbulbs', mode: 'fuzzy' });
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.data.complete).toBe(true);
    expect(outcome.data.results).toHaveLength(1);
    const [result] = outcome.data.results;
    expect(result).toMatchObject({
      name: 'Kid Lightbulbs',
      slug: 'kid-lightbulbs',
      pageUrl: 'https://unstream.stream/artist/kid-lightbulbs',
      location: 'Brooklyn, United States',
      takesTips: false,
    });
    expect(result.links[0]).toMatchObject({ platform: 'mirlo', searchOnly: false, category: 'marketplace' });
    expect(result.links[0].payoutPercent).toBeTruthy();
    expect(result.links[1].searchOnly).toBe(true);
  });

  it('falls back to the artists Unstream holds when the live search runs out of time', async () => {
    vi.useFakeTimers();
    mocks.searchSources.mockReturnValue(new Promise(() => {}));
    mocks.findStoredArtists.mockResolvedValue([card('Held Artist', { matchConfidence: 'claimed', claimedSlug: 'held-artist' })]);

    const pending = searchArtists.handler({ query: 'held artist', exact: true }, call);
    await vi.advanceTimersByTimeAsync(SEARCH_DEADLINE_MS);
    const outcome = await pending;

    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.data.complete).toBe(false);
    expect(outcome.data.results.map((r) => r.pageUrl)).toEqual(['https://unstream.stream/a/held-artist']);
    expect(mocks.findStoredArtists).toHaveBeenCalledWith('held artist', 'exact');
  });

  it("relays the search's own refusal as a sentence", async () => {
    mocks.searchSources.mockResolvedValue({ status: 400, body: { error: 'Query cannot be empty' } });
    expect(await searchArtists.handler({ query: ' ' }, call)).toEqual({ ok: false, message: 'Query cannot be empty.' });
  });
});

describe('lookup_artists', () => {
  it('answers from stored artists first and searches only a few of the rest live', async () => {
    mocks.findStoredArtists.mockImplementation(async (query: string) =>
      query.toLowerCase() === 'stored one' ? [card('Stored One'), card('Stored One Tribute')] : []);
    mocks.searchSources.mockImplementation(async ({ query }: { query: string }) =>
      searchAnswer(query.toLowerCase() === 'live one' ? [card('Live One')] : []));

    const names = ['Stored One', 'Live One', 'Nobody A', 'Nobody B', 'Nobody C', 'stored one'];
    const outcome = await lookupArtists.handler({ artists: names }, call);
    if (!outcome.ok) throw new Error(outcome.message);

    // The repeated name is looked up once.
    expect(outcome.data.results.map((r) => r.input)).toEqual(['Stored One', 'Live One', 'Nobody A', 'Nobody B', 'Nobody C']);
    const [stored, live, a, b, c] = outcome.data.results;
    // Only the exact name counts as a stored match, never one that merely contains it.
    expect(stored).toMatchObject({ status: 'found', source: 'stored' });
    expect(stored.matches.map((m) => m.name)).toEqual(['Stored One']);
    expect(live).toMatchObject({ status: 'found', source: 'live' });
    expect([a.status, b.status]).toEqual(['not_found', 'not_found']);
    expect(c.status).toBe('not_checked');

    expect(outcome.data.liveSearched).toBe(LIVE_SEARCH_LIMIT);
    expect(mocks.searchSources).toHaveBeenCalledTimes(LIVE_SEARCH_LIMIT);
    for (const [args] of mocks.searchSources.mock.calls) expect(args.mode).toBe('exact');
  });

  it('reads names from streaming links, and says when one could not be read', async () => {
    mocks.resolveUrl.mockImplementation(async ({ url }: { url: string }) =>
      url.endsWith('/good') ? { status: 200, body: { artistName: 'Linked Artist', source: 'spotify' } } : { status: 404, body: {} });
    mocks.findStoredArtists.mockImplementation(async (q: string) => (q.toLowerCase() === 'linked artist' ? [card('Linked Artist')] : []));

    const outcome = await lookupArtists.handler({
      artists: ['https://open.spotify.com/artist/good', 'https://open.spotify.com/artist/bad'],
    }, call);
    if (!outcome.ok) throw new Error(outcome.message);

    expect(outcome.data.results[0]).toMatchObject({ name: 'Linked Artist', status: 'found' });
    expect(outcome.data.results[1]).toMatchObject({ name: null, status: 'unreadable_link', matches: [] });
    expect(mocks.searchSources).not.toHaveBeenCalled();
  });

  it(`reads at most ${10} links per call and leaves the rest not_checked`, async () => {
    mocks.resolveUrl.mockImplementation(async ({ url }: { url: string }) =>
      ({ status: 200, body: { artistName: `Artist ${url.split('/').pop()}`, source: 'spotify' } }));
    const links = Array.from({ length: MAX_LINKS_PER_CALL + 5 }, (_, i) => `https://open.spotify.com/artist/a${i}`);

    const outcome = await lookupArtists.handler({ artists: links }, call);
    if (!outcome.ok) throw new Error(outcome.message);

    expect(MAX_LINKS_PER_CALL).toBe(10);
    expect(mocks.resolveUrl).toHaveBeenCalledTimes(MAX_LINKS_PER_CALL);
    const unread = outcome.data.results.slice(MAX_LINKS_PER_CALL);
    expect(unread.every((r) => r.status === 'not_checked' && r.name === null)).toBe(true);
  });

  it('starts no more link reads once the deadline has passed', async () => {
    vi.useFakeTimers();
    // Each read takes 5s (resolve-url's own timeout), four at a time: reads 1-4 run 0-5s, reads
    // 5-8 run 5-10s, and the 8s deadline passes during the second batch. Reads 9 and 10 would
    // start at 10s; with the stop, they never do.
    mocks.resolveUrl.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ status: 404, body: {} }), 5_000)));
    const links = Array.from({ length: MAX_LINKS_PER_CALL }, (_, i) => `https://open.spotify.com/artist/h${i}`);

    const pending = lookupArtists.handler({ artists: links }, call);
    await vi.advanceTimersByTimeAsync(60_000);
    const outcome = await pending;

    expect(mocks.resolveUrl).toHaveBeenCalledTimes(8);
    expect(outcome.ok && outcome.data.results.every((r) => r.status === 'unreadable_link')).toBe(true);
  });

  it('marks stored artists who take tips, behind the fan-facing tips flag', async () => {
    mocks.findStoredArtists.mockResolvedValue([card('Tipped', { claimedSlug: 'tipped', matchConfidence: 'claimed' })]);
    mocks.getTipsLiveSlugs.mockResolvedValue(new Set(['tipped']));

    const on = await lookupArtists.handler({ artists: ['Tipped'] }, call);
    expect(on.ok && on.data.results[0].matches[0].takesTips).toBe(true);

    mocks.getFeatureFlag.mockResolvedValue(false);
    const off = await lookupArtists.handler({ artists: ['Tipped'] }, call);
    expect(off.ok && off.data.results[0].matches[0].takesTips).toBe(false);
  });
});

const page = (overrides: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    artist: { id: 'a1', slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', imageUrl: null, matchConfidence: 'claimed', country: 'United States', countryCode: 'US', city: 'Brooklyn' },
    profile: { bio: '  We make songs.  ', verifiedAt: '2026-01-01' },
    linkGroups: [
      { section: 'marketplaces', links: [{ platform: 'bandcamp', url: 'https://kidlightbulbs.bandcamp.com', displayName: null, payoutPercent: '80-85%', bandcampFriday: false }], dividerIndexes: [] },
      { section: 'social', links: [], dividerIndexes: [] },
    ],
    releases: Array.from({ length: 25 }, (_, i) => ({
      slug: `r${i}`, title: `Record ${i}`, releaseType: 'album', releaseDate: null, status: 'released',
      offerSummary: 'from $8', platforms: ['bandcamp'],
    })),
    releaseCount: 25,
    bandcampFriday: false,
    tips: { enabled: true, goals: [] },
    ...overrides,
  },
});

describe('get_artist', () => {
  it("describes the page, with the artist's own bio only on a claimed page", async () => {
    mocks.artistPage.mockResolvedValue(page());
    const outcome = await getArtist.handler({ slug: 'kid-lightbulbs' }, call);
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.data).toMatchObject({
      name: 'Kid Lightbulbs',
      pageUrl: 'https://unstream.stream/a/kid-lightbulbs',
      bio: 'We make songs.',
      takesTips: true,
      releaseCount: 25,
    });
    expect(outcome.data.sections).toEqual([
      { section: 'marketplaces', links: [{ platform: 'bandcamp', name: 'Bandcamp', url: 'https://kidlightbulbs.bandcamp.com', payoutPercent: '80-85%' }] },
    ]);
    expect(outcome.data.recentReleases).toHaveLength(5);

    mocks.artistPage.mockResolvedValue(page({ profile: { bio: 'Scraped text', verifiedAt: null } }));
    const unclaimed = await getArtist.handler({ slug: 'kid-lightbulbs' }, call);
    expect(unclaimed.ok && unclaimed.data.bio).toBeNull();
  });

  it('says a slug is unknown and where to get a real one', async () => {
    mocks.artistPage.mockResolvedValue({ status: 404, body: { error: 'Artist not found' } });
    const outcome = await getArtist.handler({ slug: 'made-up' }, call);
    expect(outcome).toEqual({ ok: false, message: expect.stringMatching(/rather than guessing/) });
  });
});

describe('list_artist_releases', () => {
  it('pages through the releases the artist page shows', async () => {
    mocks.artistPage.mockResolvedValue(page());
    const first = await listArtistReleases.handler({ slug: 'kid-lightbulbs' }, call);
    if (!first.ok) throw new Error(first.message);
    expect(first.data.releases).toHaveLength(20);
    expect(first.data.nextOffset).toBe(20);
    expect(first.data.releases[0].pageUrl).toBe('https://unstream.stream/a/kid-lightbulbs/r0');

    const rest = await listArtistReleases.handler({ slug: 'kid-lightbulbs', offset: 20 }, call);
    expect(rest.ok && rest.data.releases.map((r) => r.slug)).toEqual(['r20', 'r21', 'r22', 'r23', 'r24']);
    expect(rest.ok && rest.data.nextOffset).toBeNull();
  });
});

describe('get_tip_link', () => {
  it('gives the tip page only for an artist taking tips', async () => {
    mocks.tipEligibility.mockResolvedValue({ ok: true, artist: { id: 'a1', slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', imageUrl: null }, account: {} });
    expect(await getTipLink.handler({ slug: 'kid-lightbulbs' }, call)).toEqual({
      ok: true,
      data: { artist: { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }, tipUrl: 'https://unstream.stream/tip/kid-lightbulbs' },
    });
  });

  it("relays why an artist isn't taking tips, with no link", async () => {
    mocks.tipEligibility.mockResolvedValue({ ok: false, status: 409, reason: "Kid Lightbulbs isn't taking tips yet" });
    const outcome = await getTipLink.handler({ slug: 'kid-lightbulbs' }, call);
    expect(outcome).toEqual({ ok: false, message: expect.stringMatching(/^Kid Lightbulbs isn't taking tips yet\./) });
  });

  it('asks nothing of Stripe or the database while the fan-facing tips flag is off', async () => {
    mocks.getFeatureFlag.mockResolvedValue(false);
    const outcome = await getTipLink.handler({ slug: 'kid-lightbulbs' }, call);
    expect(outcome.ok).toBe(false);
    expect(mocks.getFeatureFlag).toHaveBeenCalledWith('tipsFans');
    expect(mocks.tipEligibility).not.toHaveBeenCalled();
  });
});

describe('get_public_list', () => {
  it('looks up only a handle that could exist', async () => {
    const outcome = await getPublicList.handler({ handle: 'not a handle!' }, call);
    expect(outcome.ok).toBe(false);
    expect(mocks.publicSavedArtists).not.toHaveBeenCalled();
  });

  it('reads a shared list, accepting an @ and capitals', async () => {
    mocks.publicSavedArtists.mockResolvedValue({
      status: 200,
      body: {
        owner_display_name: 'fan',
        owner_location: null,
        saved_artists: [{ slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', image_url: null, supported: true }],
        collection: [{ id: '1', title: 'Record', artist_name: 'Kid Lightbulbs', art_url: null, acquired_at: null, url: '/a/kid-lightbulbs/record', artist_url: null }],
      },
    });
    const outcome = await getPublicList.handler({ handle: '@Fan' }, call);
    expect(mocks.publicSavedArtists).toHaveBeenCalledWith('fan');
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.data.pageUrl).toBe('https://unstream.stream/u/fan');
    expect(outcome.data.collection[0].url).toBe('https://unstream.stream/a/kid-lightbulbs/record');
  });
});
