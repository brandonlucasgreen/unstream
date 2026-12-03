// /api/tips/checkout — the one place a fan's payment form is created. Locked here: the server
// decides every figure; the charge is a direct charge on the artist's own account; an artist who
// isn't claimed, connected, approved, switched on *and* connected by the current owner can't be
// paid; and the strict limiter fronts it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

let db: FakeDb;
const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  resolveAccountRequest: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  // The flag store, read the way the real one reads it: a Map standing in for the
  // `feature-flags` hash (UNS-215).
  flagStore: new Map<string, unknown>(),
  hgetall: vi.fn(),
}));

vi.mock('../db', () => ({ getClient: () => db.client }));
// Redis is stubbed rather than reached, and the stub drives the real feature-flags module so the
// gate these tests exercise is the shipping one.
vi.mock('../redis', () => ({
  getRedis: () => ({ hgetall: (key: string) => mocks.hgetall(key) }),
  reportRedisFailure: vi.fn(),
}));
vi.mock('../ratelimit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  // What the endpoint wrapper asks to learn who, if anyone, is signed in.
  resolveAccountRequest: mocks.resolveAccountRequest,
  getClientIp: () => '203.0.113.9',
}));
vi.mock('../../lib/sentry', () => ({ withSentry: (handler: unknown) => handler, Sentry: { captureException: mocks.captureException, captureMessage: mocks.captureMessage } }));

import { handler as rawHandler } from '../tips-checkout';
const handler = async (e: Parameters<typeof rawHandler>[0]) => (await rawHandler(e))!;

const fetchMock = vi.fn();
const post = (body: unknown, headers: Record<string, string> = {}) =>
  handler({ httpMethod: 'POST', headers, body: JSON.stringify(body) });

function seedTippableArtist(overrides: Record<string, unknown> = {}) {
  db.tables.artists = [{ id: 'artist-1', slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', image_url: null, match_confidence: 'claimed' }];
  db.tables.artist_profiles = [{ artist_id: 'artist-1', user_id: 'owner-1', verified_at: '2026-01-01', custom_image_url: null }];
  db.tables.artist_tip_accounts = [{
    artist_id: 'artist-1', livemode: false, stripe_account_id: 'acct_artist', user_id: 'owner-1',
    charges_enabled: true, tips_approved_at: '2026-09-01', tips_enabled: true, fee_basis_points: 0,
    ...overrides,
  }];
  db.tables.artist_goals = [{ id: '11111111-1111-4111-8111-111111111111', artist_id: 'artist-1', title: 'Vinyl', target_cents: 240000, status: 'open', livemode: false, created_at: '2026-09-01' }];
}

beforeEach(() => {
  db = createFakeDb();
  db.rpc.get_goal_progress = () => [];
  vi.resetAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ limited: false });
  mocks.resolveAccountRequest.mockResolvedValue({ key: 'ip:203.0.113.9', user: null });
  // Tips are live for everything below except the gate tests: the fan-facing flag (tipsFans, the
  // one this surface reads) is on unless a test says otherwise, so these stay tests about tips
  // rather than about the rollout.
  mocks.flagStore.clear();
  mocks.flagStore.set('tipsFans', 'on');
  mocks.hgetall.mockImplementation(async (key: string) =>
    key === 'feature-flags' ? Object.fromEntries(mocks.flagStore) : null);
  process.env.STRIPE_SECRET_KEY = 'sk_test_abc';
  process.env.URL = 'https://unstream.stream';
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.STRIPE_SECRET_KEY; });

function sentForm(): URLSearchParams {
  return new URLSearchParams(fetchMock.mock.calls[0][1].body);
}

