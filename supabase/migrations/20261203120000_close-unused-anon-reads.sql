-- Close what the public (anon) key could still read or hold that nothing uses.
--
-- Found by the security audit of 2026-12-03, and confirmed against production's pg_policies and
-- table ACLs the same day. No client talks to PostgREST: the web app, the Apple app and the
-- extension only ever call /auth/v1 with the anon key, and every table read in api/functions/
-- and api/edge/ uses the service role, which bypasses RLS. So each policy below was open to
-- anyone holding the anon key (it ships in the extension and the web bundle) and served nobody.
--
-- Four things, in order:
--   1. Hidden releases were readable.
--   2. A claimant could read the admin's notes on their own claim.
--   3. The merge overrides, admin notes included, were readable.
--   4. Server-only tables still held Supabase's default table grants, and nine functions pinned
--      `search_path = public` without `pg_temp` last.
--
-- Nothing here changes what the site shows: the service role is untouched.

-- ── 1. Hidden releases ───────────────────────────────────────────────────────────────────────
-- `is_hidden` is what an artist sets with "This shouldn't be on my page" and what an admin sets
-- on a release catalogued under the wrong artist, and every server read filters on it so that a
-- hidden release looks like one that was never catalogued (release-detail.ts says so). The read
-- policies were `USING (true)`, so /rest/v1/releases?is_hidden=eq.true listed every one of them,
-- with their store links. The catalogue stays public, as artists and artist_links are; a hidden
-- release, and its sources and offers, no longer is.
DROP POLICY IF EXISTS "Public read access" ON public.releases;
CREATE POLICY "Public read access" ON public.releases
  FOR SELECT USING (NOT is_hidden);

DROP POLICY IF EXISTS "Public read access" ON public.release_sources;
CREATE POLICY "Public read access" ON public.release_sources
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.releases r
      WHERE r.id = release_sources.release_id AND NOT r.is_hidden
    )
  );

DROP POLICY IF EXISTS "Public read access" ON public.release_offers;
CREATE POLICY "Public read access" ON public.release_offers
  FOR SELECT USING (
    EXISTS (
      SELECT 1
      FROM public.release_sources s
      JOIN public.releases r ON r.id = s.release_id
      WHERE s.id = release_offers.release_source_id AND NOT r.is_hidden
    )
  );

-- ── 2. verification_requests ─────────────────────────────────────────────────────────────────
-- RLS is row-level, so the owner-read policy handed a claimant every column of their own claim,
-- `reviewer_notes` (what the admin wrote while deciding) and `ownership_verified_by` (the
-- admin's user id) included. The API never returns either to a claimant, and no client reads
-- this table directly, so the policy goes. With no policy left the table is server-only: RLS
-- stays on and denies everything, and that is deliberate.
DROP POLICY IF EXISTS "Users can read own verification requests" ON public.verification_requests;

COMMENT ON TABLE public.verification_requests IS
  'Manual-review artist claims. Holds an email address, a free-text message and the admin''s review notes. Server-only: RLS is enabled with no policies on purpose, so only the service role reads or writes it.';

-- ── 3. artist_merge_overrides ────────────────────────────────────────────────────────────────
-- The read policy was kept in 20260808160000 as harmless, but the rows carry the admin's
-- free-text `notes` beside each merge rule, and its one stated reader (functions using the anon
-- key) stopped existing long ago. Server-only from here, like the suppression list beside it.
DROP POLICY IF EXISTS "Allow public read access" ON public.artist_merge_overrides;

COMMENT ON TABLE public.artist_merge_overrides IS
  'Manual merge rules for search disambiguation, with the admin''s notes. Server-only: RLS is enabled with no policies on purpose, so only the service role reads or writes it.';

-- ── 4a. Table grants ─────────────────────────────────────────────────────────────────────────
-- Supabase's default privileges give anon and authenticated ALL on every new table, so RLS was
-- the only thing between the anon key and these rows: one permissive policy added by mistake, or
-- RLS switched off on one table, and Subsonic credentials, Stripe account ids or email addresses
-- would be readable at once. 20260808160000 states the rule ("new tables holding anything
-- private want the same two lines") and tables since 20261027160000 follow it; these are the
-- ones created in between, plus the write and TRUNCATE grants left on the readable ones.
--
-- to_regclass guards each name, so the migration also runs on a database that lacks a table.
DO $$
DECLARE
  t text;
BEGIN
  -- Server-only: no policy, so no grant either.
  FOREACH t IN ARRAY ARRAY[
    'verification_requests', 'artist_merge_overrides',
    'bandcamp_connections', 'email_change_requests', 'email_log',
    'artist_tip_accounts', 'tip_payments', 'support_entries', 'artist_goals',
    'app_events', 'app_events_daily', 'bandcamp_slug_probes', 'platform_link_suppressions',
    'release_catalog_state', 'artist_slug_aliases', 'artist_duplicate_dismissals',
    'mb_artist_index'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    END IF;
  END LOOP;

  -- Public catalogue: readable through the policies above and the ones on artists and
  -- artist_links, and nothing more.
  FOREACH t IN ARRAY ARRAY[
    'artists', 'artist_links', 'releases', 'release_sources', 'release_offers'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
      EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    END IF;
  END LOOP;

  -- Owner-read: a signed-in person's own rows (each policy is auth.uid() = user_id, or for
  -- artist_analytics a verified claim on the artist). anon has no rows to read, so no grant.
  FOREACH t IN ARRAY ARRAY[
    'artist_profiles', 'artist_analytics', 'saved_artists', 'usernames', 'release_feed_tokens',
    'notification_preferences', 'collection_items', 'listening_signals'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
      EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    END IF;
  END LOOP;
END;
$$;

-- ── 4b. search_path, with pg_temp last ───────────────────────────────────────────────────────
-- These nine set `search_path = public`. With pg_temp unnamed Postgres still searches it, and
-- searches it FIRST for tables, so a temporary table named like a real one would be read in its
-- place; three of the nine are SECURITY DEFINER. Naming pg_temp last is the form
-- 20261109192616 gave the others. None is callable by anon or authenticated, and PostgREST
-- offers no way to make a temporary table, so this closes a gap nobody could reach.
--
-- As that migration says: CREATE OR REPLACE FUNCTION drops this again unless the new definition
-- carries its own SET search_path.
DO $$
DECLARE
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.increment_analytics(uuid,date,text)',
    'public.increment_analytics_batch(uuid[],date,text)',
    'public.get_artist_analytics(uuid,date)',
    'public.replace_artist_links(uuid,jsonb,integer[])',
    'public.set_release_display_order(uuid,uuid[])',
    'public.get_goal_progress(uuid[],boolean)',
    'public.get_artist_tip_totals(uuid,boolean,timestamptz)',
    'public.stale_catalog_candidates(integer,integer,text[])',
    'public.save_release_campaign(uuid,date,text[],jsonb)'
  ]
  LOOP
    IF to_regprocedure(sig) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', sig);
    END IF;
  END LOOP;
END;
$$;
