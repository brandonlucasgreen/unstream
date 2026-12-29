// Which accounts were deleted lately, kept outside the database (docs/database-backups.md, "After any
// restore").
//
// A backup made before a deletion still holds the account, so restoring one would bring it back.
// The list can't live in the database, which is what gets restored. It holds user ids only, each
// for a little longer than any backup lasts (28 days in R2, 7 at Supabase).

import { Sentry } from '../lib/sentry';
import { getRedis } from './redis';

const PREFIX = 'deleted-account:';
const KEEP_SECONDS = 35 * 24 * 60 * 60;

/** Never throws: the account is already gone. A failure reports the id, so it can be kept by hand. */
export async function recordDeletedAccount(userId: string): Promise<void> {
  try {
    const redis = getRedis();
    if (!redis) throw new Error('Redis is not available');
    await redis.set(PREFIX + userId, new Date().toISOString(), { ex: KEEP_SECONDS });
  } catch (error) {
    Sentry.captureException(error, { tags: { subsystem: 'account-deletion', step: 'record' }, extra: { userId } });
  }
}

/** The ids of every account deleted in the last 35 days. Throws if the list can't be read. */
export async function deletedAccountIds(): Promise<string[]> {
  const redis = getRedis();
  if (!redis) throw new Error('Redis is not available');
  const ids = new Set<string>();
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, { match: `${PREFIX}*`, count: 1000 });
    for (const key of keys) ids.add(key.slice(PREFIX.length));
    cursor = String(next);
  } while (cursor !== '0');
  return [...ids];
}
