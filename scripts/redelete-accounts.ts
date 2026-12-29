#!/usr/bin/env npx tsx
/**
 * After restoring a database backup: delete again every account its owner had deleted since
 * (docs/database-backups.md, "After any restore"). Lists them by default and changes nothing.
 *
 *   npm run redelete:accounts               # list only
 *   npm run redelete:accounts -- --write    # delete them again
 *
 * SUPABASE_URL and SUPABASE_SERVICE_KEY must be the restored database's. The rest are production's
 * own, from Netlify: a deletion also stops plans, domains and uploads. Prints ids, never addresses.
 */

import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
import { resolve } from 'path';
import { redeleteRestoredAccounts } from '../api/functions/account-deletion';
import { deletedAccountIds } from '../api/functions/deleted-accounts';
import { promoteBucketsFromEnv } from '../api/functions/autopost-media';

config({ path: resolve(import.meta.dirname ?? '.', '../.env') });

const write = process.argv.includes('--write');

const needed = [
  'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  ...(write ? ['STRIPE_SECRET_KEY', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ZONE_ID'] : []),
];
const missing = needed.filter(name => !process.env[name]);
const buckets = promoteBucketsFromEnv();
if (write && 'missing' in buckets) missing.push(...buckets.missing);
if (missing.length > 0) {
  console.error(`Not set: ${missing.join(', ')}`);
  process.exit(1);
}

const url = process.env.SUPABASE_URL!;
const client = createClient(url, process.env.SUPABASE_SERVICE_KEY!, { auth: { persistSession: false } });

console.log(`Database: ${new URL(url).hostname}`);
const listed = (await deletedAccountIds()).length;
console.log(`On the list of accounts deleted in the last 35 days: ${listed}`);
// Nobody deleting an account and Upstash having lost the list look the same from here.
if (listed === 0) console.warn('The list is empty. Unless nobody has deleted an account, check Resend for goodbye emails.');
const accounts = await redeleteRestoredAccounts(client, { apply: write });
for (const { userId, failure } of accounts) console.log(`  ${userId}${failure ? ` FAILED: ${failure}` : ''}`);
const failed = accounts.filter(a => a.failure).length;
const done = accounts.length - failed;
if (accounts.length === 0) console.log('No deleted account came back.');
else console.log(write ? `Deleted again: ${done}.` : `${done} to delete again. Run with --write to do it.`);
if (failed > 0) {
  console.error(`Failed: ${failed}. Fix the cause and run it again.`);
  process.exitCode = 1;
}
