-- An artist's own logo, shown in place of their name on their artist page (Brandon, 2026-12-29). It
-- replaces the heading font, dropped the same day. Part of the paid artist plan, and kept when the
-- plan ends, like the accent color in the same row.
--
-- logo_url is its public address and logo_key its key in the uploads bucket, which deleting it needs
-- (api/functions/page-logo.ts). The size is stored so pages can hold its place while it loads.
-- All four are set together or not at all.
--
-- The table is already server-only (20261229130000: RLS on with no policies, default grants
-- revoked), which covers new columns too.
ALTER TABLE public.artist_page_style
  ADD COLUMN IF NOT EXISTS logo_url text,
  ADD COLUMN IF NOT EXISTS logo_key text,
  ADD COLUMN IF NOT EXISTS logo_width integer,
  ADD COLUMN IF NOT EXISTS logo_height integer;

ALTER TABLE public.artist_page_style DROP CONSTRAINT IF EXISTS artist_page_style_logo_whole;
ALTER TABLE public.artist_page_style ADD CONSTRAINT artist_page_style_logo_whole CHECK (
  (logo_url IS NULL AND logo_key IS NULL AND logo_width IS NULL AND logo_height IS NULL)
  OR (logo_url IS NOT NULL AND logo_key IS NOT NULL AND logo_width > 0 AND logo_height > 0
      AND logo_width IS NOT NULL AND logo_height IS NOT NULL)
);

-- heading_font stays for now, unread: the code this replaces still selects it by name, and goes on
-- serving for a few minutes after this runs. A later migration can drop it.
COMMENT ON COLUMN public.artist_page_style.heading_font IS
  'Unused since 2026-12-29, when heading fonts were removed. Safe to drop once that deploy is out.';
COMMENT ON TABLE public.artist_page_style IS
  'The accent color (a key from api/shared/page-style.ts, NULL for the default) and logo an artist on the plan picked for their pages. Kept when the plan ends. Server-only: RLS is enabled with no policies on purpose.';
