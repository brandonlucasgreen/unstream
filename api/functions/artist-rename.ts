// What a claimed artist may rename themselves to, and which address they may move to.
//
// A claim is proof of one artist: the one whose website carried the link-back. The profile
// editor lets that artist change their name and their page's address, and until the 2026-12-03
// audit it let them change either to anything not already in use as a slug. So one cheap claim
// (a new Bandcamp account is enough) could be renamed to another artist's name, and a claimed
// row is shown first for an exact-name search (stored-artists.ts) with whatever payment links
// its owner typed. The claim proved who they were; the rename let them stop being that.
//
// The rules here:
//   - A name another artist on Unstream already has is refused, as is an address that is, or
//     used to be, another artist's.
//   - Any other real change of name or address still goes through (bands do rename), and the
//     admin is told at once, since a name nobody has searched for yet has no row to collide with.
//   - Fixing how the same name is written ("kidlightbulbs" to "Kid Lightbulbs", an accent,
//     punctuation) is not a rename and is nobody's business.
//
// Not an endpoint: artist-profile.ts calls these.

import type { SupabaseClient } from '@supabase/supabase-js';

/** Letters and digits only, lower-cased, accents folded. */
function nameKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Whether two spellings are the same name written differently. */
export function isSameName(a: string, b: string): boolean {
  const keyA = nameKey(a);
  // A name with no letters or digits at all ("!!!") has no key to compare; only identical text counts.
  if (!keyA) return a.trim() === b.trim();
  return keyA === nameKey(b);
}

export const NAME_TAKEN_ERROR =
  'Another artist on Unstream already uses that name. If it\'s yours too, email support@unstream.stream and we\'ll sort it out.';

/**
 * Does another artist already have this name? Compared the way an exact-name search finds a
 * claimed artist (findClaimedArtistSlugsByExactName): equal ignoring case.
 *
 * Throws when the database can't answer: "couldn't check" must not read as "free".
 */
export async function nameBelongsToAnotherArtist(
  client: SupabaseClient,
  artistId: string,
  newName: string,
): Promise<boolean> {
  // Escape ILIKE's wildcards so the match is equality, ignoring case.
  const exact = newName.trim().replace(/[\\%_]/g, m => `\\${m}`);
  const { data, error } = await client
    .from('artists')
    .select('id')
    .ilike('name', exact)
    .neq('id', artistId)
    .limit(1);
  if (error) throw new Error(`rename name check failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Is this address one another artist used to have? `artist_slug_aliases` keeps a merged or moved
 * artist reachable at their old address, and a live slug always wins over an alias, so taking
 * one would capture every old link and bookmark to that artist.
 *
 * Throws when the database can't answer.
 */
export async function slugIsAnotherArtistsAlias(
  client: SupabaseClient,
  artistId: string,
  newSlug: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('artist_slug_aliases')
    .select('artist_id')
    .eq('alias', newSlug)
    .maybeSingle();
  if (error) throw new Error(`rename alias check failed: ${error.message}`);
  return !!data && (data as { artist_id: string }).artist_id !== artistId;
}
