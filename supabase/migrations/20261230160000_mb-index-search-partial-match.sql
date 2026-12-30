-- Stops mb_index_search timing out on partial names (issue #929, UNSTREAM-WEB-31 and -2W).
--
-- With no exact name, the function took every name whose word_similarity to the key passed 0.6.
-- At that bar one shared word is enough: "alex je" matched every Alex, 6,002 rows scattered over
-- 6,174 pages of a 1.1 GB table, and reading those pages took 6.7s of the API's 8s statement
-- timeout. The index itself answered in 0.17s. A higher bar is no fix: at 0.7 "marcc" drops to
-- 0.14s, but "david s" still matches 14,318 rows and takes 17s.
--
-- So the partial match now does what its caller needs, and no more:
--   * Only names containing the key. collectMbSuggestions (api/functions/search-utils.ts) drops
--     every partial match that doesn't contain the query, so the rest were read for nothing.
--     One narrow loss: a query typed without its space ("argentgrub") no longer suggests
--     "The Argent Grub", since this compares names with their spaces and that code doesn't.
--   * At most 500 of them are read, then ranked as before. Past 500 the key is a fragment like
--     "the s" and which five come back is arbitrary, but the time is bounded.
-- Measured on production, mostly uncached: "chris m" 0.57s, "anna ka" 0.28s, "the s" (31,244
-- candidates in the index) 0.93s.
--
-- A one- or two-letter key has to be a whole word of the name: a trigram index can't narrow
-- '%xq%' and would read all 3M rows. The old score for those never reached the caller's bar of 70
-- unless it was a whole word, so nothing is lost.
--
-- Everything up to the partial match is unchanged from 20261201160000_mb-artist-index.sql.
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
-- Plan for the actual key, and never by reading the whole table: with a LIMIT, the planner can
-- otherwise bet on a scan finding 500 matches early, and lose on a rare name.
SET plan_cache_mode = force_custom_plan
SET enable_seqscan = off
AS $$
#variable_conflict use_column
DECLARE
  -- mbNameKey leaves only letters, digits and spaces, so there is no % or _ to escape.
  v_patterns text[] := CASE
    WHEN length(p_key) >= 3 THEN ARRAY['%' || p_key || '%']
    ELSE ARRAY[p_key || ' %', '% ' || p_key, '% ' || p_key || ' %']
  END;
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
    SELECT c.mbid, c.name, c.type, c.disambiguation, c.area, c.begin_area, c.country,
           word_similarity(p_key, c.name_key)
    FROM (
      SELECT * FROM mb_artist_index m
      WHERE m.name_key LIKE ANY (v_patterns)
      LIMIT 500
    ) c
    ORDER BY 8 DESC, jsonb_array_length(c.links) DESC
    LIMIT 5;
END;
$$;

-- CREATE OR REPLACE keeps the original's grants; repeated so this file is safe on its own.
REVOKE EXECUTE ON FUNCTION public.mb_index_search(text) FROM PUBLIC, anon, authenticated;
