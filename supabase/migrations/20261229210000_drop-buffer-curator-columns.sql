-- Drop the two columns curator posts left on buffer_connections.
--
-- Curator posts were removed on 2026-12-29 (#916, docs/specs/curator-posts-spec.md). They kept the
-- chosen Buffer organization and channels here, one choice per user. Release autopost keeps its own
-- per artist, in release_autopost_settings, and never read these.
--
-- The site stopped writing both in #920, which was live before this was written. The order matters:
-- a migration can apply before a site build finishes, and connecting Buffer fails if the live code
-- names a column that is gone.

ALTER TABLE public.buffer_connections
  DROP COLUMN IF EXISTS organization_id,
  DROP COLUMN IF EXISTS selected_channel_ids;
