// One $2 subscription, end to end (docs/specs/artist-plan-spec.md, "Build now: the $2 plan"): the
// checkout that starts it, Stripe's event that records it, and what every gate then says. Only
// Stripe's API, sign-in and Cloudflare are stubbed; the entitlement code is the real one, because
// the bug this guards against is a gate asking the wrong question (a $2 artist getting the fan
// list, or losing their domain).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

const ARTIST = '11111111-1111-4111-8111-111111111111';
const USER = { userId: 'user-1', email: 'artist@example.com' };

const mocks = vi.hoisted(() => ({
  db: null as FakeDb | null,
  flag: true,
  stripe: vi.fn(),
  analyticsSince: null as string | null,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: 'user-1', email: 'artist@example.com' } }, error: null })) },
  }),
}));
vi.mock('../ratelimit', () => ({
  resolveAccountRequest: async () => ({ key: 'user:user-1', user: USER }),
  checkRateLimit: async () => ({ limited: false }),
  getClientIp: () => '203.0.113.7',
}));
vi.mock('../db', () => ({
  getClient: () => mocks.db?.client,
  resolveOwnedArtist: async (slug: string) =>
    (slug === 'the-band' ? { ok: true, artistId: ARTIST, artistName: 'The Band' } : { ok: false, status: 403, error: 'Not yours' }),
  readAllPages: async (read: (from: number, to: number) => unknown, label: string) => {
    if (label === 'artist analytics') read(0, 999);
    if (label === 'fan list') return { ok: true, rows: mocks.db!.tables.fan_list_members };
    if (label === 'tracked link counts') return { ok: true, rows: mocks.db!.tables.artist_analytics ?? [] };
    return { ok: true, rows: [] };
  },
}));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn((e: unknown) => { throw e; }), captureMessage: vi.fn() } }));
vi.mock('../feature-flags', () => ({ getFeatureFlag: async () => mocks.flag }));
vi.mock('../stripe', async importOriginal => ({ ...(await importOriginal<typeof import('../stripe')>()), stripeRequest: mocks.stripe }));
vi.mock('../purge-cache', () => ({ purgeCacheTags: vi.fn(async () => undefined) }));
vi.mock('../../lib/resend', () => ({ sendTransactionalEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock('../cloudflare-saas', () => ({
  cloudflareConfigured: () => true,
  CloudflareError: class extends Error {},
  createCustomHostname: vi.fn(async () => ({ id: 'cf-1', status: 'active', ssl: { status: 'active' } })),
  deleteCustomHostname: vi.fn(),
  getCustomHostname: vi.fn(),
  hostnameErrors: () => [],
}));

const { artistPlanTier, hasArtistPlan, hasFanList } = await import('../artist-plan-db');
const { handleEvent } = await import('../artist-plan-webhook');
const { hashToken, newToken } = await import('../fan-list');
const { purgeCacheTags } = await import('../purge-cache');

type Res = { statusCode: number; body: string };
type Handler = (event: never) => Promise<Res>;
const call = async (name: string, method: string, input: Record<string, unknown> = {}) => {
  const { handler } = await import(`../${name}.ts`) as { handler: Handler };
  const read = method === 'GET';
  const res = await handler({
    httpMethod: method,
    headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
    queryStringParameters: read ? input : {},
    body: read ? null : JSON.stringify(input),
  } as never);
  let body: Record<string, unknown> | string = res.body;
  try { body = JSON.parse(res.body); } catch { /* CSV */ }
  return { status: res.statusCode, body: body as never as Record<string, never> };
};

const client = () => mocks.db!.client as never;
const planRow = () => mocks.db!.tables.artist_plan_subscriptions[0];

/** Stripe's side: a customer, a checkout, and the subscription that checkout produced. */
function stripeSells(price: string, interval: 'month' | 'year', status = 'active') {
  mocks.stripe.mockImplementation(async (_method: string, path: string) => {
    if (path === '/v1/customers') return { id: 'cus_1' };
    if (path === '/v1/checkout/sessions') return { url: 'https://checkout.stripe.com/c/1' };
    if (path === '/v1/billing_portal/sessions') return { url: 'https://billing.stripe.com/p/1' };
    if (path === '/v1/subscriptions/sub_1') {
      return {
        id: 'sub_1', customer: 'cus_1', status, livemode: false,
        metadata: { unstream_kind: 'artist_plan', unstream_artist_id: ARTIST, unstream_tier: 'basic' },
        items: { data: [{ price: { id: price, recurring: { interval } }, current_period_end: 1_900_000_000 }] },
      };
    }
    throw new Error(`unexpected Stripe call ${path}`);
  });
}

const stripeEvent = (type = 'customer.subscription.updated') =>
  handleEvent(client(), { id: 'evt_1', type, livemode: false, data: { object: { id: 'sub_1' } } } as never);

async function buy(interval: 'month' | 'year') {
  stripeSells(`price_basic_${interval}`, interval);
  const checkout = await call('artist-plan', 'POST', { slug: 'the-band', action: 'checkout', tier: 'basic', interval });
  expect(await stripeEvent('customer.subscription.created')).toBe('recorded active');
  return checkout;
}

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'https://test.supabase.co');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_abc');
  vi.stubEnv('STRIPE_ARTIST_PLAN_BASIC_PRICE_MONTHLY', 'price_basic_month');
  vi.stubEnv('STRIPE_ARTIST_PLAN_BASIC_PRICE_YEARLY', 'price_basic_year');
  mocks.flag = true;
  mocks.analyticsSince = null;
  mocks.stripe.mockReset();
  mocks.db = createFakeDb();
  // rpc().range() isn't in the fake; all that matters here is how far back analytics asks to read.
  const fakeRpc = (mocks.db.client as { rpc: (name: string, args: unknown) => unknown }).rpc;
  (mocks.db.client as { rpc: unknown }).rpc = (name: string, args: { p_since: string }) => {
    if (name !== 'get_artist_analytics') return fakeRpc(name, args);
    mocks.analyticsSince = args.p_since;
    return { range: () => Promise.resolve({ data: [], error: null }) };
  };
  mocks.db.tables.artists = [{ id: ARTIST, slug: 'the-band', name: 'The Band' }];
  mocks.db.tables.artist_profiles = [
    { id: 'profile-1', user_id: 'user-1', verified_at: '2026-01-01', artists: { id: ARTIST, name: 'The Band', slug: 'the-band' } },
  ];
});

