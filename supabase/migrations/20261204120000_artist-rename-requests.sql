-- A claimed artist's change of name or page address waits for an admin (Brandon, 2026-12-03).
--
-- A claim proves one artist: the one whose site carried the link-back. Until the 2026-12-03 audit
-- the profile editor let that artist become any other: a claimed row is shown first for an
-- exact-name search, with whatever payment links its owner typed, so one cheap claim renamed to a
-- well-known name was that name's first result. The audit refused names another artist already
-- had and pushed every other rename to the admin after it had happened; now nothing changes
-- until the admin approves (api/functions/artist-rename.ts). Writing the same name differently
-- (case, accents, punctuation) is not a rename and still applies at once.
--
-- One row per request, kept after it is decided, so the admin can see what an artist was before.

CREATE TABLE IF NOT EXISTS public.artist_rename_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  -- Who asked, and where to tell them the outcome: the account's address when they asked.
  user_id uuid NOT NULL,
  email text NOT NULL,
  -- What the artist was when they asked, for the reviewer.
  from_name text NOT NULL,
  from_slug text NOT NULL,
  -- What they asked to become. Either may be null (only one of the two changes), not both.
  to_name text CHECK (to_name IS NULL OR char_length(to_name) BETWEEN 1 AND 100),
  to_slug text CHECK (to_slug IS NULL OR to_slug ~ '^[a-z0-9-]{2,100}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  reviewer_notes text CHECK (reviewer_notes IS NULL OR char_length(reviewer_notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CONSTRAINT artist_rename_requests_changes_something CHECK (to_name IS NOT NULL OR to_slug IS NOT NULL)
);

-- At most one request waiting per artist: a second save while one waits updates it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_artist_rename_requests_one_pending
  ON public.artist_rename_requests (artist_id)
  WHERE status = 'pending';

-- The admin's list: what is waiting, then what was decided lately.
CREATE INDEX IF NOT EXISTS idx_artist_rename_requests_status_created
  ON public.artist_rename_requests (status, created_at DESC);

-- Server-only. RLS on with no policies, and Supabase's default table grants revoked
-- (supabase/CLAUDE.md): every reader and writer is a function using the service role.
ALTER TABLE public.artist_rename_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.artist_rename_requests FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.artist_rename_requests IS
  'A claimed artist''s request to change name or page address, applied only once an admin approves. Server-only: RLS is enabled with no policies on purpose.';
