// The artist side: /api/tips/connect and /api/tips/settings. Locked here: only the owner of a
// verified claim gets anywhere; the account is created as Standard with Stripe as controller,
// only once, and only after the addendum is accepted in a supported country; the fee stays in
// 0–5%; tips can't be switched on before Stripe enables charges; three open goals at most.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

let db: FakeDb;
const mocks = vi.hoisted(() => ({
  resolveOwnedArtist: vi.fn(),
  authenticateBearer: vi.fn(),
  checkRateLimit: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  purgeCacheTags: vi.fn(),
}));
vi.mock('../db', () => ({ getClient: () => db.client, resolveOwnedArtist: mocks.resolveOwnedArtist }));
// Redis is stubbed rather than reached: see cache-should-cache.test.ts.
vi.mock('../redis', () => ({ getRedis: () => null, reportRedisFailure: vi.fn() }));
vi.mock('../ratelimit', () => ({ checkRateLimit: mocks.checkRateLimit, getClientIp: () => '203.0.113.9' }));
vi.mock('../middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('../middleware')>()),
  authenticateBearer: mocks.authenticateBearer,
}));
vi.mock('../purge-cache', () => ({ purgeCacheTags: mocks.purgeCacheTags }));
vi.mock('../../lib/sentry', () => ({ withSentry: (handler: unknown) => handler, Sentry: { captureException: mocks.captureException, captureMessage: mocks.captureMessage } }));

import { handler as rawConnect } from '../tips-connect';
import { handler as rawSettings } from '../tips-settings';
const connect = async (body: unknown) => (await rawConnect({ httpMethod: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }))!;
const put = async (body: unknown) => (await rawSettings({ httpMethod: 'PUT', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }))!;
const get = async () => (await rawSettings({ httpMethod: 'GET', headers: { authorization: 'Bearer t' }, body: null, queryStringParameters: { slug: 'kid-lightbulbs' } }))!;

const fetchMock = vi.fn();
const OWNER = { userId: 'owner-1', email: 'o@example.com' };
// A claimed artist who is not the admin.
const ARTIST = { userId: 'artist-9', email: 'another-artist@example.com' };

beforeEach(() => {
  db = createFakeDb();
  db.defaults.artist_goals = { status: 'open' };
  db.defaults.artist_tip_accounts = { tips_approved_at: null, tips_enabled: false, fee_basis_points: 0 };
  db.rpc.get_goal_progress = () => [];
  db.rpc.get_artist_tip_totals = () => [{ payment_count: 2, gross_cents: 1092, amount_cents: 1000, application_fee_cents: 0 }];
  vi.resetAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ limited: false });
  mocks.authenticateBearer.mockResolvedValue(OWNER);
  mocks.resolveOwnedArtist.mockResolvedValue({ ok: true, status: 200, artistId: 'artist-1', artistName: 'Kid Lightbulbs' });
  process.env.STRIPE_SECRET_KEY = 'sk_test_abc';
  // The owner in these tests is the admin, who sees Stripe's own words when it refuses.
  process.env.ADMIN_EMAIL = OWNER.email;
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => Promise.resolve(new Response(JSON.stringify(
    url.endsWith('/v1/accounts') ? { id: 'acct_new', country: 'US', charges_enabled: false }
      : url.endsWith('/v1/account_links') ? { url: 'https://connect.stripe.com/setup/s/abc' }
        : { id: 'acct_new', charges_enabled: true, details_submitted: true, country: 'US' },
  ))));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.STRIPE_SECRET_KEY; delete process.env.ADMIN_EMAIL; });

const account = (overrides: Record<string, unknown> = {}) => ({
  artist_id: 'artist-1', livemode: false, stripe_account_id: 'acct_new', user_id: 'owner-1',
  charges_enabled: true, details_submitted: true, country: 'US', tips_approved_at: null,
  tips_enabled: false, fee_basis_points: 0, ...overrides,
});

