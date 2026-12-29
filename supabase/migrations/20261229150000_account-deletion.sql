-- Self-serve account deletion (docs/specs/account-deletion-spec.md).
--
-- 1. account_deletion_requests: the pending request behind the emailed link.
-- 2. Three existing tables whose user column didn't do the right thing when its user is deleted.
--
-- Deleting the auth user is the last step of a deletion, and most tables follow from it by foreign
-- key. account-deletion-schema.test.ts replays every migration and fails if a public table holds a
-- user id or an email and is neither tied to auth.users nor handled by api/functions/account-deletion.ts.

-- ---------------------------------------------------------------------------------------------
-- 1. Pending requests. Same shape as email_change_requests (20261016130000).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_deletion_requests (
  -- One pending request per account: asking again replaces the link.
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  -- The address the link was sent to. If the account's address has changed since, the link is
  -- refused: it proves control of a mailbox that is no longer the account's.
  email text NOT NULL,
  -- SHA-256 of the emailed token (hex). The token itself exists only in the email.
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- Server-only. RLS on with NO policies, deliberately, and Supabase's default table grants revoked:
-- only the functions, with the service role, read or write it.
ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_requests FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.account_deletion_requests IS
  'Pending account deletions, confirmed by an emailed link. token_hash is SHA-256; the token is never stored. Server-only: RLS is enabled with no policies on purpose.';

-- ---------------------------------------------------------------------------------------------
-- 2a. promote_assets: a file still waited for by a post in Buffer outlives its uploader.
--
-- Buffer fetches a post's image on the day it publishes. The rows that say so (the autopost and
-- campaign posts) go with the artist's claim, so the date is written on the upload instead, and
-- the row stays, with nobody on it, until the sweep has deleted the file (purgeRemovedAssets).
-- With ON DELETE CASCADE the row would vanish and the file would stay in the bucket for good.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.promote_assets ADD COLUMN IF NOT EXISTS keep_until timestamptz;
COMMENT ON COLUMN public.promote_assets.keep_until IS
  'Set when the claim or account behind a removed upload is gone: the file is kept until then for posts already in Buffer.';

ALTER TABLE public.promote_assets ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.promote_assets DROP CONSTRAINT IF EXISTS promote_assets_user_id_fkey;
ALTER TABLE public.promote_assets
  ADD CONSTRAINT promote_assets_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------------------------
-- 2b. tip_checkouts.fan_user_id had no foreign key, so a deleted fan's id stayed on it, and the
--     tip webhook would then fail to record a payment naming someone who no longer exists.
--     Like tip_payments: the tip stays, without the person.
-- 2c. verification_requests.user_id: 20260411000000 declares this key, but the table already
--     existed by then (baseline), so it was never created. A claim's evidence goes with the account.
--
-- Both NOT VALID: new rows and deletions are held to the key from now on, while an old row naming
-- a user already deleted by hand can't make this migration fail.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.tip_checkouts DROP CONSTRAINT IF EXISTS tip_checkouts_fan_user_id_fkey;
ALTER TABLE public.tip_checkouts
  ADD CONSTRAINT tip_checkouts_fan_user_id_fkey
  FOREIGN KEY (fan_user_id) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE public.verification_requests DROP CONSTRAINT IF EXISTS verification_requests_user_id_fkey;
ALTER TABLE public.verification_requests
  ADD CONSTRAINT verification_requests_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
