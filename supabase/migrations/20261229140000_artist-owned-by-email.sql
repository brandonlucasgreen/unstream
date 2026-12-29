-- Whether an artist page belongs to the account with a given email address, for the artist plan:
-- everything in it is free on the admin's own artists (Brandon, 2026-12-29).
--
-- Asked with the ADMIN_EMAIL setting, so no address is written here. A function because the public
-- pages have to know too (a release page, a custom domain), where nobody is signed in, and because
-- auth.users can't be read through the API. SECURITY DEFINER for that read. Only the service role
-- may call it: anyone else could use it to test which address owns a page.
CREATE OR REPLACE FUNCTION public.artist_owned_by_email(p_artist_id uuid, p_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.artist_profiles p
    JOIN auth.users u ON u.id = p.user_id
    WHERE p.artist_id = p_artist_id
      AND p.verified_at IS NOT NULL
      AND lower(u.email) = lower(p_email)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.artist_owned_by_email(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.artist_owned_by_email(uuid, text) TO service_role;

COMMENT ON FUNCTION public.artist_owned_by_email(uuid, text) IS
  'Whether the account with this email has the verified claim on this artist. Service role only.';
