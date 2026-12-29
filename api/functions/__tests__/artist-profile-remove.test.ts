import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// DELETE /api/artist-profile removes an artist's claim. It is the only destructive action an
// artist can take on their own profile, so these pin down that it can't be reached without
// ownership, that it doesn't delete another user's row, that a page whose claim is gone doesn't
// stay flagged as claimed (which would freeze it — see db.ts getArtistBySlug), and that nothing
// goes on billing or serving. The rest of what a release clears, and the failures partway through
// it, are in account-deletion.test.ts: both use release-artist.ts.

import { createFakeDb, type FakeDb } from './fake-supabase';

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  mockFetch: vi.fn(),
  mockResolveOwnedArtist: vi.fn(),
  mockCreateClient: vi.fn(),
  mockCheckRateLimit: vi.fn(() => Promise.resolve({ limited: false })),
  mockGetClientIp: vi.fn(() => '127.0.0.1'),
  mockCacheDeleteByArtist: vi.fn(() => Promise.resolve()),
  mockCacheDelete: vi.fn(() => Promise.resolve(true)),
  mockCaptureException: vi.fn(),
}));

vi.mock('../db', () => ({
  getClient: () => mocks.client,
  resolveOwnedArtist: mocks.mockResolveOwnedArtist,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: mocks.mockCreateClient,
}));
vi.mock('../ratelimit', () => ({
  checkRateLimit: mocks.mockCheckRateLimit,
  getClientIp: mocks.mockGetClientIp,
}));
vi.mock('../cache', () => ({
  cacheDeleteByArtist: mocks.mockCacheDeleteByArtist,
  cacheDelete: mocks.mockCacheDelete,
}));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: mocks.mockCaptureException },
}));

import { handler } from '../artist-profile';

let db: FakeDb;

describe('artist-profile DELETE (remove claim)', () => {
  const deleteEvent = {
    httpMethod: 'DELETE',
    headers: { authorization: 'Bearer valid-token' },
    queryStringParameters: { slug: 'example-artist' },
    body: null,
  };

  beforeEach(() => {
    vi.resetAllMocks();
    db = createFakeDb();
    db.tables = {
      artists: [{ id: 'artist-1', name: 'Example Artist', slug: 'example-artist', match_confidence: 'claimed', source: 'claimed' }],
      artist_profiles: [
        { artist_id: 'artist-1', user_id: 'user-1' },
        { artist_id: 'artist-2', user_id: 'user-1' },
      ],
      artist_plan_subscriptions: [{ artist_id: 'artist-1', user_id: 'user-1', livemode: false, stripe_customer_id: 'cus_1', status: 'active' }],
      artist_custom_domains: [{ artist_id: 'artist-1', user_id: 'user-1', hostname: 'music.example.com', cloudflare_hostname_id: 'cf_1' }],
      fan_list_members: [{ artist_id: 'artist-1', email: 'a@example.com' }, { artist_id: 'artist-2', email: 'b@example.com' }],
    };
    mocks.client = db.client;
    mocks.mockFetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      String(url).includes('/v1/subscriptions?') ? { data: [{ id: 'sub_1', status: 'active' }] } : { data: [], success: true },
    )));
    vi.stubGlobal('fetch', mocks.mockFetch);
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf');
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone');
    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    delete process.env.NETLIFY_SITE_ID;
    delete process.env.SITE_ID;
    delete process.env.NETLIFY_API_TOKEN;
    mocks.mockCheckRateLimit.mockResolvedValue({ limited: false });
    mocks.mockCacheDeleteByArtist.mockResolvedValue(undefined);
    mocks.mockCreateClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'user-1', email: 'artist@example.com' } },
          error: null,
        }),
      },
    });
    mocks.mockResolveOwnedArtist.mockResolvedValue({
      ok: true,
      status: 200,
      artistId: 'artist-1',
      artistName: 'Example Artist',
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 without a token', async () => {
    const res = await handler({ ...deleteEvent, headers: {} });
    expect(res!.statusCode).toBe(401);
  });

  it('refuses a session that has not completed the account\'s second factor', async () => {
    // 'valid-token' carries no aal claim, which reads as aal1.
    mocks.mockCreateClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'user-1', email: 'artist@example.com', factors: [{ status: 'verified' }] } },
          error: null,
        }),
      },
    });
    const res = await handler(deleteEvent);
    expect(res!.statusCode).toBe(401);
    expect(mocks.mockResolveOwnedArtist).not.toHaveBeenCalled();
  });

  it('returns 400 when slug is missing', async () => {
    const res = await handler({ ...deleteEvent, queryStringParameters: {} });
    expect(res!.statusCode).toBe(400);
  });

  it("returns 403 for someone else's profile", async () => {
    mocks.mockResolveOwnedArtist.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'You do not own this profile',
    });

    const res = await handler(deleteEvent);
    expect(res!.statusCode).toBe(403);
    expect(db.tables.artist_profiles).toHaveLength(2);
    expect(mocks.mockFetch).not.toHaveBeenCalled();
  });

  it('deletes the claim, cancels its plan, disconnects its domain and reverts the artist', async () => {
    const res = await handler(deleteEvent);
    expect(res!.statusCode).toBe(200);
    expect(JSON.parse(res!.body).success).toBe(true);

    // This artist's rows only: their other artist keeps everything.
    expect(db.tables.artist_profiles).toEqual([{ artist_id: 'artist-2', user_id: 'user-1' }]);
    expect(db.tables.fan_list_members).toEqual([{ artist_id: 'artist-2', email: 'b@example.com' }]);
    expect(db.tables.artist_plan_subscriptions).toEqual([]);
    expect(db.tables.artist_custom_domains).toEqual([]);
    expect(db.tables.artists[0]).toMatchObject({ match_confidence: 'unverified', source: 'auto' });

    const calls = mocks.mockFetch.mock.calls.map(([url, init]) => `${init?.method} ${new URL(url).pathname}`);
    expect(calls).toContain('DELETE /v1/subscriptions/sub_1');
    expect(calls).toContain('DELETE /client/v4/zones/zone/custom_hostnames/cf_1');

    expect(mocks.mockCacheDeleteByArtist).toHaveBeenCalledWith('Example Artist');
    // They leave /artists at once, not when the directory's hour-long cache runs out.
    expect(mocks.mockCacheDelete).toHaveBeenCalledWith('artist-directory:claimed');
  });

  it("never touches a plan the same person has on another of their artists", async () => {
    db.tables.artist_plan_subscriptions.push({ artist_id: 'artist-2', user_id: 'user-1', livemode: false, stripe_customer_id: 'cus_2', status: 'active' });
    expect((await handler(deleteEvent))!.statusCode).toBe(200);
    expect(db.tables.artist_plan_subscriptions).toEqual([expect.objectContaining({ artist_id: 'artist-2' })]);
    expect(mocks.mockFetch.mock.calls.some(([url]) => String(url).includes('cus_2'))).toBe(false);
  });

  it('keeps the claim when the plan could not be cancelled, and says so', async () => {
    mocks.mockFetch.mockResolvedValue(new Response('{}', { status: 503 }));
    const res = await handler(deleteEvent);
    expect(res!.statusCode).toBe(500);
    expect(JSON.parse(res!.body).error).toContain('plan');
    expect(db.tables.artist_profiles).toHaveLength(2);
    expect(db.tables.artists[0].match_confidence).toBe('claimed');
    expect(mocks.mockCaptureException).toHaveBeenCalled();
  });
});
