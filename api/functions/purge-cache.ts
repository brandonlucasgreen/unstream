// Netlify CDN cache purge by tag.
//
// The pages that server-render artist and release data set long CDN TTLs (a day for the
// crawler-only artist page, an hour for release pages, which everyone sees). That is only safe
// because the writes that change those pages purge them, so this is the counterpart to the
// `Cache-Tag` headers in api/edge/artist-page-static.ts and api/edge/release-page.ts, and on the
// artist reads behind the SPA: `artist-${slug}` on /api/artist, `artist-page-${slug}` on
// /api/artist-page.
//
// Netlify purges by *exact* tag — there are no wildcards — which is why release pages carry a
// shared `artist-releases-${slug}` tag alongside their own: it's the only way to clear all of one
// artist's release pages in a single call.

import { getClient } from './db';
import { cacheDelete } from './cache';
import { isUrlHostnameAllowed } from './middleware';
import { Sentry } from '../lib/sentry';

/**
 * The artist directory (`/api/artist-directory`, behind `/artists` and `/known-artists`) is held
 * an hour in Redis and an hour at the CDN, under this key and tag. That is only fine because the
 * writes that change who is listed, or how, clear both: see invalidateArtistDirectory.
 */
export const ARTIST_DIRECTORY_CACHE_TAG = 'artist-directory';
export const ARTIST_DIRECTORY_CLAIMED_KEY = 'artist-directory:claimed';

/**
 * Fire the purge and report what happened, without ever throwing at the caller.
 *
 * A failed purge means a page serves stale for the rest of its TTL, which is worth a Sentry event
 * but never worth failing an artist's edit over — the write already succeeded by the time we get here.
 * No-ops with a warning when the Netlify credentials aren't set, which is the normal state in
 * local dev and tests.
 */
export async function purgeCacheTags(tags: string[], label: string): Promise<void> {
  if (tags.length === 0) return;

  const outcome = await purgeNetlify(tags, label);
  if (outcome === 'not-configured') {
    console.warn(`[${label}] no CDN purge credentials set, skipping purge for ${tags.join(', ')}`);
    return;
  }
  if (outcome === 'purged') console.log(`[${label}] Purged Netlify cache for ${tags.join(', ')}`);
}

/** Netlify's purge endpoint. Constant, and on ALLOWED_OUTBOUND_HOSTNAMES. */
const NETLIFY_PURGE_URL = 'https://api.netlify.com/api/v1/purge';

type PurgeOutcome = 'purged' | 'not-configured' | 'failed';

/**
 * A purge that fails goes to Sentry, not only the function log. Until 2026-12-13 it was only a
 * log line, and an expired NETLIFY_API_TOKEN failed every purge unnoticed: artists saved their
 * profile, reloaded, got the CDN's old copy and concluded the save hadn't worked. Netlify
 * answers a bad token with 404, not 401. One grouped issue, whichever tags were being purged.
 */
function reportPurgeFailure(label: string, tags: string[], detail: string): void {
  console.error(`[${label}] Netlify purge ${detail} for ${tags.join(', ')}`);
  Sentry.captureMessage(`Netlify cache purge failed: ${detail}`, {
    level: 'error',
    fingerprint: ['netlify-cache-purge-failed'],
    tags: { subsystem: 'purge-cache', caller: label },
    extra: { tags },
  });
}

async function purgeNetlify(tags: string[], label: string): Promise<PurgeOutcome> {
  const siteId = process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
  const token = process.env.NETLIFY_API_TOKEN;
  if (!siteId || !token) return 'not-configured';

  if (!isUrlHostnameAllowed(NETLIFY_PURGE_URL)) {
    reportPurgeFailure(label, tags, 'host is not on the outbound allowlist');
    return 'failed';
  }

  try {
    const response = await fetch(NETLIFY_PURGE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ site_id: siteId, cache_tags: tags }),
    });
    if (!response.ok) {
      reportPurgeFailure(label, tags, `refused (HTTP ${response.status})`);
      return 'failed';
    }
    return 'purged';
  } catch (error) {
    reportPurgeFailure(label, tags, `failed (${error instanceof Error ? error.message : String(error)})`);
    return 'failed';
  }
}

/**
 * Everything server-rendered for one artist: their artist page, and every one of their release
 * pages via the tag they all share.
 */
export async function purgeArtistReleaseCaches(slug: string, label = 'PurgeCache'): Promise<void> {
  await purgeCacheTags([`artist-${slug}`, `artist-releases-${slug}`], label);
}

/**
 * Clear the claimed-artist directory after a write that changes it: an artist verified, a claim
 * removed, a name or photo changed. One Redis delete and one purge, per write, so a newly
 * verified artist is listed within seconds instead of within the hour. Never throws, like the
 * rest of this file.
 */
export async function invalidateArtistDirectory(label: string): Promise<void> {
  // cacheDelete reports its own failures and never throws.
  await cacheDelete(ARTIST_DIRECTORY_CLAIMED_KEY);
  await purgeCacheTags([ARTIST_DIRECTORY_CACHE_TAG], label);
}

/**
 * Purge one user's shared-list page (`/u/:handle` and its data endpoint) by looking up their
 * handle. The tag is only worth purging when the user has a handle at all — no handle, no
 * public page, nothing cached. Costs one usernames read per *mutation* (hide an item, finish
 * a sync, disconnect), which is what pays for the page itself being CDN-cached per *view*.
 */
export async function purgeUserShareCacheForUser(userId: string, label: string): Promise<void> {
  // Same rule as purgeCacheTags: never throw at the caller. The write this purge follows has
  // already succeeded, and stale-for-the-TTL beats failing a user's action over cache hygiene.
  try {
    const client = getClient();
    if (!client) return;

    const { data, error } = await client
      .from('usernames')
      .select('username')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      console.warn(`[${label}] could not resolve handle for share-page purge:`, error.message);
      return;
    }
    const handle = (data as { username: string } | null)?.username;
    if (handle) await purgeCacheTags([`user-share-${handle}`], label);
  } catch (error) {
    console.warn(`[${label}] share-page purge failed:`, error instanceof Error ? error.message : String(error));
  }
}
