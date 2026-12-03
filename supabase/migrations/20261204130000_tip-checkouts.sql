-- Every tip checkout Unstream starts, so the webhook records only those (2026-12-03 audit).
--
-- A tip is a direct charge on the artist's own Stripe account, and the webhook used to record
-- any paid Checkout Session on a connected account whose metadata said it was an Unstream tip.
-- But an artist can create sessions on their own account with whatever metadata they like, so
-- by paying themselves they could add tips to their totals and goal progress, or put a "tip" in
-- any fan's Tip History and mark that fan a supporter. No money moved through Unstream, but the
-- records were theirs to write.
--
-- Now tips-checkout.ts writes a row here for each session it creates, with the figures it
-- computed, and tips-webhook.ts records a payment only for a session it finds here, taking the
-- artist, amounts, goal and fan from this row and never from the session's metadata.

CREATE TABLE IF NOT EXISTS public.tip_checkouts (
  stripe_session_id text PRIMARY KEY,
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  -- The connected account the session was created on, and the Stripe mode it was created in.
  stripe_account_id text NOT NULL,
  livemode boolean NOT NULL,
  -- What reaches the artist, what the fan is charged, and Unstream's fee, as computed at checkout.
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  gross_cents integer NOT NULL CHECK (gross_cents >= amount_cents),
  application_fee_cents integer NOT NULL CHECK (application_fee_cents >= 0),
  goal_id uuid REFERENCES public.artist_goals(id) ON DELETE SET NULL,
  -- The signed-in fan who started it, if any.
  fan_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Server-only. RLS on with no policies, and Supabase's default table grants revoked
-- (supabase/CLAUDE.md): only the functions, with the service role, read or write it.
ALTER TABLE public.tip_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tip_checkouts FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.tip_checkouts IS
  'Each tip Checkout Session Unstream created, with the figures it computed. The webhook records only these. Server-only: RLS is enabled with no policies on purpose.';
