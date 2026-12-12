// The Acid Nation catalogue (acidnation_artists), read by search. Written only by
// scripts/acidnation-index-refresh.ts, which talks to Postgres directly.

import { getClient } from './client';

export interface AcidNationArtistRow {
  slug: string;
  name: string;
  name_norm: string;
}

/**
 * Acid Nation artists named exactly this normalized query, or the query plus digits
 * (`acidnation_artist_matches`, migration 20261212120000).
 *
 * Throws when the database doesn't answer, so the search counts Acid Nation as a source that
 * failed rather than one that found nobody. With Supabase unconfigured (dev:fast, tests) there is
 * no catalogue to read, and that is an empty answer.
 */
export async function findAcidNationArtists(queryNorm: string): Promise<AcidNationArtistRow[]> {
  const client = getClient();
  if (!client || !queryNorm) return [];

  const { data, error } = await client.rpc('acidnation_artist_matches', { p_query_norm: queryNorm });
  if (error) throw new Error(`acidnation_artist_matches failed: ${error.message}`);
  return (data ?? []) as AcidNationArtistRow[];
}
