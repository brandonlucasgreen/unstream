// An artist's logo file, shown in place of their name on their artist page (/api/page-style). Kept in
// the bucket Promote's uploads use, under a prefix of its own; the artist_page_style row says which.
//
// The browser re-encodes every logo as a small PNG before sending it (services/logoImage.ts). The
// server trusts none of that: storeImageBytes reads the type and size from the bytes themselves and
// takes JPEG and PNG only. SVG stays out, since one can carry script.

import type { SupabaseClient } from '@supabase/supabase-js';
import { Sentry } from '../lib/sentry';
import { deleteUpload, imageSize, promoteBucketsFromEnv, sniffImage, storeImageBytes } from './autopost-media';

/** The browser sends at most 1,000 x 400 px, so a real one is well under both. */
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_LOGO_EDGE = 2000;

export interface StoredLogo {
  url: string;
  key: string;
  width: number;
  height: number;
}

export async function storeLogo(artistId: string, base64: string): Promise<StoredLogo | { status: number; error: string }> {
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (bytes.length > MAX_LOGO_BYTES) return { status: 413, error: 'That logo is too large. Try a smaller one.' };
  const size = sniffImage(bytes) && imageSize(bytes);
  if (!size || size.width < 1 || size.height < 1) return { status: 400, error: 'Use a JPEG or PNG for your logo.' };
  if (Math.max(size.width, size.height) > MAX_LOGO_EDGE) return { status: 400, error: `Use a logo up to ${MAX_LOGO_EDGE} pixels wide and tall.` };

  const buckets = promoteBucketsFromEnv();
  // Without a bucket of their own, uploads fall back to the social cards' one, which deletes files
  // after 30 days. A logo has to last, so it is refused there.
  if ('missing' in buckets || buckets.current.name === process.env.SOCIAL_CARDS_BUCKET?.trim()) {
    Sentry.captureMessage('[page-logo] no lasting uploads bucket is configured', { level: 'error' });
    return { status: 503, error: 'Logo uploads aren’t available right now.' };
  }
  const { key, url, width, height } = await storeImageBytes(buckets.current, bytes, `logo/${artistId}`);
  return { key, url, width, height };
}

export async function deleteLogoFile(key: string): Promise<void> {
  const buckets = promoteBucketsFromEnv();
  if ('missing' in buckets) throw new Error(`logos can't be deleted: ${buckets.missing.join(', ')} not set`);
  await deleteUpload(buckets, key);
}

/**
 * Delete these artists' logo files, because the claim or the account is going (release-artist.ts).
 * Before their rows go, since only those say which files they are. Safe to repeat.
 */
export async function deleteLogosOf(client: SupabaseClient, artistIds: string[]): Promise<void> {
  if (artistIds.length === 0) return;
  // Every column, not named ones: a deploy can go live before the migration that adds a column.
  const { data, error } = await client.from('artist_page_style').select('*').in('artist_id', artistIds);
  if (error) throw new Error(`artist_page_style read failed: ${error.message}`);
  for (const row of data as Array<{ logo_key?: string | null }>) {
    if (row.logo_key) await deleteLogoFile(row.logo_key);
  }
}
