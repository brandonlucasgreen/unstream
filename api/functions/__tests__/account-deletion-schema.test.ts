// Every table that can point at a person is dealt with when they delete their account.
//
// The deletion ends by deleting the auth user, and the schema does the rest: but only for columns
// with a foreign key to auth.users. A new table with a bare user_id or an email would keep someone's
// data after they were told it was gone, and nothing would fail. This does, against the real
// migrations, so adding such a table means deciding what happens to it.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { migratedDb } from './migrated-db';

/** Columns with no key to auth.users, and what covers each. */
const HANDLED: Record<string, string> = {
  'artist_profiles.user_id': 'clearClaims',
  'artist_profiles.email': 'the row goes in clearClaims',
  'artist_plan_subscriptions.user_id': 'disconnectServices, by artist and by user',
  'artist_custom_domains.user_id': 'disconnectServices, by artist and by user',
  'artist_rename_requests.user_id': 'clearClaims by artist, deleteUnlinkedRecords by user',
  'artist_rename_requests.email': 'the row goes with its user_id',
  'api_keys.owner_email': 'deleteUnlinkedRecords',
  'api_keys.owner_name': 'the row goes with its owner_email',
  'email_log.recipient_email': 'deleteUnlinkedRecords',
  // Kept on purpose (spec, "What the user sees"): someone who joined an artist's list leaves it by
  // that list's own unsubscribe link. The lists of the artists being released go in clearClaims.
  'fan_list_members.email': 'kept on purpose',
  // Who on the admin side did it, and the admin account can't be deleted here.
  'verification_requests.ownership_verified_by': 'an admin',
  'platform_link_suppressions.created_by': 'an admin',
  'artist_duplicate_dismissals.dismissed_by': 'an admin',
};

/** Column names that suggest a person. */
const looksPersonal = `column_name ~ '(user_?id|email|owner|_by$)'`;

let db: PGlite;
beforeAll(async () => { db = await migratedDb(); }, 60_000);
afterAll(() => db.close());

describe('account deletion covers every table', () => {
  it('ties each user id and email to auth.users, or handles it', async () => {
    const { rows } = await db.query<{ table: string; column: string; own: string | null; row_goes: boolean }>(`
      WITH user_keys AS (
        SELECT k.conrelid, a.attname, k.confdeltype
        FROM pg_constraint k
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
        WHERE k.contype = 'f' AND k.confrelid = 'auth.users'::regclass
      )
      SELECT c.table_name AS table, c.column_name AS column,
        (SELECT confdeltype FROM user_keys u WHERE u.conrelid = r.oid AND u.attname = c.column_name) AS own,
        EXISTS (SELECT 1 FROM user_keys u WHERE u.conrelid = r.oid AND u.confdeltype = 'c') AS row_goes
      FROM information_schema.columns c
      JOIN pg_class r ON r.relname = c.table_name AND r.relnamespace = 'public'::regnamespace AND r.relkind IN ('r', 'p')
      WHERE c.table_schema = 'public' AND c.data_type IN ('uuid', 'text', 'character varying')
        AND ${looksPersonal}
      ORDER BY 1, 2`);

    // The query sees the tables: without this, an empty answer would pass.
    expect(rows.map(r => `${r.table}.${r.column}`)).toEqual(expect.arrayContaining(['saved_artists.user_id', 'email_log.recipient_email']));

    // 'c' cascades, 'n' sets null. Anything else ('a', 'r') would make deleting the user fail.
    const uncovered = rows
      .filter(r => !(r.own ? ['c', 'n'].includes(r.own) : r.row_goes || HANDLED[`${r.table}.${r.column}`]))
      .map(r => `${r.table}.${r.column}`);
    expect(uncovered, 'these keep a deleted person\'s data: add a foreign key to auth.users (CASCADE or SET NULL), or delete them in api/functions/account-deletion.ts and list them here').toEqual([]);

    // And the list doesn't outlive what it describes.
    const seen = new Set(rows.map(r => `${r.table}.${r.column}`));
    expect(Object.keys(HANDLED).filter(c => !seen.has(c))).toEqual([]);
  });

  it('never blocks deleting a user', async () => {
    const { rows } = await db.query(`
      SELECT conrelid::regclass::text AS table FROM pg_constraint
      WHERE contype = 'f' AND confrelid = 'auth.users'::regclass AND confdeltype NOT IN ('c', 'n')`);
    expect(rows).toEqual([]);
  });

  it('keeps the request table to the service role', async () => {
    const { rows } = await db.query(`
      SELECT relrowsecurity AS rls,
        (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS policies,
        has_table_privilege('anon', c.oid, 'SELECT') AS anon,
        has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated
      FROM pg_class c WHERE oid = 'public.account_deletion_requests'::regclass`);
    expect(rows).toEqual([{ rls: true, policies: 0, anon: false, authenticated: false }]);
  });
});