afterEach(() => vi.unstubAllEnvs());

describe('buying the $2 plan', () => {
  it.each(['month', 'year'] as const)('a %sly checkout produces an active basic row', async interval => {
    const checkout = await buy(interval);
    expect(checkout).toEqual({ status: 200, body: { url: 'https://checkout.stripe.com/c/1' } });

    const session = mocks.stripe.mock.calls.find(c => c[1] === '/v1/checkout/sessions')![2];
    expect(session.line_items).toEqual([{ price: `price_basic_${interval}`, quantity: 1 }]);
    expect(session.subscription_data.metadata).toMatchObject({ unstream_kind: 'artist_plan', unstream_artist_id: ARTIST, unstream_tier: 'basic' });

    expect(planRow()).toMatchObject({ artist_id: ARTIST, livemode: false, status: 'active', tier: 'basic', billing_interval: interval });
    expect(await artistPlanTier(client(), ARTIST)).toBe('basic');
  });

  it('sells no other plan, and no other interval', async () => {
    for (const bad of [{ tier: 'fans', interval: 'month' }, { interval: 'month' }, { tier: 'basic', interval: 'week' }]) {
      expect((await call('artist-plan', 'POST', { slug: 'the-band', action: 'checkout', ...bad })).status).toBe(400);
    }
    expect(mocks.stripe).not.toHaveBeenCalled();
  });

  it('shows $2 and $20, and no fan list', async () => {
    await buy('month');
    const { body } = await call('artist-plan', 'GET', { slug: 'the-band' });
    expect(body).toMatchObject({ active: true, tier: 'basic', fans: false, prices: { basic: { monthCents: 200, yearCents: 2000 } } });
  });

  it('follows a portal switch to yearly, and a cancellation', async () => {
    await buy('month');
    stripeSells('price_basic_year', 'year');
    await stripeEvent();
    expect(planRow()).toMatchObject({ tier: 'basic', billing_interval: 'year', status: 'active' });
    stripeSells('price_basic_year', 'year', 'canceled');
    await stripeEvent('customer.subscription.deleted');
    expect(await artistPlanTier(client(), ARTIST)).toBe('none');
  });
});