describe('POST — creating the payment', () => {
  it('creates a direct charge on the artist’s account for the grossed-up amount', async () => {
    seedTippableArtist();
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500, coverFees: true });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).url).toBe('https://checkout.stripe.com/c/pay/cs_1');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(init.headers['Stripe-Account']).toBe('acct_artist');
    const form = sentForm();
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('546');
    expect(form.get('line_items[0][price_data][currency]')).toBe('usd');
    // A 0% fee sends no application fee at all.
    expect(form.get('payment_intent_data[application_fee_amount]')).toBeNull();
    expect(form.get('payment_intent_data[metadata][unstream_artist_id]')).toBe('artist-1');
    expect(form.get('line_items[0][price_data][product_data][name]')).toBe("Support for Kid Lightbulbs's music");
  });

  it('takes the artist’s chosen fee as the application fee, from the database not the request', async () => {
    seedTippableArtist({ fee_basis_points: 500 });
    await post({ artistSlug: 'kid-lightbulbs', amountCents: 1000, coverFees: false, feeBasisPoints: 0, grossCents: 1 });
    const form = sentForm();
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('1000');
    expect(form.get('payment_intent_data[application_fee_amount]')).toBe('50');
    // …and carries that fee in the metadata the webhook records it from.
    expect(form.get('metadata[unstream_application_fee_cents]')).toBe('50');
    expect(form.get('payment_intent_data[metadata][unstream_application_fee_cents]')).toBe('50');
  });

  it('refuses amounts outside $3–$500 before touching Stripe', async () => {
    seedTippableArtist();
    for (const amountCents of [100, 299, 50001, 5.5, '500']) {
      expect((await post({ artistSlug: 'kid-lightbulbs', amountCents })).statusCode).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['not approved by an admin', { tips_approved_at: null }],
    ['switched off by the artist', { tips_enabled: false }],
    ['not enabled for charges by Stripe', { charges_enabled: false }],
    ['connected by a previous owner of the profile', { user_id: 'someone-else' }],
    ['connected in the other Stripe mode', { livemode: true }],
    ['disconnected by the artist in Stripe', { deauthorized_at: '2026-10-01' }],
  ])('refuses an artist whose account is %s', async (_label, overrides) => {
    seedTippableArtist(overrides);
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });
    expect(res.statusCode).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an artist who is no longer claimed', async () => {
    seedTippableArtist();
    db.tables.artists[0].match_confidence = 'verified';
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 })).statusCode).toBe(409);
  });

  it('refuses when Stripe is not configured', async () => {
    seedTippableArtist();
    delete process.env.STRIPE_SECRET_KEY;
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 })).statusCode).toBe(503);
  });

  it('tags an open goal, and refuses a closed or foreign one', async () => {
    seedTippableArtist();
    const goalId = '11111111-1111-4111-8111-111111111111';
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500, goalId })).statusCode).toBe(200);
    expect(sentForm().get('metadata[unstream_goal_id]')).toBe(goalId);

    db.tables.artist_goals[0].status = 'closed';
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500, goalId })).statusCode).toBe(400);
    // A goal made in the other Stripe mode (testing locally against production data) isn't open here.
    Object.assign(db.tables.artist_goals[0], { status: 'open', livemode: true });
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500, goalId })).statusCode).toBe(400);
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500, goalId: 'not-a-uuid' })).statusCode).toBe(400);
  });

  // The webhook records only a checkout written here, with these figures: the session's metadata
  // is the artist's to write too, on their own Stripe account.
  it('keeps its own record of the checkout, with the figures it computed', async () => {
    seedTippableArtist({ fee_basis_points: 500 });
    const goal = '11111111-1111-4111-8111-111111111111';
    mocks.resolveAccountRequest.mockResolvedValue({ key: 'user:fan-9', user: { userId: 'fan-9', email: 'f@example.com' } });
    await post({ artistSlug: 'kid-lightbulbs', amountCents: 1000, coverFees: false, goalId: goal }, { authorization: 'Bearer t' });

    expect(db.tables.tip_checkouts).toEqual([expect.objectContaining({
      stripe_session_id: 'cs_1',
      artist_id: 'artist-1',
      stripe_account_id: 'acct_artist',
      livemode: false,
      amount_cents: 1000,
      gross_cents: 1000,
      application_fee_cents: 50,
      goal_id: goal,
      fan_user_id: 'fan-9',
    })]);
  });

  it('sends nobody to pay for a checkout it could not record', async () => {
    seedTippableArtist();
    db.unique.tip_checkouts = [['stripe_session_id']];
    db.tables.tip_checkouts = [{ stripe_session_id: 'cs_1' }];

    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });

    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('checkout.stripe.com');
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('attributes the tip to a signed-in fan', async () => {
    seedTippableArtist();
    mocks.resolveAccountRequest.mockResolvedValue({ key: 'user:fan-9', user: { userId: 'fan-9', email: 'f@example.com' } });
    await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 }, { authorization: 'Bearer t' });
    expect(sentForm().get('metadata[unstream_fan_user_id]')).toBe('fan-9');
  });

  it('is fronted by the strict limiter', async () => {
    mocks.checkRateLimit.mockResolvedValue({ limited: true, response: { statusCode: 429, headers: {}, body: '' } });
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });
    expect(res.statusCode).toBe(429);
    // Its own bucket, not the bare address search is counted under on this same tier: a fan who
    // has just run several searches must still be able to start a payment.
    expect(mocks.checkRateLimit).toHaveBeenCalledWith('ip:203.0.113.9', 'strict', expect.anything());
  });

  it('says so, without leaking Stripe’s error, when Stripe fails', async () => {
    seedTippableArtist();
    fetchMock.mockResolvedValue(new Response('{"error":{"message":"secret internal detail"}}', { status: 500 }));
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain('secret internal detail');
    expect(mocks.captureException).toHaveBeenCalled();
  });
});

