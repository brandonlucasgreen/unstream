import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

const mocks = vi.hoisted(() => ({
  db: null as FakeDb | null,
  live: false,
  sub: null as Record<string, unknown> | null,
  purgeCacheTags: vi.fn(async () => undefined),
}));

vi.mock('../db', () => ({ getClient: () => mocks.db?.client }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../stripe', () => ({
  isLiveMode: () => mocks.live,
  stripeRequest: vi.fn(async () => mocks.sub),
  verifyStripeSignature: () => true,
}));
vi.mock('../artist-plan-db', () => ({ artistPlanPrices: () => ({ basic: { month: 'price_month', year: 'price_year' } }) }));
vi.mock('../purge-cache', () => ({ purgeCacheTags: mocks.purgeCacheTags }));

const { handleEvent } = await import('../artist-plan-webhook');
const { recordSubscription } = await import('../artist-plan-stripe');

const sub = (extra: Record<string, unknown> = {}) => ({
  id: 'sub_1',
  customer: 'cus_1',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: { unstream_kind: 'artist_plan', unstream_artist_id: 'artist-1' },
  items: { data: [{ price: { id: 'price_month', recurring: { interval: 'month' } }, current_period_end: 1_800_000_000 }] },
  ...extra,
});

const planRow = () => mocks.db!.tables.artist_plan_subscriptions[0];

beforeEach(() => {
  mocks.db = createFakeDb();
  mocks.live = false;
  mocks.sub = sub();
  vi.clearAllMocks();
  mocks.db.tables.artists = [{ id: 'artist-1', slug: 'the-band' }];
  mocks.db.tables.artist_plan_subscriptions = [
    { artist_id: 'artist-1', livemode: false, stripe_customer_id: 'cus_1', stripe_subscription_id: null, status: 'none' },
  ];
});

describe('recordSubscription', () => {
  it('writes the subscription as Stripe reports it', async () => {
    expect(await recordSubscription(mocks.db!.client as never, sub() as never)).toBe('recorded active');
    expect(planRow()).toMatchObject({
      stripe_subscription_id: 'sub_1',
      status: 'active',
      tier: 'basic',
      billing_interval: 'month',
      current_period_end: new Date(1_800_000_000 * 1000).toISOString(),
      cancel_at_period_end: false,
    });
  });

  it('takes the tier from the price, for the yearly one too, and never from the metadata', async () => {
    const yearly = sub({
      metadata: { unstream_kind: 'artist_plan', unstream_artist_id: 'artist-1', unstream_tier: 'fans' },
      items: { data: [{ price: { id: 'price_year', recurring: { interval: 'year' } } }] },
    });
    expect(await recordSubscription(mocks.db!.client as never, yearly as never)).toBe('recorded active');
    expect(planRow()).toMatchObject({ tier: 'basic', billing_interval: 'year' });
  });

  it('ignores another mode, another kind, another price and another customer', async () => {
    const client = mocks.db!.client as never;
    expect(await recordSubscription(client, sub({ livemode: true }) as never)).toBe('other mode');
    expect(await recordSubscription(client, sub({ metadata: { unstream_kind: 'tip' } }) as never)).toBe('not an artist plan');
    expect(await recordSubscription(client, sub({ items: { data: [{ price: { id: 'price_other' } }] } }) as never)).toBe('not a plan price');
    expect(await recordSubscription(client, sub({ customer: 'cus_2' }) as never)).toBe('no matching customer');
    expect(planRow().status).toBe('none');
  });

  it('does not let an older, ended subscription overwrite an active one', async () => {
    Object.assign(planRow(), { stripe_subscription_id: 'sub_new', status: 'active' });
    expect(await recordSubscription(mocks.db!.client as never, sub({ id: 'sub_old', status: 'canceled' }) as never)).toBe('older subscription');
    expect(planRow()).toMatchObject({ stripe_subscription_id: 'sub_new', status: 'active' });
  });
});

describe('handleEvent', () => {
  const event = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ id: 'evt_1', type, livemode: false, data: { object }, ...extra }) as never;

  it('records a finished plan checkout and purges the artist and release pages', async () => {
    const note = await handleEvent(mocks.db!.client as never, event('checkout.session.completed', {
      mode: 'subscription', subscription: 'sub_1', metadata: { unstream_kind: 'artist_plan' },
    }));
    expect(note).toBe('recorded active');
    expect(mocks.purgeCacheTags).toHaveBeenCalledWith(['artist-the-band', 'artist-page-the-band', 'artist-releases-the-band'], 'ArtistPlanWebhook');
  });

  it('records a cancellation', async () => {
    mocks.sub = sub({ status: 'canceled' });
    expect(await handleEvent(mocks.db!.client as never, event('customer.subscription.deleted', { id: 'sub_1' }))).toBe('recorded canceled');
    expect(planRow().status).toBe('canceled');
  });

  it('leaves tips checkouts, connected accounts and other modes alone', async () => {
    const client = mocks.db!.client as never;
    expect(await handleEvent(client, event('checkout.session.completed', { mode: 'payment', metadata: {} }))).toBe('not a plan checkout');
    expect(await handleEvent(client, event('customer.subscription.updated', { id: 'sub_1' }, { account: 'acct_1' }))).toBe('connected account');
    expect(await handleEvent(client, event('customer.subscription.updated', { id: 'sub_1' }, { livemode: true }))).toBe('other mode');
    expect(await handleEvent(client, event('invoice.paid', {}))).toBe('ignored');
    expect(planRow().status).toBe('none');
  });
});
