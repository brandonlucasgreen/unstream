---
description: Add a migration without editing history or poisoning production
argument-hint: <what-the-migration-does>
---
Add a **new** file under `supabase/migrations/` with a later timestamp; never edit an existing migration. The change is: $ARGUMENTS.

Include:
- `IF NOT EXISTS` / `DROP ... IF EXISTS` guards where the statement allows them, and comments explaining the change.
- RLS policies for any new table or column; server-only tables enable RLS with **no** policies and a comment saying that is deliberate.
- For SQL functions: `SET search_path = public, pg_temp`, and revoke execute from `PUBLIC, anon, authenticated`.
- A dry run with `npm run migrate:dry-run`; it does not validate SQL, so replay the migration against a throwaway `supabase/postgres` container if it is non-trivial.

Do not apply the migration to production from this branch. Merge promptly and check `supabase-migrate.yml` went green.