describe('a $2 artist has no fan list', () => {
  beforeEach(() => buy('month'));

  it('refuses sign-ups and confirmations with a 409', async () => {
    expect((await call('fan-list-signup', 'POST', { slug: 'the-band', email: 'fan@example.com' })).status).toBe(409);
    const token = newToken();
    mocks.db!.tables.fan_list_members = [
      { id: 'f1', artist_id: ARTIST, status: 'pending', confirm_token_hash: hashToken(token), artists: { name: 'The Band', slug: 'the-band' } },
    ];
    expect((await call('fan-list-confirm', 'POST', { token })).status).toBe(409);
  });

  it('shows Manage plan in the menu, not Fan list', async () => {
    expect((await call('me-artist-nav', 'GET')).body).toMatchObject({ plan: true, fans: false });
  });

  it('keeps an existing list readable and exportable', async () => {
    mocks.db!.tables.fan_list_members = [
      { id: 'f1', artist_id: ARTIST, status: 'confirmed', email: 'fan@example.com', source: 'artist_page', confirmed_at: '2026-12-01T00:00:00Z' },
    ];
    expect((await call('artist-fans', 'GET', { slug: 'the-band' })).body).toMatchObject({ onPlan: false, confirmed: 1 });
    expect(String((await call('artist-fans', 'GET', { slug: 'the-band', format: 'csv' })).body)).toContain('fan@example.com');
  });
});

