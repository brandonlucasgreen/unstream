-- Migration: image credits and alt text
--
-- Whoever made an image Unstream posts or shows gets credited (Brandon, 2026-12-01). Each of the
-- three image sources Promote uses gets a credit line the artist writes, used as {credit} in
-- autopost and campaign templates (api/shared/autopost-templates.ts) and shown beside the image
-- on the release and artist pages:
--
--   - an upload in the asset library: promote_assets.credit, plus its own alt text
--   - a release's cover: releases.artwork_credit
--   - the artist's photo: artist_profiles.image_credit
--
-- A credit is one free-text line ("Photo by Jane Doe", "Cover art by X, design by Y"), printed
-- as written, and only ever what the artist wrote. 120 characters is room for two or three
-- names and keeps a post inside Bluesky's 300; the sweep drops the credit before it lets one
-- push a post over a network's limit.
--
-- Every column here is nullable and added with IF NOT EXISTS. None needs a policy of its own:
-- promote_assets is server-only (RLS on, no policies), releases are written only by the service
-- role, and artist_profiles' existing per-row policies cover a new column.

-- ---------------------------------------------------------------------------------------------
-- promote_assets: the uploader's credit and alt text
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.promote_assets ADD COLUMN IF NOT EXISTS credit TEXT
  CHECK (credit IS NULL OR char_length(credit) <= 120);

-- Sent to Buffer as the image's alt text. Without it the sweep writes a generic description
-- (imageAltText in api/functions/autopost-channel-post.ts), which says nothing about an upload.
-- 1,000 is the shortest network limit Buffer posts to.
ALTER TABLE public.promote_assets ADD COLUMN IF NOT EXISTS alt_text TEXT
  CHECK (alt_text IS NULL OR char_length(alt_text) <= 1000);

COMMENT ON COLUMN public.promote_assets.credit IS
  'Who made this image, as one line the artist wrote ("Photo by Jane Doe"). {credit} in posts that use it.';
COMMENT ON COLUMN public.promote_assets.alt_text IS
  'Alt text the artist wrote for this image, sent to Buffer with every post that uses it.';

-- ---------------------------------------------------------------------------------------------
-- releases: the cover's credit
-- ---------------------------------------------------------------------------------------------

-- Written only by the verified artist on Manage Releases, and added to curated_fields when they
-- do. Never filled from a release's own credits (on Bandcamp, say): only the artist knows which
-- line of those, if any, is the cover's, and a wrong credit is worse than none.
ALTER TABLE public.releases ADD COLUMN IF NOT EXISTS artwork_credit TEXT
  CHECK (artwork_credit IS NULL OR char_length(artwork_credit) <= 120);

COMMENT ON COLUMN public.releases.artwork_credit IS
  'Who made this release''s cover, as one line the artist wrote. {credit} in posts using the cover, and shown under it on the release page. Written only by the verified artist.';

-- ---------------------------------------------------------------------------------------------
-- artist_profiles: the artist photo's credit
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.artist_profiles ADD COLUMN IF NOT EXISTS image_credit TEXT
  CHECK (image_credit IS NULL OR char_length(image_credit) <= 120);

COMMENT ON COLUMN public.artist_profiles.image_credit IS
  'Who took the artist''s photo, as one line the artist wrote. {credit} in posts that use the photo, and shown under it on the artist page.';
