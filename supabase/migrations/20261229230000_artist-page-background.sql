-- A page background beside the accent color (Brandon, 2026-12-29): both are part of the $2 artist
-- plan now, and show only on the artist's own domain (docs/specs/artist-plan-spec.md, "Step 3").
--
-- Same shape as accent_color: a key from the list in api/shared/page-style.ts, checked there on
-- every write and read; NULL follows the visitor's light or dark setting. The table is server-only
-- already (RLS on, no policies, grants revoked), and a new column inherits that.
ALTER TABLE public.artist_page_style
  ADD COLUMN IF NOT EXISTS background_color text
    CHECK (background_color IS NULL OR background_color ~ '^[a-z-]{1,32}$');

COMMENT ON TABLE public.artist_page_style IS
  'The accent and background colors an artist on the plan picked for their pages on their own domain: keys from api/shared/page-style.ts, NULL for the default. Kept when the plan ends. heading_font is unused. Server-only: RLS is enabled with no policies on purpose.';
