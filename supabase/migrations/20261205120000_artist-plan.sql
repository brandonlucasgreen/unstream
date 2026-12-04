-- The artist plan (docs/specs/artist-plan-spec.md; Brandon, 2026-12-04): $8 a month or $80 a year
-- for fan management, tracked links and all-time analytics, on Unstream's own Stripe account.
--
-- Four server-only tables. Every reader and writer is a function using the service role, so each
-- has RLS on with no policies and Supabase's default grants revoked (supabase/CLAUDE.md).

-- ---------------------------------------------------------------------------------------------
-- The subscription, mirrored from Stripe by api/functions/artist-plan-webhook.ts.
--
-- One row per artist and Stripe mode, like tip accounts: `npm run dev` writes to production with
-- a test key, so test and live rows must never be read for each other. The webhook always writes
-- the subscription's current state as Stripe reports it, re-read at the time of the event, so an
-- old event delivered late can't move a row backwards.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.artist_plan_subscriptions (
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  livemode boolean NOT NULL,
  -- Who started it: the verified owner at the time. Billing mail goes to Stripe's customer.
  user_id uuid NOT NULL,
  stripe_customer_id text NOT NULL,
  stripe_subscription_id text,
  -- Stripe's subscription status: active, trialing, past_due, canceled, unpaid, incomplete,
  -- incomplete_expired, paused. 'none' until the first subscription exists.
  status text NOT NULL DEFAULT 'none',
  billing_interval text CHECK (billing_interval IS NULL OR billing_interval IN ('month', 'year')),
  current_period_end timestamptz,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (artist_id, livemode)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_artist_plan_subscriptions_subscription
  ON public.artist_plan_subscriptions (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

ALTER TABLE public.artist_plan_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.artist_plan_subscriptions FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.artist_plan_subscriptions IS
  'Each artist''s artist-plan subscription, mirrored from Stripe. Server-only: RLS is enabled with no policies on purpose.';

-- ---------------------------------------------------------------------------------------------
-- Tracked links: the artist page's address with ?l=<code>. Visits and store clicks are counted in
-- artist_analytics as `link:<code>` and `link_click:<code>`, like every other artist metric, so a
-- tracked link stores no visitor at all.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tracked_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[a-z0-9-]{1,32}$'),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Archived links stop counting and leave the list; their counts stay in artist_analytics.
  archived_at timestamptz,
  UNIQUE (artist_id, code)
);

CREATE INDEX IF NOT EXISTS idx_tracked_links_artist ON public.tracked_links (artist_id, created_at DESC);

ALTER TABLE public.tracked_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracked_links FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.tracked_links IS
  'An artist''s named tracked links (?l=code on their page). Counts live in artist_analytics. Server-only: RLS is enabled with no policies on purpose.';

-- ---------------------------------------------------------------------------------------------
-- The fan list: addresses a fan typed into that artist's own form and confirmed by email.
--
-- Never filled from saves or any other data: a fan is on an artist's list only because they
-- joined it there (spec, "Rules that are decided"). Tokens are stored as SHA-256 hashes; the
-- emails carry the token itself.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fan_list_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE CASCADE,
  -- Lower-cased and trimmed by the function that writes it.
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  -- Where they joined: the artist page, or a release page (release_id set).
  source text NOT NULL DEFAULT 'artist_page' CHECK (source IN ('artist_page', 'release_page')),
  release_id uuid REFERENCES public.releases(id) ON DELETE SET NULL,
  confirm_token_hash text,
  unsubscribe_token_hash text NOT NULL,
  -- When the last confirmation email went, so a form can't be used to send one every second.
  confirm_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  UNIQUE (artist_id, email)
);

CREATE INDEX IF NOT EXISTS idx_fan_list_members_artist_status
  ON public.fan_list_members (artist_id, status, confirmed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fan_list_members_confirm_token
  ON public.fan_list_members (confirm_token_hash) WHERE confirm_token_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_fan_list_members_unsubscribe_token
  ON public.fan_list_members (unsubscribe_token_hash);

ALTER TABLE public.fan_list_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fan_list_members FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.fan_list_members IS
  'Fans who joined an artist''s list through that artist''s own form, double opt-in. Server-only: RLS is enabled with no policies on purpose.';

-- ---------------------------------------------------------------------------------------------
-- Custom domains: an artist's own hostname (music.yourband.com) serving their Unstream page,
-- through Cloudflare for SaaS custom hostnames (api/functions/cloudflare-saas.ts). One per artist.
--
-- `status` mirrors Cloudflare's hostname status and `ssl_status` its certificate status; the domain
-- serves only when both are 'active' and the artist is on the plan. `plan_ended_at` is set by the
-- daily sweep when it first sees the plan gone, and the hostname is removed from Cloudflare a grace
-- period after that (custom-domain-sweep.ts).
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.artist_custom_domains (
  artist_id uuid PRIMARY KEY REFERENCES public.artists(id) ON DELETE CASCADE,
  hostname text NOT NULL CHECK (hostname = lower(hostname) AND char_length(hostname) BETWEEN 4 AND 253),
  user_id uuid NOT NULL,
  cloudflare_hostname_id text,
  status text NOT NULL DEFAULT 'pending',
  ssl_status text,
  -- Cloudflare's own words when activation fails, shown to the artist as they are.
  verification_errors text[],
  plan_ended_at timestamptz,
  -- The artist's choice to drop Unstream's header, footer and name from the pages on their domain,
  -- so it can stand as their own website. Off by default.
  hide_branding boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hostname)
);

ALTER TABLE public.artist_custom_domains ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.artist_custom_domains FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.artist_custom_domains IS
  'Each artist''s custom domain, registered as a Cloudflare for SaaS custom hostname. Server-only: RLS is enabled with no policies on purpose.';
