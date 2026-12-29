// artist_owned_by_email, executed rather than read: it decides which artists get the paid plan for
// free, so it has to say no to everyone but the verified owner with that address.
//
// Loaded into PGlite (Postgres in WebAssembly, no Docker), like buffer-connections-migration.test.ts,
// with a stand-in auth.users and the roles Supabase would have created.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const sql = readFileSync(new URL('../../../supabase/migrations/20261229140000_artist-owned-by-email.sql', import.meta.url), 'utf8');
const db = new PGlite();
const [OWNED, PENDING, OTHERS] = ['1', '2', '3'].map(n => `${n.repeat(8)}-1111-4111-8111-111111111111`);

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE public.artist_profiles (artist_id uuid, user_id uuid, verified_at timestamptz);
    INSERT INTO auth.users VALUES ('${OWNED}', 'Boss@example.com'), ('${OTHERS}', 'someone@example.com');
    INSERT INTO public.artist_profiles VALUES
      ('${OWNED}', '${OWNED}', now()), ('${PENDING}', '${OWNED}', NULL), ('${OTHERS}', '${OTHERS}', now());
  `);
  await db.exec(sql);
  await db.exec(sql); // Re-runnable, as every migration here has to be.
});
afterAll(async () => { await db.close(); });

const owned = async (artist: string, email: string | null) =>
  (await db.query<{ yes: boolean }>('SELECT public.artist_owned_by_email($1, $2) AS yes', [artist, email])).rows[0].yes;

describe('artist_owned_by_email', () => {
  it('says yes for the verified owner, whatever the case of the address', async () => {
    expect(await owned(OWNED, 'boss@EXAMPLE.com')).toBe(true);
  });

  it("says no for a claim that isn't verified, someone else's artist, and no address", async () => {
    expect(await owned(PENDING, 'boss@example.com')).toBe(false);
    expect(await owned(OTHERS, 'boss@example.com')).toBe(false);
    expect(await owned(OWNED, '')).toBe(false);
    expect(await owned(OWNED, null)).toBe(false);
  });

  it('can only be called by the service role', async () => {
    const { rows } = await db.query<Record<string, boolean>>(`SELECT
      has_function_privilege('anon', 'public.artist_owned_by_email(uuid, text)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'public.artist_owned_by_email(uuid, text)', 'EXECUTE') AS signed_in,
      has_function_privilege('service_role', 'public.artist_owned_by_email(uuid, text)', 'EXECUTE') AS service`);
    expect(rows[0]).toEqual({ anon: false, signed_in: false, service: true });
  });
});