describe('what the $2 plan does include', () => {
  const connect = () => call('custom-domain', 'POST', { slug: 'the-band', hostname: 'www.theband.com' });
  const resolve = () => call('custom-domain-resolve', 'GET', { host: 'www.theband.com' });

  it('a custom domain that serves, with branding on or off', async () => {
    await buy('month');
    expect((await connect()).body).toMatchObject({ onPlan: true, domain: { hostname: 'www.theband.com', live: true } });
    mocks.db!.tables.artist_custom_domains[0].artists = { slug: 'the-band' };
    expect((await resolve()).body).toEqual({ slug: 'the-band', branding: true, css: '', surface: null });
    expect((await call('custom-domain', 'PUT', { slug: 'the-band', hideBranding: true })).status).toBe(200);
    expect((await resolve()).body).toMatchObject({ slug: 'the-band', branding: false });
  });

  it('page colors, which reach the domain and nothing else', async () => {
    const look = { accentColor: 'teal', backgroundColor: 'yellow' };
    await buy('month');
    expect((await call('page-style', 'PUT', { slug: 'the-band', ...look })).body).toEqual({ style: look });
    expect((await call('page-style', 'GET', { slug: 'the-band' })).body).toEqual({ artistName: 'The Band', style: look, onPlan: true, domain: null });

    await connect();
    mocks.db!.tables.artist_custom_domains[0].artists = { slug: 'the-band' };
    vi.mocked(purgeCacheTags).mockClear();
    await call('page-style', 'PUT', { slug: 'the-band', ...look });
    expect(purgeCacheTags).toHaveBeenCalledWith(['custom-domain-www.theband.com'], 'PageStyle');
    expect((await call('page-style', 'GET', { slug: 'the-band' })).body.domain).toBe('www.theband.com');
    const { css, surface } = (await resolve()).body;
    expect(css).toContain('--color-bg-primary:#ffdf3a');
    expect(surface).toMatchObject({ theme: 'light', page: '#ffdf3a' });

    // Only what's on the lists, both at once, and only the artist's owner.
    for (const bad of [{ accentColor: 'red;}' }, { backgroundColor: '#fff' }, { backgroundColor: undefined }]) {
      expect((await call('page-style', 'PUT', { slug: 'the-band', ...look, ...bad })).status).toBe(400);
    }
    expect((await call('page-style', 'PUT', { slug: 'someone-else', ...look })).status).toBe(403);
  });

  it('page colors not at all while the plan is closed to them', async () => {
    mocks.flag = false;
    expect((await call('page-style', 'GET', { slug: 'the-band' })).status).toBe(403);
    expect((await call('page-style', 'PUT', { slug: 'the-band', accentColor: null, backgroundColor: null })).status).toBe(403);
  });

  it('tracked links', async () => {
    await buy('month');
    const made = await call('tracked-links', 'POST', { slug: 'the-band', label: 'Instagram bio' });
    expect(made.status).toBe(200);
    expect(mocks.db!.tables.tracked_links[0]).toMatchObject({ artist_id: ARTIST, code: 'instagram-bio' });
  });

  it("tracked links' clicks, split by store", async () => {
    await buy('month');
    await call('tracked-links', 'POST', { slug: 'the-band', label: 'Poster' });
    mocks.db!.tables.artist_analytics = [
      ['link:poster', 9], ['link_click:poster:mirlo', 1], ['link_click:poster:bandcamp', 2],
      // Another day at the same store, one from before stores were recorded, and another link.
      ['link_click:poster:bandcamp', 3], ['link_click:poster', 4], ['link_click:other:subvert', 5],
    ].map(([metric, count], i) => ({ artist_id: ARTIST, date: `2026-12-0${i + 1}`, metric, count }));
    expect((await call('tracked-links', 'GET', { slug: 'the-band' })).body.links[0]).toMatchObject({
      visits: 9, clicks: 10, stores: [{ name: 'Bandcamp', clicks: 5 }, { name: 'Mirlo', clicks: 1 }],
    });
  });

  it('tracked links to their own releases, and nobody else\'s', async () => {
    const [own, hidden, other] = ['a', 'b', 'c'].map(c => `${c.repeat(8)}-aaaa-4aaa-8aaa-${c.repeat(12)}`);
    mocks.db!.tables.releases = [
      { id: own, artist_id: ARTIST, title: 'Night Market', slug: 'night-market', is_hidden: false },
      { id: hidden, artist_id: ARTIST, title: 'Demo', slug: 'demo', is_hidden: true },
      { id: other, artist_id: 'someone-else', title: 'Other', slug: 'other', is_hidden: false },
    ];
    await buy('month');
    expect((await call('tracked-links', 'GET', { slug: 'the-band' })).body.releases).toEqual([{ id: own, title: 'Night Market' }]);

    for (const releaseId of [hidden, other, 'nonsense']) {
      expect((await call('tracked-links', 'POST', { slug: 'the-band', label: 'Bio', releaseId })).status).toBe(400);
    }
    expect((await call('tracked-links', 'POST', { slug: 'the-band', label: 'Poster', releaseId: own })).status).toBe(200);
    const [row] = mocks.db!.tables.tracked_links;
    expect(row).toMatchObject({ code: 'poster', release_id: own });

    // The fake doesn't model embeds, so the join is put on the row.
    row.releases = { slug: 'night-market', title: 'Night Market' };
    const { links } = (await call('tracked-links', 'GET', { slug: 'the-band' })).body as never as { links: Array<{ url: string; releaseTitle: string }> };
    expect(links[0].url).toMatch(/\/a\/the-band\/night-market\?l=poster$/);
    expect(links[0].releaseTitle).toBe('Night Market');
  });

  it('analytics back to the start', async () => {
    await call('analytics-stats', 'GET', { slug: 'the-band', period: 'all' });
    expect(mocks.analyticsSince).not.toBe('1970-01-01');
    await buy('month');
    await call('analytics-stats', 'GET', { slug: 'the-band', period: 'all' });
    expect(mocks.analyticsSince).toBe('1970-01-01');
  });

  it('and none of it without the plan', async () => {
    expect((await connect()).status).toBe(402);
    expect((await call('tracked-links', 'POST', { slug: 'the-band', label: 'Bio' })).status).toBe(402);
    expect((await call('page-style', 'PUT', { slug: 'the-band', accentColor: 'teal', backgroundColor: null })).status).toBe(402);
  });
});

