-- The Acid Nation artist catalogue: one row per artist page Acid Nation lists in its sitemap
-- (https://acidnation.com/sitemap/artists/0..4, 4,095 artists on 2026-12-12), written weekly by
-- scripts/acidnation-index-refresh.ts (.github/workflows/acidnation-index-refresh.yml).
--
-- Acid Nation has no search endpoint to ask (`/search` is a 404 and Discover is a client-side
-- shell), so search reads this table instead (searchAcidNation in api/functions/search-sources.ts).
-- Until the first refresh loads it, search simply finds nobody on Acid Nation.
--
-- Rebuildable from the sitemap in one run, like mb_artist_index.

CREATE TABLE IF NOT EXISTS acidnation_artists (
  slug        text PRIMARY KEY,        -- as the sitemap gives it, case kept: /artist/<slug>
  name        text NOT NULL,           -- the artist page's og:title
  name_norm   text NOT NULL,           -- normalizeForComparison(name): lowercase a-z0-9 only
  lastmod     date,                    -- the sitemap's <lastmod>: a changed one re-reads the page
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS acidnation_artists_name_norm ON acidnation_artists (name_norm);

-- Server-only: read by search and written by the refresh, both as the service role. RLS on with
-- no policies is deliberate, and Supabase's default grants are revoked too, so anon and
-- authenticated get nothing.
ALTER TABLE acidnation_artists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.acidnation_artists FROM PUBLIC, anon, authenticated;

-- The artists whose name is the query, or the query followed by digits ("Artist2"), for a
-- normalized query. Stricter than the rule the other name-only platforms use, which also takes a
-- name the query starts with: an Acid Nation hit can make a card of its own (CURATED_PLATFORMS),
-- and under that rule "Big Thief" would make a card for an artist called "Big". The caller
-- checks the same rule again.
--
-- name_norm holds only a-z and 0-9, so concatenating the query into a LIKE pattern can't
-- introduce a wildcard. At ~4k rows this is a sub-millisecond scan.
CREATE OR REPLACE FUNCTION public.acidnation_artist_matches(p_query_norm text)
RETURNS TABLE (slug text, name text, name_norm text)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT a.slug, a.name, a.name_norm
  FROM acidnation_artists a
  WHERE p_query_norm <> ''
    AND (
      a.name_norm = p_query_norm
      OR (a.name_norm LIKE p_query_norm || '%'
          AND substring(a.name_norm FROM length(p_query_norm) + 1) ~ '^[0-9]+$')
    )
  ORDER BY a.name_norm = p_query_norm DESC, a.name_norm
  LIMIT 10;
$$;

-- Supabase grants EXECUTE on new functions to anon and authenticated directly, so a PUBLIC
-- revoke alone would leave this callable at /rest/v1/rpc (root CLAUDE.md, "Security practices").
REVOKE EXECUTE ON FUNCTION public.acidnation_artist_matches(text) FROM PUBLIC, anon, authenticated;
