-- The MusicBrainz artist index: one row per MusicBrainz artist, holding only what the search's
-- MusicBrainz enrichment reads, built from MusicBrainz's CC0 core dump by
-- scripts/mb-index-refresh.ts (.github/workflows/mb-index-refresh.yml). With the `mbIndex` flag
-- on, a search reads an artist here instead of calling musicbrainz.org, which costs a 1.1s
-- rate-limit gap per request and answered about a third of requests with 503 in November 2026.
--
-- Size, measured on the 2026-11-28 dump: 3.05M artists, about 1.4 GB with indexes plus 136 MB for
-- the trigram index. Each refresh writes only the artists whose row changed (5,709 between the
-- 11-25 and 11-28 dumps), so the disk IO a refresh costs is small next to a day of searches.
--
-- Rebuildable from any dump, so db-backup.yml leaves its rows out of the nightly R2 backup.

CREATE TABLE IF NOT EXISTS mb_artist_index (
  mbid               uuid NOT NULL,
  name               text NOT NULL,
  sort_name          text NOT NULL,
  disambiguation     text,
  type               text,             -- Person, Group, Orchestra, Choir, Character, Other
  name_key           text NOT NULL,    -- mbNameKey(name): folded, lowercase, words kept
  alias_keys         text[] NOT NULL DEFAULT '{}',
  area               jsonb,            -- MusicBrainzArea shape, as ws/2 returns it
  begin_area         jsonb,
  country            text,             -- ISO 3166-1, walked up from area like ws/2's `country`
  first_release_year smallint,         -- earliest release of any release group credited to them
  links              jsonb NOT NULL DEFAULT '[]',  -- [{type, url, ended?}], only the types we read
  release_titles     text[] NOT NULL DEFAULT '{}', -- release-group titles, at most 100: identity evidence
  row_hash           bigint NOT NULL,  -- lets a refresh skip unchanged artists (64 bits of sha256)
  updated_at         timestamptz NOT NULL DEFAULT now(),
  -- row_hash rides along in the key's index so a refresh reads every (mbid, row_hash) by an
  -- index-only scan, rather than a scan of the whole 1.4 GB table that would push everything
  -- else out of the instance's 1 GB of memory twice a week.
  CONSTRAINT mb_artist_index_pkey PRIMARY KEY (mbid) INCLUDE (row_hash)
);

CREATE INDEX IF NOT EXISTS mb_artist_index_name_key ON mb_artist_index (name_key);
CREATE INDEX IF NOT EXISTS mb_artist_index_alias_keys ON mb_artist_index USING gin (alias_keys);
-- Partial names: ws/2's phrase search finds "The Argent Grub" for "argent grub". pg_trgm is
-- already installed (20260729071000_artist-name-trgm.sql), in public.
CREATE INDEX IF NOT EXISTS mb_artist_index_name_key_trgm ON mb_artist_index USING gin (name_key gin_trgm_ops);

-- Server-only: read by the search functions and written by the refresh, both as the service role.
-- RLS on with no policies is deliberate, so anon and authenticated get nothing.
ALTER TABLE mb_artist_index ENABLE ROW LEVEL SECURITY;

-- The artists a search key names, best first, in the shape of ws/2's search hits.
--
-- The artist's own name, then an alias. Among several with one name, the better-documented first:
-- a stand-in for MusicBrainz's Lucene ranking, which nobody outside MusicBrainz can reproduce.
-- Only with no exact name, names containing the query's words, scored by word_similarity: with an
-- exact name, adding near names gave 26 junk suggestions ("Reckless - Tribute to Bryan Adams")
-- for the 9 useful ones ws/2 had, and each suggestion costs the search a probe.
--
-- An empty table raises rather than answering "no such artist": the caller caches a clean miss for
-- a day, and a table that hasn't been loaded yet is not evidence that an artist doesn't exist.
CREATE OR REPLACE FUNCTION public.mb_index_search(p_key text)
RETURNS TABLE (
  mbid uuid,
  name text,
  type text,
  disambiguation text,
  area jsonb,
  begin_area jsonb,
  country text,
  similarity real
)
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM mb_artist_index) THEN
    RAISE EXCEPTION 'mb_artist_index is empty';
  END IF;

  RETURN QUERY
    SELECT m.mbid, m.name, m.type, m.disambiguation, m.area, m.begin_area, m.country, 1::real
    FROM mb_artist_index m
    WHERE m.name_key = p_key OR m.alias_keys @> ARRAY[p_key]
    ORDER BY m.name_key = p_key DESC,
             COALESCE(m.type IN ('Person', 'Group', 'Orchestra', 'Choir'), false) DESC,
             jsonb_array_length(m.links) DESC,
             m.first_release_year IS NOT NULL DESC
    LIMIT 5;
  IF FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT m.mbid, m.name, m.type, m.disambiguation, m.area, m.begin_area, m.country,
           word_similarity(p_key, m.name_key)
    FROM mb_artist_index m
    WHERE p_key <% m.name_key
    ORDER BY 8 DESC, jsonb_array_length(m.links) DESC
    LIMIT 5;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mb_index_search(text) FROM PUBLIC, anon, authenticated;

-- One artist's details, in the shape of a ws/2 lookup with inc=url-rels+release-groups.
CREATE OR REPLACE FUNCTION public.mb_index_lookup(p_mbid uuid)
RETURNS TABLE (
  links jsonb,
  area jsonb,
  begin_area jsonb,
  country text,
  release_titles text[],
  first_release_year smallint
)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT m.links, m.area, m.begin_area, m.country, m.release_titles, m.first_release_year
  FROM mb_artist_index m
  WHERE m.mbid = p_mbid;
$$;

REVOKE EXECUTE ON FUNCTION public.mb_index_lookup(uuid) FROM PUBLIC, anon, authenticated;