describe('Stripe refusals, CORS and fee-less countries', () => {
  it('tells the fan the artist can’t take tips when Stripe refuses the session, without Stripe’s words', async () => {
    seedTippableArtist();
    fetchMock.mockResolvedValue(new Response('{"error":{"message":"account cannot create charges"}}', { status: 400 }));
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toBe("This artist can't take tips right now.");
    expect(res.body).not.toContain('cannot create charges');
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('keeps "try again" for Stripe rate limits', async () => {
    seedTippableArtist();
    fetchMock.mockResolvedValue(new Response('{"error":{"message":"slow down"}}', { status: 429 }));
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 })).statusCode).toBe(502);
  });

  it('is restricted to unstream.stream, not open to every origin', async () => {
    seedTippableArtist();
    const res = await handler({ httpMethod: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ artistSlug: 'kid-lightbulbs', amountCents: 500 }) });
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://unstream.stream');
    const preflight = await handler({ httpMethod: 'OPTIONS', headers: { origin: 'https://unstream.stream' }, body: null });
    expect(preflight.headers['Access-Control-Allow-Origin']).toBe('https://unstream.stream');
  });

  it('sends no Unstream fee for an account in a country where Stripe doesn’t allow one', async () => {
    seedTippableArtist({ fee_basis_points: 500, country: 'BR' });
    await post({ artistSlug: 'kid-lightbulbs', amountCents: 1000, coverFees: false });
    expect(sentForm().get('payment_intent_data[application_fee_amount]')).toBeNull();
    expect(sentForm().get('metadata[unstream_application_fee_cents]')).toBe('0');
    const page = await handler({ httpMethod: 'GET', headers: {}, body: null, queryStringParameters: { slug: 'kid-lightbulbs' } });
    expect(JSON.parse(page.body).feeBasisPoints).toBe(0);
  });
});

describe('GET — the tip page', () => {
  it('returns the artist, fee and open goals for an artist taking tips', async () => {
    seedTippableArtist({ fee_basis_points: 250 });
    const res = await handler({ httpMethod: 'GET', headers: {}, body: null, queryStringParameters: { slug: 'kid-lightbulbs' } });
    const body = JSON.parse(res.body);
    expect(body.takingTips).toBe(true);
    expect(body.feeBasisPoints).toBe(250);
    expect(body.goals).toHaveLength(1);
    expect(body.minCents).toBe(300);
    expect(body.presetsCents).toEqual([300, 500, 1000]);
  });

  it('says an artist isn’t taking tips, without their settings', async () => {
    seedTippableArtist({ tips_enabled: false });
    const res = await handler({ httpMethod: 'GET', headers: {}, body: null, queryStringParameters: { slug: 'kid-lightbulbs' } });
    const body = JSON.parse(res.body);
    expect(body.takingTips).toBe(false);
    expect(body.feeBasisPoints).toBeUndefined();
    expect(body.artist.name).toBe('Kid Lightbulbs');
  });
});

// UNS-215: the whole feature is admin-only while the flag is off, and these two surfaces are the
// ones a fan reaches directly (the tip page and the button behind it). Off is the pre-rollout
// state: this artist is fully set up to take tips, and neither surface offers one.
describe('the UNS-215 gate', () => {
  const getPage = (slug: string) =>
    handler({ httpMethod: 'GET', headers: {}, body: null, queryStringParameters: { slug } });

  it('answers the tip page with no tip, keeping the shape old clients know', async () => {
    seedTippableArtist({ fee_basis_points: 250 });
    mocks.flagStore.set('tipsFans', 'off');

    const res = await getPage('kid-lightbulbs');
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(body.takingTips).toBe(false);
    // Nothing an old client could render as a tip form.
    expect(body.feeBasisPoints).toBeUndefined();
    expect(body.goals).toBeUndefined();
    expect(body.presetsCents).toBeUndefined();
    expect(body.minCents).toBeUndefined();
    // The artist itself still loads, so the page isn't a dead end.
    expect(body.artist.name).toBe('Kid Lightbulbs');
  });

  it('refuses to create a payment, without a URL and without reaching Stripe', async () => {
    seedTippableArtist();
    mocks.flagStore.set('tipsFans', 'off');

    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });

    // 409, the answer every other refusal here gives — the client already shows its message.
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toBe("This artist can't take tips right now.");
    expect(res.body).not.toContain('checkout.stripe.com');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hides both surfaces when the flag store itself cannot be read', async () => {
    // Fail closed: a Redis outage is not a reason to start charging cards.
    seedTippableArtist();
    mocks.hgetall.mockRejectedValue(new Error('ECONNRESET'));

    expect(JSON.parse((await getPage('kid-lightbulbs')).body).takingTips).toBe(false);
    expect((await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 })).statusCode).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves the tip and the payment form while the flag is on', async () => {
    seedTippableArtist();

    expect(JSON.parse((await getPage('kid-lightbulbs')).body).takingTips).toBe(true);
    const res = await post({ artistSlug: 'kid-lightbulbs', amountCents: 500 });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).url).toBe('https://checkout.stripe.com/c/pay/cs_1');
  });
});
