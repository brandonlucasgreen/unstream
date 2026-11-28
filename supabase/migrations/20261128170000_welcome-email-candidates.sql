-- welcome_email_candidates(since): the accounts created since `since`, for the welcome-email job.
--
-- welcome-email.ts runs every 5 minutes and needs the accounts created in the last day. It used to
-- page the whole account list through the Auth admin API (auth.admin.listUsers, 1,000 a page), 288
-- times a day: it read every account to find a handful of new ones, its cost grew with the user
-- count, and every call went through Auth's own small connection pool (10 connections). This reads
-- the same rows from auth.users directly, filtered to the window, through PostgREST.
--
-- It returns only what the job uses: id, email, created_at, email_confirmed_at. The job still
-- applies the 15-minute delay and the confirmed-address rule itself (isDueForWelcome), so the
-- window here is only a narrowing. Soft-deleted accounts are left out, so a deleted account is
-- never welcomed.
--
-- SECURITY DEFINER because auth.users isn't readable by the API roles; search_path pinned (see
-- 20261109192616_pin_function_search_path.sql for why). Execute is revoked from anon and
-- authenticated, since this returns email addresses: only the service-role client may call it.

CREATE OR REPLACE FUNCTION public.welcome_email_candidates(since timestamptz)
RETURNS TABLE (id uuid, email text, created_at timestamptz, email_confirmed_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email::text, u.created_at, u.email_confirmed_at
  FROM auth.users u
  WHERE u.created_at >= since
    AND u.deleted_at IS NULL
  ORDER BY u.created_at;
$$;

REVOKE EXECUTE ON FUNCTION public.welcome_email_candidates(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.welcome_email_candidates(timestamptz) TO service_role;

COMMENT ON FUNCTION public.welcome_email_candidates(timestamptz) IS
  'Accounts created since `since`, for the welcome-email job. Service role only: returns email addresses.';
