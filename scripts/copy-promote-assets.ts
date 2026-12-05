#!/usr/bin/env npx tsx
/**
 * Copy Promote's uploads from the social cards bucket into their own bucket, and point their rows
 * at the copies. Run once, after the uploads bucket is set up (api/functions/autopost-media.ts,
 * `promoteBucketsFromEnv`).
 *
 * Until December 2026 an artist's uploads shared the cards bucket, whose lifecycle rule deletes
 * objects after 30 days: right for the cards, wrong for a library kept until the artist removes an
 * image. New uploads go to the new bucket as soon as its settings are deployed; this moves the ones
 * already stored. Uploads older than the rule are already gone, and are listed so the artist can be
 * asked to upload them again.
 *
 * For each live upload (removed ones are left to the sweep's purge, which deletes from both):
 *   1. already answering in the new bucket: nothing to copy;
 *   2. otherwise read from the cards bucket through R2's API, written to the new bucket under the
 *      same key (keys are the hash of the bytes), and fetched back from its public address;
 *   3. the row's `url` rewritten to the new address.
 * Steps 2 and 3 only with `--write`. Safe to run again: copied rows are skipped.
 *
 *   npx tsx scripts/copy-promote-assets.ts           # report only (default)
 *   npx tsx scripts/copy-promote-assets.ts --write   # copy and rewrite
 *
 * Requires SUPABASE_URL and SUPABASE_SERVICE_KEY, both buckets' settings (SOCIAL_CARDS_* and
 * PROMOTE_ASSETS_*) and R2_ACCOUNT_ID, in the environment or a .env at the repo root. The cards
 * bucket stays on its own lifecycle rule; nothing is deleted from it here.
 */

import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
import { resolve } from 'path';
import { promoteBucketsFromEnv, readStoredObject, storeImageBytes, storedImageStatus } from '../api/functions/autopost-media';

config({ path: resolve(import.meta.dirname ?? '.', '../.env') });

const WRITE = process.argv.slice(2).includes('--write');

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_KEY;
if (!url || !key) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY. Set them in .env or environment.');
  process.exit(1);
}
const buckets = promoteBucketsFromEnv();
if ('missing' in buckets || buckets.incomplete || !buckets.legacy) {
  const missing = 'missing' in buckets ? buckets.missing : buckets.incomplete ?? [];
  console.error(missing.length > 0
    ? `Both buckets must be configured. Missing: ${missing.join(', ')}`
    : 'The uploads bucket must be set (PROMOTE_ASSETS_*) and differ from the cards bucket (SOCIAL_CARDS_*).');
  process.exit(1);
}
const { current, legacy } = buckets;
const client = createClient(url, key);

interface Row {
  id: string;
  artist_id: string;
  storage_key: string;
  url: string;
}

async function main(): Promise<void> {
  const { data, error } = await client
    .from('promote_assets')
    .select('id, artist_id, storage_key, url')
    .is('deleted_at', null)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`promote_assets read failed: ${error.message}`);
  const rows = data as Row[];
  console.log(`${rows.length} live uploads. ${WRITE ? 'Copying.' : 'Report only: pass --write to copy.'}`);
  console.log(`  from ${legacy!.name} (${legacy!.publicBaseUrl})\n  to   ${current.name} (${current.publicBaseUrl})\n`);

  const tally = { already: 0, rewritten: 0, copied: 0, wouldCopy: 0, lost: 0, failed: 0 };
  const lost: Row[] = [];

  for (const row of rows) {
    const target = `${current.publicBaseUrl}/${row.storage_key}`;
    try {
      const inNew = (await storedImageStatus(target)) === 'ok';
      if (!inNew) {
        const bytes = await readStoredObject(legacy!, row.storage_key);
        if (!bytes) {
          tally.lost++;
          lost.push(row);
          continue;
        }
        if (!WRITE) {
          tally.wouldCopy++;
          continue;
        }
        const prefix = row.storage_key.slice(0, row.storage_key.lastIndexOf('/'));
        const stored = await storeImageBytes(current, bytes, prefix);
        if (stored.key !== row.storage_key) throw new Error(`copied under ${stored.key}, not ${row.storage_key}`);
        tally.copied++;
      } else {
        tally.already++;
      }
      if (row.url !== target && WRITE) {
        const { error: updateError } = await client.from('promote_assets').update({ url: target }).eq('id', row.id);
        if (updateError) throw new Error(`rewriting the row failed: ${updateError.message}`);
        tally.rewritten++;
      }
    } catch (err) {
      tally.failed++;
      console.error(`  failed ${row.id} (${row.storage_key}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(JSON.stringify(tally, null, 2));
  if (lost.length > 0) {
    console.log('\nAlready gone from the cards bucket (the artist needs to upload these again):');
    for (const row of lost) console.log(`  artist ${row.artist_id}  upload ${row.id}  ${row.storage_key}`);
  }
  if (tally.failed > 0) process.exitCode = 1;
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
