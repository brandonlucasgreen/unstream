import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

const SECRET = 'test-internal-secret';
const mocks = vi.hoisted(() => ({
  db: null as FakeDb | null,
  onPlan: new Set<string>(),
  deleteCustomHostname: vi.fn(async () => undefined),
  refreshCustomDomain: vi.fn(async (_c: unknown, row: unknown) => row),
  purgeCacheTags: vi.fn(async () => undefined),
}));

vi.mock('../db', () => ({ getClient: () => mocks.db?.client }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../artist-plan-db', () => ({ hasArtistPlan: vi.fn(async (_c: unknown, id: string) => mocks.onPlan.has(id)) }));
vi.mock('../cloudflare-saas', () => ({ cloudflareConfigured: () => true, deleteCustomHostname: mocks.deleteCustomHostname }));
vi.mock('../custom-domain-db', async () => ({
  ...(await vi.importActual<typeof import('../custom-domain-db')>('../custom-domain-db')),
  refreshCustomDomain: mocks.refreshCustomDomain,
}));
vi.mock('../purge-cache', () => ({ purgeCacheTags: mocks.purgeCacheTags }));

const { handler, GRACE_DAYS } = await import('../custom-domain-sweep');

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const sweep = () => handler({ httpMethod: 'POST', headers: { authorization: `Bearer ${SECRET}` }, body: null } as never) as Promise<{ statusCode: number; body: string }>;
const row = (id: string, extra: Record<string, unknown>) => ({
  artist_id: id, hostname: `${id}.band.com`, cloudflare_hostname_id: `cf-${id}`, status: 'active', ssl_status: 'active', plan_ended_at: null, ...extra,
});

beforeEach(() => {
  process.env.INTERNAL_FUNCTION_SECRET = SECRET;
  mocks.db = createFakeDb();
  mocks.onPlan = new Set();
  vi.clearAllMocks();
});

describe('custom-domain-sweep', () => {
  it('starts the grace period the first time it sees the plan gone', async () => {
    mocks.db!.tables.artist_custom_domains = [row('a', {})];
    const res = await sweep();
    expect(JSON.parse(res.body)).toMatchObject({ graceStarted: 1, removed: 0 });
    expect(mocks.db!.tables.artist_custom_domains[0].plan_ended_at).toEqual(expect.any(String));
    expect(mocks.deleteCustomHostname).not.toHaveBeenCalled();
  });

  it('keeps the domain inside the grace period', async () => {
    mocks.db!.tables.artist_custom_domains = [row('a', { plan_ended_at: daysAgo(GRACE_DAYS - 1) })];
    await sweep();
    expect(mocks.db!.tables.artist_custom_domains).toHaveLength(1);
    expect(mocks.deleteCustomHostname).not.toHaveBeenCalled();
  });

  it('removes the hostname from Cloudflare and the row after the grace period', async () => {
    mocks.db!.tables.artist_custom_domains = [row('a', { plan_ended_at: daysAgo(GRACE_DAYS + 1) })];
    const res = await sweep();
    expect(res.statusCode).toBe(200);
    expect(mocks.deleteCustomHostname).toHaveBeenCalledWith('cf-a');
    expect(mocks.db!.tables.artist_custom_domains).toHaveLength(0);
    expect(mocks.purgeCacheTags).toHaveBeenCalledWith(['custom-domain-a.band.com'], 'CustomDomainSweep');
  });

  it('clears the grace period when the artist comes back, and refreshes a domain not live yet', async () => {
    mocks.onPlan = new Set(['a', 'b']);
    mocks.db!.tables.artist_custom_domains = [
      row('a', { plan_ended_at: daysAgo(3) }),
      row('b', { status: 'pending', ssl_status: 'pending_validation' }),
    ];
    const res = await sweep();
    expect(JSON.parse(res.body)).toMatchObject({ graceCleared: 1, refreshed: 1, removed: 0 });
    expect(mocks.db!.tables.artist_custom_domains[0].plan_ended_at).toBeNull();
    expect(mocks.refreshCustomDomain).toHaveBeenCalledTimes(1);
  });

  it('refuses a call without the internal secret', async () => {
    const res = await handler({ httpMethod: 'POST', headers: {}, body: null } as never) as { statusCode: number };
    expect(res.statusCode).toBe(401);
  });
});