describe('tips-connect', () => {
  it('creates a Standard account controlled by Stripe, then returns an onboarding link', async () => {
    const res = await connect({ slug: 'kid-lightbulbs', country: 'us', acceptAddendum: true });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).url).toBe('https://connect.stripe.com/setup/s/abc');

    const [, init] = fetchMock.mock.calls[0];
    const form = new URLSearchParams(init.body);
    expect(form.get('country')).toBe('US');
    expect(form.get('controller[stripe_dashboard][type]')).toBe('full');
    expect(form.get('controller[fees][payer]')).toBe('account');
    expect(form.get('controller[losses][payments]')).toBe('stripe');
    expect(form.get('controller[requirement_collection]')).toBe('stripe');
    expect(init.headers['Idempotency-Key']).toMatch(/^connect:artist-1:test:new:[0-9a-f]{16}$/);
    expect(init.headers['Stripe-Account']).toBeUndefined();

    expect(db.tables.artist_tip_accounts).toEqual([expect.objectContaining({
      artist_id: 'artist-1', livemode: false, stripe_account_id: 'acct_new', user_id: 'owner-1',
      tips_approved_at: null, addendum_version: expect.any(String),
    })]);
  });

  it('keys account creation on its params, so a retry with another country isn’t an idempotency error', async () => {
    await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    db.tables.artist_tip_accounts = [];
    await connect({ slug: 'kid-lightbulbs', country: 'GB', acceptAddendum: true });
    const keys = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v1/accounts')).map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('carries on to the onboarding link when a double click already created the row', async () => {
    db.unique.artist_tip_accounts = [['artist_id', 'livemode']];
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith('/v1/accounts')) {
        // The other click's request finished first: same account (same idempotency key), row written.
        db.tables.artist_tip_accounts = [account({ charges_enabled: false })];
        return Promise.resolve(new Response(JSON.stringify({ id: 'acct_new', country: 'US', charges_enabled: false })));
      }
      return Promise.resolve(new Response(JSON.stringify({ url: 'https://connect.stripe.com/setup/s/abc' })));
    });
    const res = await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).url).toBe('https://connect.stripe.com/setup/s/abc');
    expect(db.tables.artist_tip_accounts).toHaveLength(1);
  });

  it('after a disconnect, asks for the terms again and replaces the account in place, unapproved', async () => {
    const disconnected = account({
      stripe_account_id: 'acct_old', tips_approved_at: '2026-09-01', tips_enabled: true, charges_enabled: false,
      deauthorized_at: '2026-10-01T00:00:00Z', addendum_version: 'old',
    });
    db.tables.artist_tip_accounts = [disconnected];
    expect((await connect({ slug: 'kid-lightbulbs' })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    const res = await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    expect(res.statusCode).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.stripe.com/v1/accounts');
    expect(init.headers['Idempotency-Key']).toMatch(/^connect:artist-1:test:re:acct_old:/);
    expect(db.tables.artist_tip_accounts).toEqual([expect.objectContaining({
      stripe_account_id: 'acct_new', deauthorized_at: null, tips_approved_at: null, tips_enabled: false,
      charges_enabled: false, user_id: 'owner-1',
    })]);
    expect(db.tables.artist_tip_accounts[0].addendum_version).not.toBe('old');
    // The link is for the new account.
    expect(new URLSearchParams(fetchMock.mock.calls[1][1].body).get('account')).toBe('acct_new');
  });

  it('lets a new owner connect their own account once a previous owner’s was disconnected', async () => {
    db.tables.artist_tip_accounts = [account({ user_id: 'previous-owner', stripe_account_id: 'acct_old', deauthorized_at: '2026-10-01' })];
    expect((await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true })).statusCode).toBe(200);
    expect(db.tables.artist_tip_accounts[0]).toMatchObject({ user_id: 'owner-1', stripe_account_id: 'acct_new' });
  });

  it('tells the admin what Stripe refused, and keeps "try again" for outages', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Your platform needs a review' } }), { status: 400 }));
    const refused = await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    expect(refused.statusCode).toBe(502);
    expect(JSON.parse(refused.body)).toEqual({ error: "Stripe couldn't set up the account: Your platform needs a review", code: 'stripe_rejected' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 503 }));
    const outage = await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    expect(JSON.parse(outage.body)).toEqual({ error: "Couldn't reach Stripe. Try again in a moment." });
  });

  it('requires the artist addendum and a supported country for a new account', async () => {
    expect((await connect({ slug: 'kid-lightbulbs', country: 'US' })).statusCode).toBe(400);
    const res = await connect({ slug: 'kid-lightbulbs', country: 'NG', acceptAddendum: true });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('unsupported_country');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the artist back to the Manage Tips tab, not the dashboard', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false })];
    process.env.URL = 'http://localhost:8888';
    try {
      await connect({ slug: 'kid-lightbulbs' });
    } finally {
      delete process.env.URL;
    }
    const form = new URLSearchParams(fetchMock.mock.calls[0][1].body);
    expect(form.get('return_url')).toBe('http://localhost:8888/tips/kid-lightbulbs?stripe=return');
    expect(form.get('refresh_url')).toBe('http://localhost:8888/tips/kid-lightbulbs?stripe=refresh');
  });

  it('reuses an existing account: a fresh link, no second account', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false })];
    await connect({ slug: 'kid-lightbulbs' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.stripe.com/v1/account_links');
  });

  it('never hands a new owner a link into a previous owner’s account', async () => {
    db.tables.artist_tip_accounts = [account({ user_id: 'previous-owner' })];
    expect((await connect({ slug: 'kid-lightbulbs' })).statusCode).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a non-owner and a signed-out caller', async () => {
    mocks.resolveOwnedArtist.mockResolvedValue({ ok: false, status: 403, error: 'You do not own this profile' });
    expect((await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true })).statusCode).toBe(403);
    mocks.authenticateBearer.mockResolvedValue(null);
    expect((await connect({ slug: 'kid-lightbulbs' })).statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('tips-settings', () => {
  it('reports each state an artist can be in', async () => {
    expect(JSON.parse((await get()).body).state).toBe('not_connected');
    db.tables.artist_tip_accounts = [account({ charges_enabled: false })];
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'acct_new', charges_enabled: false })));
    expect(JSON.parse((await get()).body).state).toBe('onboarding');
    db.tables.artist_tip_accounts = [account()];
    expect(JSON.parse((await get()).body).state).toBe('awaiting_approval');
    db.tables.artist_tip_accounts = [account({ tips_approved_at: '2026-09-01' })];
    const body = JSON.parse((await get()).body);
    expect(body.state).toBe('connected');
    expect(body.totals.allTime).toEqual({ count: 2, grossCents: 1092, netCents: 1092 - 32 - 60, applicationFeeCents: 0 });
  });

  it('picks up onboarding finished on Stripe without waiting for the webhook', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false, details_submitted: false })];
    const body = JSON.parse((await get()).body);
    expect(body.state).toBe('awaiting_approval');
    expect(db.tables.artist_tip_accounts[0].charges_enabled).toBe(true);
  });

  it('tells "Stripe needs more from you" apart from "Stripe is reviewing" and "Stripe declined"', async () => {
    const stripeSays = (requirements: Record<string, unknown>) => {
      db.tables.artist_tip_accounts = [account({ charges_enabled: false, details_submitted: true })];
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'acct_new', charges_enabled: false, details_submitted: true, country: 'US', requirements,
      })));
    };
    // The real sandbox account on 2026-10-02: onboarding done, but the full SSN still owed.
    stripeSays({ currently_due: ['individual.id_number'], past_due: ['individual.id_number'], disabled_reason: 'requirements.past_due' });
    expect(JSON.parse((await get()).body).state).toBe('onboarding');

    stripeSays({ currently_due: [], past_due: [], disabled_reason: 'requirements.pending_verification' });
    expect(JSON.parse((await get()).body).state).toBe('stripe_review');

    stripeSays({ currently_due: [], past_due: [], disabled_reason: 'rejected.other' });
    expect(JSON.parse((await get()).body).state).toBe('stripe_declined');
  });

  it('falls back to "needs details" when Stripe can’t be read, and reports it', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false, details_submitted: true })];
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'boom' } }), { status: 500 }));
    expect(JSON.parse((await get()).body).state).toBe('onboarding');
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('reports a disconnected account as not connected, so the connect form shows', async () => {
    db.tables.artist_tip_accounts = [account({ tips_approved_at: null, charges_enabled: false, deauthorized_at: '2026-10-01' })];
    const body = JSON.parse((await get()).body);
    expect(body.state).toBe('not_connected');
    expect(body.foreignAccount).toBe(false);
    expect(body.totals).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', tipsEnabled: true })).statusCode).toBe(409);
  });

  it('reports a failed write of Stripe’s state, and still shows it', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false, details_submitted: false })];
    const client = db.client as { from: (t: string) => Record<string, unknown> };
    const realFrom = client.from;
    client.from = (table: string) => {
      const builder = realFrom(table);
      if (table !== 'artist_tip_accounts') return builder;
      return { ...builder, update: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: { message: 'disk full' } }) }) }) };
    };
    const body = JSON.parse((await get()).body);
    expect(mocks.captureException).toHaveBeenCalled();
    expect(body.state).toBe('onboarding');
  });

  it('hides a previous owner’s account and its totals', async () => {
    db.tables.artist_tip_accounts = [account({ user_id: 'previous-owner', tips_approved_at: '2026-09-01' })];
    const body = JSON.parse((await get()).body);
    expect(body.state).toBe('not_connected');
    expect(body.foreignAccount).toBe(true);
    expect(body.totals).toBeNull();
  });

  it('keeps the Unstream fee within 0–5%', async () => {
    db.tables.artist_tip_accounts = [account()];
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 501 })).statusCode).toBe(400);
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 300 })).statusCode).toBe(200);
    expect(db.tables.artist_tip_accounts[0].fee_basis_points).toBe(300);
  });

  it('holds the fee at 0% where Stripe doesn’t allow one, and says so', async () => {
    db.tables.artist_tip_accounts = [account({ country: 'MY', fee_basis_points: 300 })];
    const body = JSON.parse((await get()).body);
    expect(body.feeAllowed).toBe(false);
    expect(body.feeBasisPoints).toBe(0);
    const res = await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 100 });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('fee_not_allowed');
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 0 })).statusCode).toBe(200);

    db.tables.artist_tip_accounts = [account({ country: 'US' })];
    expect(JSON.parse((await get()).body).feeAllowed).toBe(true);
  });

  it('purges the cached artist page after a change, not after a refused one', async () => {
    db.tables.artist_tip_accounts = [account()];
    await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 900 });
    expect(mocks.purgeCacheTags).not.toHaveBeenCalled();
    await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 100 });
    await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: 'Vinyl', targetCents: 1000 });
    expect(mocks.purgeCacheTags).toHaveBeenCalledTimes(2);
    expect(mocks.purgeCacheTags).toHaveBeenCalledWith(['artist-kid-lightbulbs'], 'TipsSettings');
  });

  it('keeps goals to the Stripe mode they were made in', async () => {
    await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: 'Vinyl', targetCents: 1000 });
    expect(db.tables.artist_goals[0].livemode).toBe(false);
    db.tables.artist_goals.push({ id: '44444444-4444-4444-8444-444444444444', artist_id: 'artist-1', title: 'Live goal', target_cents: 1000, status: 'open', livemode: true });
    expect(JSON.parse((await get()).body).goals.map((g: { title: string }) => g.title)).toEqual(['Vinyl']);
  });

  it('won’t switch tips on before Stripe enables charges', async () => {
    db.tables.artist_tip_accounts = [account({ charges_enabled: false })];
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', tipsEnabled: true })).statusCode).toBe(409);
    expect(db.tables.artist_tip_accounts[0].tips_enabled).toBe(false);
  });

  it('allows three open goals, and closes only this artist’s', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: `Goal ${i}`, targetCents: 240000 })).statusCode).toBe(200);
    }
    expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: 'One more', targetCents: 1000 })).statusCode).toBe(409);

    db.tables.artist_goals.push({ id: '22222222-2222-4222-8222-222222222222', artist_id: 'other-artist', status: 'open', livemode: false });
    await put({ slug: 'kid-lightbulbs', action: 'closeGoal', goalId: '22222222-2222-4222-8222-222222222222' });
    expect(db.tables.artist_goals.find(g => g.artist_id === 'other-artist')?.status).toBe('open');
  });

  it('validates goal titles and targets', async () => {
    expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: '', targetCents: 1000 })).statusCode).toBe(400);
    expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: 'x'.repeat(81), targetCents: 1000 })).statusCode).toBe(400);
    expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: 'Vinyl', targetCents: 50 })).statusCode).toBe(400);
    expect((await put({ slug: 'kid-lightbulbs', action: 'createGoal', title: '<b>Vinyl</b>', targetCents: 1000 })).statusCode).toBe(400);
  });

  it('returns the artist name for the settings header', async () => {
    expect(JSON.parse((await get()).body).artistName).toBe('Kid Lightbulbs');
  });

  it('answers the tab check without reading the profile, database or Stripe', async () => {
    const summary = async () => (await rawSettings({
      httpMethod: 'GET', headers: { authorization: 'Bearer t' }, body: null, queryStringParameters: { summary: '1' },
    }))!;
    expect(JSON.parse((await summary()).body)).toEqual({ available: true });
    delete process.env.STRIPE_SECRET_KEY;
    expect(JSON.parse((await summary()).body)).toEqual({ available: false });
    expect(mocks.resolveOwnedArtist).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    // Still signed-in only.
    mocks.authenticateBearer.mockResolvedValue(null);
    expect((await summary()).statusCode).toBe(401);
  });

  it('checks ownership on every call', async () => {
    mocks.resolveOwnedArtist.mockResolvedValue({ ok: false, status: 403, error: 'You do not own this profile' });
    expect((await get()).statusCode).toBe(403);
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', feeBasisPoints: 0 })).statusCode).toBe(403);
  });
});

