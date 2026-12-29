// The artist plan: who may see it, and who is on it (docs/specs/artist-plan-spec.md).
//
// This is Unstream's own revenue: a subscription the artist pays Unstream, on Unstream's own
// Stripe account. It shares nothing with tips, whose money never touches Unstream's balance
// (api/functions/CLAUDE.md, "Artist patronage (tips)").
//
// Two different questions, kept apart on purpose:
//   artistPlanOpenTo(email)  may this account see the plan at all (buy it, and have the free limits
//                            applied to it). The `artistPlan` flag, with the admin always admitted,
//                            as is usual for a flag. Off, nothing changes for anyone else.
//   artistPlanTier(artistId) which plan this artist is on right now: a paid subscription in this
//                            Stripe mode, or everything for free on the admin's own artists. Ask it
//                            through hasArtistPlan (any plan) or hasFanList (`fans` only).

import type { SupabaseClient } from '@supabase/supabase-js';
import { getFeatureFlag } from './feature-flags';
import { isLiveMode, stripeMode } from './stripe';
import { isAdminsArtist, isArtistPlanActiveStatus, type ArtistPlanInterval, type ArtistPlanTier, type SoldPlanTier } from '../shared/artist-plan';

export interface ArtistPlanRow {
  artist_id: string;
  livemode: boolean;
  user_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  status: string;
  tier: Exclude<ArtistPlanTier, 'none'>;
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
  return isAdminAccount(email) || getFeatureFlag('artistPlan');
}

/** The admin account (ADMIN_EMAIL), whose own artists have every plan feature for free. */
export function isAdminAccount(email: string | null | undefined): boolean {
  const admin = process.env.ADMIN_EMAIL;
  return !!admin && !!email && email.toLowerCase() === admin.toLowerCase();
}

export type ArtistPlanPrices = Record<SoldPlanTier, Record<ArtistPlanInterval, string>>;

/** Each plan's two Stripe price ids, or null while either is missing (the plan reads as unavailable). */
export function artistPlanPrices(): ArtistPlanPrices | null {
  const month = process.env.STRIPE_ARTIST_PLAN_BASIC_PRICE_MONTHLY;
  const year = process.env.STRIPE_ARTIST_PLAN_BASIC_PRICE_YEARLY;
  if (!stripeMode() || !month || !year) return null;
  return { basic: { month, year } };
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

/** The plan a stored row amounts to: its tier while the subscription counts, 'none' otherwise. */
export function planTierOf(row: Pick<ArtistPlanRow, 'status' | 'tier'> | null): ArtistPlanTier {
  if (!row || !isArtistPlanActiveStatus(row.status)) return 'none';
  return row.tier === 'fans' ? 'fans' : 'basic';
}

/**
 * The admin's artists, remembered for a minute.
 *
 * Asking the database (an RPC that joins auth.users) makes every entitlement check that didn't
 * already end at a paid `fans` tier a second round trip — nearly every artist, since almost
 * none hold a subscription row, and the public artist page pays that on every render. The
 * answer changes only when a claim moves an artist's verified ownership, which can wait out a
 * minute, and ADMIN_EMAIL is deploy-time. Same shape as the one other in-process memo
 * (db/admin-lists.ts): only a read that succeeded is remembered — a failed lookup is not a
 * negative — and each entry carries the ADMIN_EMAIL it was computed under, so a changed setting
 * can't reuse it.
 */
const ADMINS_ARTIST_MEMO_TTL_MS = 60 * 1000;
// A warm container sees many distinct artists (the public pages, the custom-domain sweep); bound
// the map by starting over rather than evicting one entry at a time.
const ADMINS_ARTIST_MEMO_MAX = 1000;
const adminsArtistMemo = new Map<string, { adminEmail: string; expiresAt: number; owned: boolean }>();

async function isAdminsArtistMemoized(client: SupabaseClient, artistId: string): Promise<boolean> {
  const adminEmail = process.env.ADMIN_EMAIL;
  if (!adminEmail) return false;
  const memoized = adminsArtistMemo.get(artistId);
  if (memoized && memoized.adminEmail === adminEmail && memoized.expiresAt > Date.now()) {
    return memoized.owned;
  }
  const owned = await isAdminsArtist(client, artistId, adminEmail);
  if (adminsArtistMemo.size >= ADMINS_ARTIST_MEMO_MAX) adminsArtistMemo.clear();
  adminsArtistMemo.set(artistId, { adminEmail, expiresAt: Date.now() + ADMINS_ARTIST_MEMO_TTL_MS, owned });
  return owned;
}

/**
 * The plan this artist is on right now: what's paid for in this Stripe mode (nothing without Stripe
 * configured), or all of it for free on the admin's own artists, paid or not.
 */
export async function artistPlanTier(client: SupabaseClient, artistId: string): Promise<ArtistPlanTier> {
  const paid = stripeMode() ? planTierOf(await getArtistPlan(client, artistId)) : 'none';
  if (paid === 'fans') return paid;
  return (await isAdminsArtistMemoized(client, artistId)) ? 'fans' : paid;
}

/** On any plan: custom domain, white label, tracked links, all-time analytics, the look. */
export async function hasArtistPlan(client: SupabaseClient, artistId: string): Promise<boolean> {
  return (await artistPlanTier(client, artistId)) !== 'none';
}

/** Fans can sign up to this artist's list: the later $5 plan (or the admin's artists), never the $2 one. */
export async function hasFanList(client: SupabaseClient, artistId: string): Promise<boolean> {
  return (await artistPlanTier(client, artistId)) === 'fans';
}
