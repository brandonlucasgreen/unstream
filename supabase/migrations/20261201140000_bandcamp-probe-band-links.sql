-- Cache the links in the artist's Bandcamp sidebar alongside each probe.
--
-- Same-name artists now merge only on evidence: a shared link or a shared release title, never
-- the name alone (api/shared/bandcamp-identity.ts, sameArtistByEvidence). The sidebar's links —
-- the artist's own site, Instagram, Facebook — are often the same ones MusicBrainz lists, and
-- for an artist whose MusicBrainz entry has no Bandcamp relation they are what shows the probe's
-- account and MusicBrainz's artist are one person. Never displayed; evidence only.
--
-- The page the probe already fetches carries the sidebar, so this costs no extra request and
-- rides the upsert the probe makes anyway.
--
-- '{}' and NULL mean different things, as with `bio`:
--   '{}' the page was read and lists no links
--   NULL the row was written before this column existed — never checked
-- Accepted rows never expire, so findBandcampArtist re-probes an accepted row with NULL here
-- once, keeping the old row if the re-probe can't answer.
--
-- RLS unchanged: bandcamp_slug_probes is server-only (RLS enabled, no policies).

ALTER TABLE public.bandcamp_slug_probes
  ADD COLUMN IF NOT EXISTS band_links TEXT[];

COMMENT ON COLUMN public.bandcamp_slug_probes.band_links IS
  'Links from the artist''s Bandcamp sidebar, evidence for same-name identity checks. Empty array = checked, none listed; NULL = row predates link caching.';
