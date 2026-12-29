// Mirroring an artist-plan subscription from Stripe into artist_plan_subscriptions. Shared by the
// webhook (artist-plan-webhook.ts) and the plan endpoint's catch-up read after checkout.
//
// Always writes the subscription as Stripe reports it *now*, re-read by id, never the event's copy,
// so events arriving late or out of order can't move a row backwards.

import type { SupabaseClient } from '@supabase/supabase-js';
import { isLiveMode, stripeRequest } from './stripe';
import { artistPlanPrices, type ArtistPlanPrices } from './artist-plan-db';
import { isArtistPlanActiveStatus, type ArtistPlanInterval, type SoldPlanTier } from '../shared/artist-plan';

/** The fields of a Stripe Subscription this code reads. */
export interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  livemode: boolean;
  cancel_at_period_end?: boolean;
  /** Unix seconds. Moved onto the items in API version 2025-03-31.basil; read from either. */
  current_period_end?: number | null;
  metadata?: Record<string, string> | null;
  items?: {
    data?: Array<{
      current_period_end?: number | null;
      price?: { id?: string; recurring?: { interval?: string } | null } | null;
    }>;
  } | null;
}

/** The metadata Unstream sets on every artist-plan subscription it starts (artist-plan.ts). */
export const PLAN_KIND = 'artist_plan';

export async function fetchSubscription(id: string): Promise<StripeSubscription> {
  return stripeRequest<StripeSubscription>('GET', `/v1/subscriptions/${encodeURIComponent(id)}`);
}

/** Which plan a Stripe price belongs to, or null for a price that isn't one of ours. */
function tierForPrice(prices: ArtistPlanPrices, priceId: string): SoldPlanTier | null {
  const tiers = Object.keys(prices) as SoldPlanTier[];
  return tiers.find(tier => prices[tier].month === priceId || prices[tier].year === priceId) ?? null;
}

/**
 * Write this subscription onto its artist's row. Returns what it did, for the webhook's answer.
 *
 * Only a subscription Unstream started counts: our kind in the metadata (only the platform account
 * can write metadata on its own subscriptions, unlike on Connect), one of the plans' prices, and
 * the row's own customer. A newer subscription that is on the plan is never replaced by an
 * older one that ended, so a late `deleted` for a plan the artist re-bought changes nothing.
 */
export async function recordSubscription(client: SupabaseClient, sub: StripeSubscription): Promise<string> {
  if (sub.livemode !== isLiveMode()) return 'other mode';
  if (sub.metadata?.unstream_kind !== PLAN_KIND) return 'not an artist plan';
  const artistId = sub.metadata?.unstream_artist_id;
  if (!artistId) return 'no artist';

  const item = sub.items?.data?.[0];
  const prices = artistPlanPrices();
  const priceId = item?.price?.id;
  // The tier comes from what is being paid, never the metadata, which keeps saying what was bought
  // first if the subscription later moves to another price.
  const tier = prices && priceId ? tierForPrice(prices, priceId) : null;
  if (!tier) return 'not a plan price';

  const { data: found, error: readError } = await client
    .from('artist_plan_subscriptions')
    .select('stripe_customer_id, stripe_subscription_id, status')
    .eq('artist_id', artistId)
    .eq('livemode', isLiveMode())
    .maybeSingle();
  if (readError) throw new Error(`artist_plan_subscriptions read failed: ${readError.message}`);
  const row = found as { stripe_customer_id: string; stripe_subscription_id: string | null; status: string } | null;
  // The row is written before checkout (artist-plan.ts), with the customer the checkout used.
  if (!row || row.stripe_customer_id !== sub.customer) return 'no matching customer';

  const isOtherSubscription = !!row.stripe_subscription_id && row.stripe_subscription_id !== sub.id;
  if (isOtherSubscription && isArtistPlanActiveStatus(row.status) && !isArtistPlanActiveStatus(sub.status)) {
    return 'older subscription';
  }

  const interval = item?.price?.recurring?.interval;
  const periodEnd = item?.current_period_end ?? sub.current_period_end ?? null;
  const { error } = await client
    .from('artist_plan_subscriptions')
    .update({
      stripe_subscription_id: sub.id,
      status: sub.status,
      tier,
      billing_interval: interval === 'month' || interval === 'year' ? (interval as ArtistPlanInterval) : null,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      cancel_at_period_end: !!sub.cancel_at_period_end,
      updated_at: new Date().toISOString(),
    })
    .eq('artist_id', artistId)
    .eq('livemode', isLiveMode());
  if (error) throw new Error(`artist_plan_subscriptions update failed: ${error.message}`);
  return `recorded ${sub.status}`;
}
