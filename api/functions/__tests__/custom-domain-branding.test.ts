import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

// PUT /api/custom-domain { slug, hideBranding }: the artist's switch for Unstream's header,
// footer and name on their domain.

const mocks = vi.hoisted(() => ({
  db: null as FakeDb | null,
  onPlan: true,
  purge: vi.fn(async () => undefined),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1', email: 'artist@example.com' } }, error: null })) },
  }),
}));
vi.mock('../ratelimit', () => ({
  resolveAccountRequest: async () => ({ key: 'user:user-1', user: { userId: 'user-1', email: 'artist@example.com' } }),
  checkRateLimit: async () => ({ limited: false }),
  getClientIp: () => '203.0.113.7',
}));
vi.mock('../db', () => ({
  getClient: () => mocks.db?.client,
  resolveOwnedArtist: async (slug: string) => (slug === 'band' ? { ok: true, artistId: 'artist-1' } : { ok: false, status: 403, error: 'Not yours' }),
}));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../artist-plan-db', () => ({ artistPlanOpenTo: async () => true, hasArtistPlan: async () => mocks.onPlan }));
vi.mock('../purge-cache', () => ({ purgeCacheTags: mocks.purge }));
vi.mock('../cloudflare-saas', () => ({
  cloudflareConfigured: () => true,
  CloudflareError: class extends Error {},
  createCustomHostname: vi.fn(),
  deleteCustomHostname: vi.fn(),
  getCustomHostname: vi.fn(),
  hostnameErrors: () => [],
}));

const { handler } = await import('../custom-domain');

type Res = { statusCode: number; body: string };
const put = (body: unknown) => handler({
  httpMethod: 'PUT',
  headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
  queryStringParameters: {},
  body: JSON.stringify(body),
} as never) as Promise<Res>;

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  mocks.db = createFakeDb();
  mocks.onPlan = true;
  mocks.purge.mockClear();
  mocks.db.tables.artist_custom_domains = [{
    artist_id: 'artist-1', hostname: 'music.band.com', user_id: 'user-1', cloudflare_hostname_id: 'cf-1',
    status: 'active', ssl_status: 'active', verification_errors: null, plan_ended_at: null, hide_branding: false,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }];
});

describe('custom-domain branding switch', () => {
  it('turns branding off and purges the cached resolve answer', async () => {
    const res = await put({ slug: 'band', hideBranding: true });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).domain.hideBranding).toBe(true);
    expect(mocks.db!.tables.artist_custom_domains[0].hide_branding).toBe(true);
    expect(mocks.purge).toHaveBeenCalledWith(['custom-domain-music.band.com'], 'CustomDomain');
  });

  it('wants a true or false', async () => {
    expect((await put({ slug: 'band', hideBranding: 'yes' })).statusCode).toBe(400);
  });

  it('needs a domain and the plan', async () => {
    mocks.onPlan = false;
    expect((await put({ slug: 'band', hideBranding: true })).statusCode).toBe(402);
    mocks.db!.tables.artist_custom_domains = [];
    expect((await put({ slug: 'band', hideBranding: true })).statusCode).toBe(404);
    expect(mocks.purge).not.toHaveBeenCalled();
  });

  it("refuses someone else's page", async () => {
    expect((await put({ slug: 'other', hideBranding: true })).statusCode).toBe(403);
  });
});
