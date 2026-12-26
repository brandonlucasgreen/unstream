-- Migration: release licenses
--
-- What a release may be used for ("All rights reserved", "CC BY-NC 4.0"), as each platform states
-- it. Codes and how they combine: api/shared/license.ts.
--
-- Per source, not per release, because platforms can disagree about one record. The page shows
-- the strictest claim, worked out on read, so a source that is moved or merged away takes its
-- claim with it. NULL means "we don't know", never "all rights reserved".
--
-- Every column is nullable and added with IF NOT EXISTS. No new policies: both tables are written
-- only by the service role, and their existing row policies cover a new column.

ALTER TABLE public.release_sources ADD COLUMN IF NOT EXISTS license TEXT
  CHECK (license ~ '^(all-rights-reserved|cc0-1\.0|mixed|cc-by(-nc)?(-nd|-sa)?-[1-4]\.[0-9])$');

-- Separate from detail_checked_at: nearly every page was read for prices before licenses were
-- kept, and artists nobody follows are never re-read. NULL here is the backfill's queue
-- (api/functions/license-backfill-background.ts).
ALTER TABLE public.release_sources ADD COLUMN IF NOT EXISTS license_checked_at TIMESTAMPTZ;

-- The artist's own answer, from Manage Releases. It overrides every source. Ingest never writes it.
ALTER TABLE public.releases ADD COLUMN IF NOT EXISTS license TEXT
  CHECK (license ~ '^(all-rights-reserved|cc0-1\.0|mixed|cc-by(-nc)?(-nd|-sa)?-[1-4]\.[0-9])$');

COMMENT ON COLUMN public.release_sources.license IS
  'License this platform states for the release (codes in api/shared/license.ts). NULL means unknown.';
COMMENT ON COLUMN public.release_sources.license_checked_at IS
  'When this source was last read for a license. NULL means never, which is the backfill queue.';
COMMENT ON COLUMN public.releases.license IS
  'License chosen by the verified artist, overriding the sources. NULL means they have not chosen.';
