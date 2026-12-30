// The MusicBrainz artist index as a MusicBrainzSource: answers the enrichment's two MusicBrainz
// questions (search an artist by name, look one up by MBID) from `mb_artist_index` in our own
// database instead of musicbrainz.org, in the shapes ws/2 returns, so everything downstream in
// musicbrainz-enrichment.ts runs unchanged. Used while the `mbIndex` flag is on.
//
// The table is built from MusicBrainz's CC0 dump twice a week (scripts/mb-index-refresh.ts); the
// SQL behind both calls, and why it ranks the way it does, is in
// supabase/migrations/20261201160000_mb-artist-index.sql; the search's current definition, and how
// its partial-name match is kept fast, is in 20261230160000_mb-index-search-partial-match.sql.
//
// Measured against live MusicBrainz on 255 searches (2026-12-01): the same artist on every query
// both matched, 8 matched where live found nobody, 0 the other way; the MusicBrainz step went
// from a 2.1s median to 0.64s, nearly all of it now the downstream fetches.

import type { SupabaseClient } from '@supabase/supabase-js';
import { Sentry } from '../lib/sentry';
import { getClient } from './db';
import { checkSentryDedup } from './ratelimit';
import { mbNameKey } from '../shared/mb-name-key';
import type { MusicBrainzArea } from '../search/enrichment';
import type { MusicBrainzSearchHit, MusicBrainzSource } from './musicbrainz-enrichment';

interface SearchRow {
  mbid: string;
  name: string;
  type: string | null;
  disambiguation: string | null;
  area: MusicBrainzArea | null;
  begin_area: MusicBrainzArea | null;
  country: string | null;
  /** 1 for an exact name or alias; word_similarity for a partial match. */
  similarity: number;
}

interface LookupRow {
  links: { type: string; url: string; ended?: true }[];
  area: MusicBrainzArea | null;
  begin_area: MusicBrainzArea | null;
  country: string | null;
  release_titles: string[];
  first_release_year: number | null;
}

function toHit(row: SearchRow): MusicBrainzSearchHit {
  return {
    id: row.mbid,
    name: row.name,
    // ws/2 scores 0–100; the enrichment trusts a hit at 95 and up and suggests from 70.
    score: Math.round(row.similarity * 100),
    type: row.type,
    ...(row.disambiguation ? { disambiguation: row.disambiguation } : {}),
    ...(row.country ? { country: row.country } : {}),
    ...(row.area ? { area: row.area } : {}),
    ...(row.begin_area ? { 'begin-area': row.begin_area } : {}),
  };
}

// A failed read is a failure, never "no such artist": returning null makes the enrichment report
// searchFailed, which is cached only briefly. Reported once an hour, since an outage would
// otherwise send one event per search. `detail` carries what the call was for — the key a search
// looked up, the mbid a lookup read — because a failure that names nothing cannot be profiled:
// the first two mb_index_search statement timeouts (UNSTREAM-WEB-2W) left no key to run
// against the index; the two that did (UNSTREAM-WEB-31) are what made the cause findable.
async function reportFailure(call: string, message: string, detail: Record<string, unknown> = {}): Promise<null> {
  console.error(`[mb-index] ${call} failed: ${message}`, detail);
  if (await checkSentryDedup(`mb-index-failure:${call}`, 60 * 60)) {
    Sentry.captureMessage('MusicBrainz index read failed', {
      level: 'error',
      extra: { call, message, ...detail },
      tags: { source: 'mb-index' },
    });
  }
  return null;
}

/** The index, read through the given client; `indexedMusicBrainz` is the one search uses. */
export function musicBrainzIndexSource(client: () => Pick<SupabaseClient, 'rpc'> | null): MusicBrainzSource {
  return {
    async search(query) {
      const key = mbNameKey(query);
      if (!key) return [];
      const db = client();
      if (!db) return reportFailure('mb_index_search', 'Supabase is not configured');
      const { data, error } = await db.rpc('mb_index_search', { p_key: key });
      if (error) return reportFailure('mb_index_search', error.message, { key });
      return (data as SearchRow[]).map(toHit);
    },

    async lookup(mbid) {
      const db = client();
      if (!db) return reportFailure('mb_index_lookup', 'Supabase is not configured');
      const { data, error } = await db.rpc('mb_index_lookup', { p_mbid: mbid });
      if (error) return reportFailure('mb_index_lookup', error.message, { mbid });
      const row = (data as LookupRow[])[0];
      // The id came from the search a moment ago; a missing row means a refresh removed the
      // artist in between (merged upstream), which is a failed lookup, not an artist with no links.
      if (!row) return null;
      return {
        relations: row.links.map(link => ({ type: link.type, url: { resource: link.url } })),
        country: row.country ?? undefined,
        area: row.area ?? undefined,
        'begin-area': row.begin_area ?? undefined,
        releaseTitles: row.release_titles,
        firstReleaseYear: row.first_release_year,
      };
    },
  };
}

// Lazy, so a test that mocks './db' without getClient can still import this module.
export const indexedMusicBrainz = musicBrainzIndexSource(() => getClient());
