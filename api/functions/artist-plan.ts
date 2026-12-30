// API endpoint: /api/artist-plan — the artist's own view of the paid plan
// (docs/specs/artist-plan-spec.md).
//
//   GET ?slug=   whether the plan is open to this account, the artist's plan state, the prices
//   POST         { slug, action }
//     action 'checkout'  { tier: 'basic', interval: 'month' | 'year' }
//                        a Stripe Checkout Session (subscription)
//     action 'portal'    Stripe's customer portal: card, interval, cancel
//
// Every call checks, server-side, that the caller owns a verified claim on the artist. This is
// Unstream's own revenue on Unstream's own Stripe account: nothing here touches tips.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { isLiveMode, stripeRequest, type StripeCheckoutSession } from './stripe';
import { artistPlanOpenTo, artistPlanPrices, getArtistPlan, isAdminAccount, planTierOf, type ArtistPlanRow } from './artist-plan-db';
import { PLAN_KIND, recordSubscription, type StripeSubscription } from './artist-plan-stripe';
import { respond, siteUrl } from './tips-http';
import { ARTIST_PLAN_CENTS, ARTIST_PLAN_NAMES, isArtistPlanActiveStatus } from '../shared/artist-plan';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  const openToCaller = await artistPlanOpenTo(user.email);
  if (method === 'GET' && query.summary === '1') return respond(200, { open: openToCaller });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  const slug = String((method === 'GET' ? query.slug : body.slug) ?? '');
  const owned = await resolveOwnedArtist(slug, user.userId);
  if (!owned.ok) return respond(owned.status, { error: owned.error });
  const artistId = owned.artistId!;

  if (!openToCaller) {
    if (method === 'GET') return respond(200, { open: false, available: false, artistName: owned.artistName });
    return respond(403, { error: "Deluxe isn't open yet" });
  }

  try {
    if (method === 'GET') return respond(200, await readPlan(client, artistId, owned.artistName!, user.userId, isAdminAccount(user.email)));
    switch (body.action) {
      case 'checkout':
        return await startCheckout(client, artistId, owned.artistName!, slug, user.userId, user.email, body.tier, body.interval);
      case 'portal':
        return await openPortal(client, artistId, slug, user.userId);
      default:
        return respond(400, { error: 'Unknown action' });
    }
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `artist-plan.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

/**
 * Coming back from Checkout, the webhook may not have landed yet. While the row has no
 * subscription, ask Stripe for this customer's newest one and record it, so the page shows the plan
 * on arrival. Once a subscription is recorded the webhook is the only sync.
 */
async function catchUp(client: SupabaseClient, row: ArtistPlanRow): Promise<ArtistPlanRow> {
  if (row.stripe_subscription_id) return row;
  try {
    const list = await stripeRequest<{ data: StripeSubscription[] }>('GET', '/v1/subscriptions', {
      customer: row.stripe_customer_id,
      status: 'all',
      limit: 1,
    });
    const newest = list.data?.[0];
    if (!newest) return row;
    await recordSubscription(client, newest);
    return (await getArtistPlan(client, row.artist_id)) ?? row;
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'artist-plan.catchUp' } });
    return row;
  }
}

async function readPlan(client: SupabaseClient, artistId: string, artistName: string, userId: string, free: boolean) {
  const stored = await getArtistPlan(client, artistId);
  const row = stored ? await catchUp(client, stored) : null;
  const paid = planTierOf(row);
  const active = paid !== 'none';
  // The caller owns the page, so an admin caller is what artistPlanTier would find.
  const tier = free ? 'fans' : paid;
  return {
    open: true,
    available: !!artistPlanPrices(),
    artistName,
    livemode: isLiveMode(),
    // A subscription is paying for the plan. `free` is the admin's own artists, with everything on
    // whether or not one is, so checkout can still be tried there.
    active,
    free,
    tier,
    // Whether the plan includes the fan list: the later $5 plan, or free.
    fans: tier === 'fans',
    // Started by someone who no longer owns the page: they manage it, not this account.
    foreignSubscription: !!row && active && row.user_id !== userId,
    plan: row && row.status !== 'none'
      ? {
          status: row.status,
          interval: row.billing_interval,
          currentPeriodEnd: row.current_period_end,
          cancelAtPeriodEnd: row.cancel_at_period_end,
        }
      : null,
    prices: ARTIST_PLAN_CENTS,
  };
}

async function startCheckout(
  client: SupabaseClient,
  artistId: string,
  artistName: string,
  slug: string,
  userId: string,
  email: string,
  tier: unknown,
  interval: unknown,
) {
  // The only plan on sale. The $5 plan is a later milestone.
  if (tier !== 'basic') return respond(400, { error: 'Pick a plan' });
  if (interval !== 'month' && interval !== 'year') return respond(400, { error: 'Pick monthly or yearly' });
  const prices = artistPlanPrices();
  if (!prices) return respond(503, { error: "Deluxe isn't available right now" });

  let row = await getArtistPlan(client, artistId);
  if (row && isArtistPlanActiveStatus(row.status)) return respond(409, { error: 'This page is already on Deluxe' });

  // One Stripe customer per artist and owner, reused for every checkout and the portal. A row a
  // previous owner started (and let lapse) gets a new customer, so this owner never sees theirs.
  if (!row || row.user_id !== userId) {
    const customer = await stripeRequest<{ id: string }>('POST', '/v1/customers', {
      email,
      metadata: { unstream_kind: PLAN_KIND, unstream_artist_id: artistId, unstream_user_id: userId },
    });
    const { data, error } = await client
      .from('artist_plan_subscriptions')
      .upsert({
        artist_id: artistId,
        livemode: isLiveMode(),
        user_id: userId,
        stripe_customer_id: customer.id,
        stripe_subscription_id: null,
        status: 'none',
        billing_interval: null,
        current_period_end: null,
        cancel_at_period_end: false,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'artist_id,livemode' })
      .select('*')
      .single();
    if (error) throw new Error(`artist_plan_subscriptions upsert failed: ${error.message}`);
    row = data as ArtistPlanRow;
  }

  const metadata = { unstream_kind: PLAN_KIND, unstream_artist_id: artistId, unstream_user_id: userId, unstream_tier: tier };
  const base = `${siteUrl()}/plan/${encodeURIComponent(slug)}`;
  const session = await stripeRequest<StripeCheckoutSession>('POST', '/v1/checkout/sessions', {
    mode: 'subscription',
    customer: row.stripe_customer_id,
    client_reference_id: artistId,
    line_items: [{ price: prices[tier][interval], quantity: 1 }],
    success_url: `${base}?checkout=done`,
    cancel_url: base,
    metadata,
    // One subscription per artist: someone who manages two pays for each, so the artist's name
    // goes on the subscription, where Stripe's receipts and billing portal show it.
    subscription_data: { metadata, description: `Unstream ${ARTIST_PLAN_NAMES[tier]} for ${artistName}` },
  });
  if (!session.url) throw new Error('Checkout Session has no url');
  return respond(200, { url: session.url });
}

async function openPortal(client: SupabaseClient, artistId: string, slug: string, userId: string) {
  const row = await getArtistPlan(client, artistId);
  if (!row || row.status === 'none') return respond(409, { error: 'This page has no plan to manage' });
  if (row.user_id !== userId) return respond(403, { error: 'The plan is managed by whoever started it' });
  const session = await stripeRequest<{ url: string }>('POST', '/v1/billing_portal/sessions', {
    customer: row.stripe_customer_id,
    return_url: `${siteUrl()}/plan/${encodeURIComponent(slug)}`,
  });
  return respond(200, { url: session.url });
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'money: buys or manages the paid artist plan through Stripe checkout and portal' },
  cors: 'account',
  methods: ['GET', 'POST'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
