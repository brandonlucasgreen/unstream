// GET /api/me/artist-nav — the header's artist menu. Locked here: a fan gets no artists and costs
// no flag read; Tips show once there's a Stripe key, and the plan comes from the same gate its own
// endpoints use, so a non-admin sees it once its flag is on (the rule after the 2026-11-05
// Promote incident).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

let db: FakeDb;
const mocks = vi.hoisted(() => ({
  resolveAccountRequest: vi.fn(),
  artistPlanOpenTo: vi.fn(),
}));

vi.mock('../db', () => ({ getClient: () => db.client }));
vi.mock('../ratelimit', () => ({
  resolveAccountRequest: mocks.resolveAccountRequest,
  checkRateLimit: async () => ({ limited: false }),
  getClientIp: () => '203.0.113.7',
}));
vi.mock('../artist-plan-db', () => ({
  artistPlanOpenTo: mocks.artistPlanOpenTo,
  isAdminAccount: (email: string) => email === 'admin@example.com',
}));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));

import { handler } from '../me-artist-nav';

const get = async () => {
  const res = await handler({ httpMethod: 'GET', headers: { authorization: 'Bearer t' } });
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

beforeEach(() => {
  db = createFakeDb();
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  vi.clearAllMocks();
  mocks.resolveAccountRequest.mockResolvedValue({ key: 'user:fan', user: { userId: 'u1', email: 'artist@example.com' } });
});

afterEach(() => vi.unstubAllEnvs());

describe('me-artist-nav', () => {
  it('needs a signed-in account', async () => {
    mocks.resolveAccountRequest.mockResolvedValue({ key: 'ip:x', user: null });
    expect((await get()).status).toBe(401);
  });

  it('answers a fan with no artists, without reading any flag', async () => {
    db.tables.artist_profiles = [];
    expect((await get()).body).toEqual({ artists: [], tips: false, plan: false, fans: false });
    expect(mocks.artistPlanOpenTo).not.toHaveBeenCalled();
  });

  it("lists only this account's verified artists", async () => {
    db.tables.artist_profiles = [
      { user_id: 'u1', verified_at: '2026-01-01', artists: { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' } },
      { user_id: 'u1', verified_at: null, artists: { name: 'Pending', slug: 'pending' } },
      { user_id: 'u2', verified_at: '2026-01-01', artists: { name: 'Someone Else', slug: 'someone-else' } },
    ];
    expect((await get()).body.artists).toEqual([{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }]);
  });

  it("shows a non-admin artist Tips once Stripe is set up, and the plan once its gate says yes", async () => {
    db.tables.artist_profiles = [
      { user_id: 'u1', verified_at: '2026-01-01', artists: { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' } },
    ];
    mocks.artistPlanOpenTo.mockResolvedValue(false);
    expect((await get()).body).toMatchObject({ tips: false, plan: false });

    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_abc');
    mocks.artistPlanOpenTo.mockResolvedValue(true);
    expect((await get()).body).toMatchObject({ tips: true, plan: true, fans: false });
    expect(mocks.artistPlanOpenTo).toHaveBeenCalledWith('artist@example.com');
  });

  it('shows the admin the fan list, which is free on their own artists', async () => {
    db.tables.artist_profiles = [
      { user_id: 'u1', verified_at: '2026-01-01', artists: { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' } },
    ];
    mocks.artistPlanOpenTo.mockResolvedValue(true);
    mocks.resolveAccountRequest.mockResolvedValue({ key: 'user:admin', user: { userId: 'u1', email: 'admin@example.com' } });
    expect((await get()).body).toMatchObject({ plan: true, fans: true });
  });
});
