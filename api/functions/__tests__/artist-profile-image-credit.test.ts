import { describe, it, expect, vi, beforeEach } from 'vitest';

// PUT /api/artist-profile { imageCredit } — who took the artist's photo (2026-12-01). Pins down
// that it saves tidied for the owner, that the imageCredits flag keeps it from everyone but the
// admin until it's on, and that a bad value is refused before anything is written.

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockCreateClient: vi.fn(),
  mockCheckRateLimit: vi.fn(() => Promise.resolve({ limited: false })),
  mockCacheDeleteByArtist: vi.fn(() => Promise.resolve()),
  canUseImageCredits: vi.fn(),
}));

vi.mock('../db', () => ({
  getClient: () => ({ from: mocks.mockFrom }),
  resolveOwnedArtist: vi.fn(),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.mockCreateClient }));
vi.mock('../ratelimit', () => ({
  checkRateLimit: mocks.mockCheckRateLimit,
  getClientIp: vi.fn(() => '127.0.0.1'),
}));
vi.mock('../cache', () => ({ cacheDeleteByArtist: mocks.mockCacheDeleteByArtist, cacheDelete: async () => true }));
vi.mock('../image-credits-access', () => ({ canUseImageCredits: mocks.canUseImageCredits }));
vi.mock('../../lib/sentry', () => ({ withSentry: (handler: unknown) => handler, Sentry: { captureException: vi.fn() } }));

import { handler } from '../artist-profile';
import { answered } from './answered';

function single(data: unknown) {
  const chain = { select: () => chain, eq: () => chain, single: () => Promise.resolve({ data, error: null }) };
  return chain;
}

function mockTables(ownerId: string) {
  const profileUpdate = vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) }));
  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'artists') return single({ id: 'artist-1', name: 'Example Artist', slug: 'example-artist' });
    return { ...single({ id: 'profile-1', user_id: ownerId, verified_at: '2026-01-01' }), update: profileUpdate };
  });
  return { profileUpdate };
}

function put(body: unknown) {
  return answered(handler({
    httpMethod: 'PUT',
    headers: { authorization: 'Bearer valid-token' },
    queryStringParameters: null,
    body: JSON.stringify(body),
  } as Parameters<typeof handler>[0]));
}

describe('artist-profile PUT imageCredit', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    delete process.env.NETLIFY_SITE_ID;
    delete process.env.SITE_ID;
    delete process.env.NETLIFY_API_TOKEN;
    mocks.mockCheckRateLimit.mockResolvedValue({ limited: false });
    mocks.mockCacheDeleteByArtist.mockResolvedValue(undefined);
    mocks.canUseImageCredits.mockResolvedValue(true);
    mocks.mockCreateClient.mockReturnValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1', email: 'a@example.com' } }, error: null }),
      },
    });
  });

  it('saves it for the owner, tidied to one line', async () => {
    const { profileUpdate } = mockTables('user-1');
    const response = await put({ slug: 'example-artist', imageCredit: ' Photo by\nJane Doe ' });
    expect(response.statusCode).toBe(200);
    expect(profileUpdate).toHaveBeenCalledWith(expect.objectContaining({ image_credit: 'Photo by Jane Doe' }));
    expect(mocks.canUseImageCredits).toHaveBeenCalledWith('a@example.com');
  });

  it('refuses it while the imageCredits flag keeps this account out, before writing anything', async () => {
    mocks.canUseImageCredits.mockResolvedValue(false);
    const { profileUpdate } = mockTables('user-1');
    const response = await put({ slug: 'example-artist', bio: 'New bio', imageCredit: 'Photo by Jane Doe' });
    expect(response.statusCode).toBe(403);
    expect(profileUpdate).not.toHaveBeenCalled();
  });

  it('reads no flag for a save without one', async () => {
    mockTables('user-1');
    await put({ slug: 'example-artist', showBio: true });
    expect(mocks.canUseImageCredits).not.toHaveBeenCalled();
  });

  it('refuses one too long before writing anything', async () => {
    const { profileUpdate } = mockTables('user-1');
    const response = await put({ slug: 'example-artist', bio: 'New bio', imageCredit: 'x'.repeat(121) });
    expect(response.statusCode).toBe(400);
    expect(profileUpdate).not.toHaveBeenCalled();
  });
});
