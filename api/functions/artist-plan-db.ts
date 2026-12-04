// The artist plan: who may see it, and who is on it (docs/specs/artist-plan-spec.md).
//
// This is Unstream's own revenue: a subscription the artist pays Unstream, on Unstream's own
// Stripe account. It shares nothing with tips, whose money never touches Unstream's balance
// (api/functions/CLAUDE.md, "Artist patronage (tips)").
//
// Two different questions, kept apart on purpose:
//   artistPlanOpenTo(email)  may this account see the plan at all (buy it, and have the free limits
//                            applied to it). The `artistPlan` flag, with the admin always admitted,
//                            like releaseAutopost. Off, nothing changes for anyone else.
//   hasArtistPlan(artistId)  is this artist on the plan right now: a paid subscription in this
//                            Stripe mode. Only an account the gate admits can start one.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getFeatureFlag } from './feature-flags';
import { isLiveMode, stripeMode } from './stripe';
import { isArtistPlanActiveStatus, type ArtistPlanInterval } from '../shared/artist-plan';

export interface ArtistPlanRow {
  artist_id: string;
  livemode: boolean;
  user_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  status: string;
  billing_interval: ArtistPlanInterval | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Whether this account sees the artist plan: the admin account (ADMIN_EMAIL) always, everyone else
 * once the `artistPlan` flag is on. Fails closed with the flag store.
 */
export async function artistPlanOpenTo(email: string | null | undefined): Promise<boolean> {
  const admin = process.env.ADMIN_EMAIL;
  if (admin && email && email.toLowerCase() === admin.toLowerCase()) return true;
  return getFeatureFlag('artistPlan');
}

/** The two Stripe price ids, or null while either is missing (the plan reads as unavailable). */
export function artistPlanPrices(): Record<ArtistPlanInterval, string> | null {
  const month = process.env.STRIPE_ARTIST_PLAN_PRICE_MONTHLY;
  const year = process.env.STRIPE_ARTIST_PLAN_PRICE_YEARLY;
  if (!stripeMode() || !month || !year) return null;
  return { month, year };
}

export async function getArtistPlan(client: SupabaseClient, artistId: string): Promise<ArtistPlanRow | null> {
  const { data, error } = await client
    .from('artist_plan_subscriptions')
    .select('*')
    .eq('artist_id', artistId)
    .eq('livemode', isLiveMode())
    .maybeSingle();
  if (error) throw new Error(`artist_plan_subscriptions read failed: ${error.message}`);
  return (data as ArtistPlanRow | null) ?? null;
}

/** On the plan right now, in this Stripe mode. False without Stripe configured. */
export async function hasArtistPlan(client: SupabaseClient, artistId: string): Promise<boolean> {
  if (!stripeMode()) return false;
  const row = await getArtistPlan(client, artistId);
  return isArtistPlanActiveStatus(row?.status);
}
