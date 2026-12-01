import { normalizeAccents } from './artist-slug';

/**
 * The key a name is looked up by in the MusicBrainz artist index (`mb_artist_index.name_key`):
 * accent-folded, lowercase, every run of punctuation or spacing turned into one space. The refresh
 * (scripts/mb-index-rows.ts) stores it and the search (api/functions/musicbrainz-index.ts) looks it
 * up, so both must use this one function.
 *
 * Word boundaries survive on purpose. normalizeForComparison deletes them, and as a lookup key that
 * made "Radio-Head", "TobyFox" and "Pine Grove" the same artist as Radiohead, Toby Fox and
 * Pinegrove, and "Honey Crush" (Orlando) the same as Honeycrush (Brooklyn) — two bands the search
 * deliberately keeps apart. MusicBrainz's own search matches whole words too. Letters and digits
 * of every script are kept, so non-Latin names have a key.
 */
export function mbNameKey(name: string): string {
  return normalizeAccents(name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