describe('tips are open to every artist with a verified claim', () => {
  beforeEach(() => mocks.authenticateBearer.mockResolvedValue(ARTIST));

  it('shows Manage Tips to one who isn’t the admin, and lets them connect Stripe', async () => {
    const summary = await rawSettings({
      httpMethod: 'GET', headers: { authorization: 'Bearer t' }, body: null, queryStringParameters: { summary: '1' },
    });
    expect(JSON.parse(summary!.body)).toEqual({ available: true });
    expect(JSON.parse((await get()).body).state).toBe('not_connected');

    const res = await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).url).toBe('https://connect.stripe.com/setup/s/abc');
  });

  it('lets them switch tips on', async () => {
    db.tables.artist_tip_accounts = [account({ user_id: ARTIST.userId })];
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', tipsEnabled: true })).statusCode).toBe(200);
    expect(db.tables.artist_tip_accounts[0].tips_enabled).toBe(true);
  });

  it('is unavailable, and changes nothing, without a Stripe key', async () => {
    delete process.env.STRIPE_SECRET_KEY;
    db.tables.artist_tip_accounts = [account({ user_id: ARTIST.userId })];
    expect(JSON.parse((await get()).body)).toEqual({ available: false, artistName: 'Kid Lightbulbs' });
    expect((await put({ slug: 'kid-lightbulbs', action: 'update', tipsEnabled: true })).statusCode).toBe(503);
    expect((await connect({ slug: 'kid-lightbulbs', country: 'US', acceptAddendum: true })).statusCode).toBe(503);
    expect(db.tables.artist_tip_accounts[0].tips_enabled).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
