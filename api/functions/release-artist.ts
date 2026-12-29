// Giving claimed artists back: everything a claim added goes, and the page returns to unclaimed.
// Shared by "Remove this artist" (artist-profile.ts) and account deletion (account-deletion.ts).
//
// The artists row itself is never deleted: it is public search data that existed before the claim,
// and tip_payments and support_entries refer to it. Platform links stay on it too.
//
// Every step is safe to repeat, and artist_profiles goes last, because it is how a retry finds the
// artists again. A step that fails throws a ReleaseError naming it, and nothing after it runs.
//
//   1. disconnectServices  Stripe, Cloudflare, uploaded files: what would go on costing or serving
//   2. clearClaims         the claim's own rows, then the artist, then the profile, then caches

import type { SupabaseClient } from '@supabase/supabase-js';
import { cacheDeleteByArtist } from './cache';
import { deleteCustomHostname } from './cloudflare-saas';
import { cancelArtistPlan } from './artist-plan-cancel';
import type { ArtistPlanRow } from './artist-plan-db';
import type { CustomDomainRow } from './custom-domain-db';
import { deleteLogosOf } from './page-logo';
import { discardUploads } from './promote-assets-db';
import { invalidateArtistDirectory, purgeCacheTags } from './purge-cache';

export interface ClaimedArtist {
  id: string;
  name: string;
  slug: string;
}

export type ReleaseStep = 'plan' | 'domain' | 'uploads' | 'claim';

