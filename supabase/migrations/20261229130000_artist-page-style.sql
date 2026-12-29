-- An artist's own look for their pages (docs/specs/artist-plan-spec.md, "Step 3. Custom fonts and
-- colors"; Brandon, 2026-12-29): one accent color and one heading font, each picked from a fixed
-- list, on the artist page and their release pages. Part of the paid artist plan.
--
-- A table of its own rather than columns on `artists`, which anyone may read and every search
-- writes to. The choice outlives the plan: the pages stop using it when the plan ends and use it
-- again if the artist comes back, so nothing here is deleted by billing.
--
-- NULL means Unstream's default. The CHECKs hold the shape of a key only. The lists themselves live
-- in api/shared/page-style.ts, checked on every write and again on every read, so adding or
-- dropping a color needs no migration, and a key that left the list reads as the default.
CREATE TABLE IF NOT EXISTS public.artist_page_style (
  artist_id uuid PRIMARY KEY REFERENCES public.artists(id) ON DELETE CASCADE,
  accent_color text CHECK (accent_color IS NULL OR accent_color ~ '^[a-z-]{1,32}$'),
  heading_font text CHECK (heading_font IS NULL OR heading_font ~ '^[a-z-]{1,32}$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Server-only: read and written by functions and edge functions with the service role, so RLS is on
-- with no policies on purpose, and Supabase's default grants are revoked.
ALTER TABLE public.artist_page_style ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.artist_page_style FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.artist_page_style IS
  'The accent color and heading font an artist on the plan picked for their pages: keys from api/shared/page-style.ts, NULL for the default. Kept when the plan ends. Server-only: RLS is enabled with no policies on purpose.';
