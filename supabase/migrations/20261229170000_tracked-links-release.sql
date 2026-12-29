-- Tracked links to a release page, not only the artist page (Brandon, 2026-12-29).
--
-- NULL means the link goes to the artist page, as every link made before this does. A release that
-- is deleted (or merged into another by dedup) sets it back to NULL: its old address already sends
-- people to the artist page, where the link's code still counts.
ALTER TABLE public.tracked_links
  ADD COLUMN IF NOT EXISTS release_id uuid REFERENCES public.releases(id) ON DELETE SET NULL;

-- Postgres looks here for links to clear whenever a release is deleted.
CREATE INDEX IF NOT EXISTS idx_tracked_links_release
  ON public.tracked_links (release_id) WHERE release_id IS NOT NULL;

COMMENT ON COLUMN public.tracked_links.release_id IS
  'The release page the link goes to; NULL for the artist page. The function that writes it checks the release is this artist''s.';

COMMENT ON TABLE public.tracked_links IS
  'An artist''s named tracked links (?l=code on their page or a release page). Counts live in artist_analytics. Server-only: RLS is enabled with no policies on purpose.';