/** Which step failed. The message is for Sentry; what the person is told is the caller's. */
export class ReleaseError extends Error {
  readonly step: ReleaseStep;
  constructor(step: ReleaseStep, cause: unknown) {
    super(`releasing an artist failed at ${step}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'ReleaseError';
    this.step = step;
  }
}

async function step<T>(name: ReleaseStep, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new ReleaseError(name, error);
  }
}

/**
 * Rows of `table` for these artists, plus any this person started on an artist they no longer
 * hold: until 2026-12-29, "Remove this artist" left the plan billing and the domain connected.
 */
async function rowsFor<T extends { artist_id: string }>(
  client: SupabaseClient,
  table: string,
  artistIds: string[],
  startedBy: string | null,
): Promise<T[]> {
  const read = async (column: string, values: string[]): Promise<T[]> => {
    if (values.length === 0) return [];
    const { data, error } = await client.from(table).select('*').in(column, values);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    return (data ?? []) as T[];
  };
  const [held, started] = await Promise.all([
    read('artist_id', artistIds),
    read('user_id', startedBy ? [startedBy] : []),
  ]);
  return [...held, ...started.filter(row => !artistIds.includes(row.artist_id))];
}

/**
 * Stop everything outside our database: cancel the plans, take the custom domains off Cloudflare,
 * delete the uploaded images. `startedBy` also covers what that person left on other artists, for
 * an account being deleted.
 */
export async function disconnectServices(
  client: SupabaseClient,
  artists: ClaimedArtist[],
  startedBy: string | null = null,
): Promise<void> {
  const ids = artists.map(a => a.id);

  await step('plan', async () => {
    for (const row of await rowsFor<ArtistPlanRow>(client, 'artist_plan_subscriptions', ids, startedBy)) {
      await cancelArtistPlan(row);
      const { error } = await client.from('artist_plan_subscriptions').delete()
        .eq('artist_id', row.artist_id).eq('livemode', row.livemode);
      if (error) throw new Error(`artist_plan_subscriptions delete failed: ${error.message}`);
    }
  });

  await step('domain', async () => {
    for (const row of await rowsFor<CustomDomainRow>(client, 'artist_custom_domains', ids, startedBy)) {
      await disconnectCustomDomain(client, row);
    }
  });

  await step('uploads', async () => {
    await discardUploads(ids, startedBy, new Date());
    await deleteLogosOf(client, ids);
  });
}

/** Take a custom domain off Cloudflare, forget it, and clear what the CDN holds for it. */
export async function disconnectCustomDomain(client: SupabaseClient, row: CustomDomainRow): Promise<void> {
  if (row.cloudflare_hostname_id) await deleteCustomHostname(row.cloudflare_hostname_id);
  const { error } = await client.from('artist_custom_domains').delete().eq('artist_id', row.artist_id);
  if (error) throw new Error(`artist_custom_domains delete failed: ${error.message}`);
  await purgeCacheTags([`custom-domain-${row.hostname}`], 'CustomDomain');
}

/**
 * Everything else a claim leaves on its artist, so whoever claims the page next inherits none of
 * it. release_campaign_posts go with their campaign. artist_tip_accounts isn't here: it belongs to
 * the person, is checked against them on every read, and goes with their account.
 */
const CLAIM_TABLES = [
  'artist_rename_requests',
  'fan_list_members',
  'tracked_links',
  'artist_page_style',
  'artist_goals',
  'release_autopost_posts',
  'release_autopost_settings',
  'release_campaigns',
] as const;

/** Undo these claims. `userId` is checked again on the delete itself, not only by the caller. */
export async function clearClaims(client: SupabaseClient, artists: ClaimedArtist[], userId: string): Promise<void> {
  if (artists.length === 0) return;
  const ids = artists.map(a => a.id);

  await step('claim', async () => {
    const results = await Promise.all([
      ...CLAIM_TABLES.map(async table => ({ table, ...(await client.from(table).delete().in('artist_id', ids)) })),
      // A tracked link's counts are kept by its code, which a later claimant may pick again.
      ...['link:%', 'link_click:%'].map(async metric => ({
        table: 'artist_analytics',
        ...(await client.from('artist_analytics').delete().in('artist_id', ids).like('metric', metric)),
      })),
    ]);
    const failed = results.find(r => r.error);
    if (failed) throw new Error(`${failed.table} delete failed: ${failed.error!.message}`);

    // Back to auto-discovered. Left flagged as claimed, a row never expires and enrichment skips
    // it (getArtistBySlug), so the page would stay frozen on its last edit. An unverified claim
    // never changed the row, so there is nothing to put back.
    const { error: revertError } = await client
      .from('artists')
      .update({ match_confidence: 'unverified', source: 'auto', updated_at: new Date().toISOString() })
      .in('id', ids)
      .eq('match_confidence', 'claimed');
    if (revertError) throw new Error(`artists revert failed: ${revertError.message}`);

    const { error: profileError } = await client
      .from('artist_profiles')
      .delete()
      .in('artist_id', ids)
      .eq('user_id', userId);
    if (profileError) throw new Error(`artist_profiles delete failed: ${profileError.message}`);
  });

  await purgeArtistPages(artists);
  // Release pages carried the artist's own look.
  await purgeCacheTags(artists.map(({ slug }) => `artist-releases-${slug}`), 'Profile');
}

/**
 * Clear the cached pages of artists whose profile changed, and the directory that lists them.
 * Never throws: the change is already made, and each purge reports its own failure.
 */
export async function purgeArtistPages(artists: Pick<ClaimedArtist, 'name' | 'slug'>[]): Promise<void> {
  for (const { name } of artists) {
    try {
      await cacheDeleteByArtist(name);
    } catch (e) {
      console.error('[Profile] Redis cache purge failed:', e);
    }
  }

  // Through the shared helper, which purges whichever CDNs are configured. This used to be a
  // hand-rolled fetch straight at Netlify's purge API, which was invisible as long as Netlify
  // was the only CDN — and would have gone on purging a CDN that no longer served the site
  // after the Cloudflare cutover, leaving an artist's own edit stale for the whole TTL.
  // `artist-page-${slug}` is purged nowhere else.
  await purgeCacheTags(artists.flatMap(({ slug }) => [`artist-${slug}`, `artist-page-${slug}`]), 'Profile');

  // The directory lists each claimed artist's name and photo, and a removed claim drops them.
  // Cheaper to clear it on every edit than to work out which edits touched those.
  await invalidateArtistDirectory('Profile');
}