describe('the entitlement', () => {
  const on = (row: Record<string, unknown>) => {
    mocks.db!.tables.artist_plan_subscriptions = [{ artist_id: ARTIST, livemode: false, status: 'active', tier: 'basic', ...row }];
  };

  it('opens the fan list to the fans tier only', async () => {
    on({ tier: 'basic' });
    expect([await hasArtistPlan(client(), ARTIST), await hasFanList(client(), ARTIST)]).toEqual([true, false]);
    on({ tier: 'fans' });
    expect([await hasArtistPlan(client(), ARTIST), await hasFanList(client(), ARTIST)]).toEqual([true, true]);
  });

  it("is 'none' for an ended subscription, the other Stripe mode, no row, or no Stripe", async () => {
    on({ status: 'canceled', tier: 'fans' });
    expect(await artistPlanTier(client(), ARTIST)).toBe('none');
    on({ livemode: true });
    expect(await artistPlanTier(client(), ARTIST)).toBe('none');
    mocks.db!.tables.artist_plan_subscriptions = [];
    expect(await artistPlanTier(client(), ARTIST)).toBe('none');
    on({});
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    expect(await artistPlanTier(client(), ARTIST)).toBe('none');
  });
});

describe("the admin's own artists", () => {
  const asAdmin = () => {
    mocks.flag = false;
    vi.stubEnv('ADMIN_EMAIL', 'Artist@Example.com');
    mocks.db!.tables.artist_plan_subscriptions = [];
    mocks.db!.rpc.artist_owned_by_email = args =>
      args.p_artist_id === ARTIST && args.p_email === 'Artist@Example.com';
  };

  it('have every feature, the fan list included, with nothing paid, the flag off and no Stripe', async () => {
    asAdmin();
    vi.stubEnv('STRIPE_SECRET_KEY', '');
    expect([await hasArtistPlan(client(), ARTIST), await hasFanList(client(), ARTIST)]).toEqual([true, true]);
    expect((await call('tracked-links', 'POST', { slug: 'the-band', label: 'Bio' })).status).toBe(200);
  });

  it('keep them on a $2 subscription, and read as free rather than paid without one', async () => {
    asAdmin();
    expect((await call('artist-plan', 'GET', { slug: 'the-band' })).body)
      .toMatchObject({ free: true, active: false, fans: true, plan: null });
    mocks.db!.tables.artist_plan_subscriptions = [{ artist_id: ARTIST, livemode: false, status: 'active', tier: 'basic', user_id: 'user-1' }];
    expect(await hasFanList(client(), ARTIST)).toBe(true);
  });

  it("give nobody else anything: not another account's artist, and not when ADMIN_EMAIL is unset", async () => {
    asAdmin();
    expect(await hasArtistPlan(client(), '22222222-2222-4222-8222-222222222222')).toBe(false);
    vi.stubEnv('ADMIN_EMAIL', '');
    expect(await hasArtistPlan(client(), ARTIST)).toBe(false);
  });
});
