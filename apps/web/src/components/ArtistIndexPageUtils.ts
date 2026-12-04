/** One artist as `/api/artist-directory` lists them. */
export interface DirectoryArtist {
  slug: string;
  name: string;
  imageUrl: string | null;
}

export interface LetterGroup {
  letter: string;
  artists: DirectoryArtist[];
}

/**
 * A name or query reduced to what a person would type to find it: lower case, accents and
 * punctuation dropped, and runs of spaces made one, so "Björk", "bjork" and "BJÖRK!" are the same
 * and "kid light" finds "Kid Lightbulbs". Word gaps stay, so "the" doesn't match across them
 * ("Eth Eonel"). Unicode-aware, so a name in another script keeps its letters rather than
 * normalising to nothing.
 */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** An artist with their name's search key worked out once, not on every keystroke. */
export interface SearchableArtist extends DirectoryArtist {
  key: string;
}

export function makeSearchable(artists: DirectoryArtist[]): SearchableArtist[] {
  return artists.map(artist => ({ ...artist, key: searchKey(artist.name) }));
}

/**
 * The artists whose name contains the query. A leading "The" in the query is optional, so
 * "the kid lightbulbs" still finds "Kid Lightbulbs"; a name's own "The" needs no handling,
 * because "beths" is already inside "the beths". Keeps the list's order.
 */
export function filterArtists<T extends SearchableArtist>(artists: T[], query: string): T[] {
  const full = searchKey(query);
  if (!full) return artists;
  const withoutArticle = full.replace(/^the /, '');
  return artists.filter(artist => artist.key.includes(full) || artist.key.includes(withoutArticle));
}

/**
 * How many matches to draw before a "Show all" button. "Artists You Know" lists 5,500+ artists,
 * so one letter typed can match thousands, and drawing them all on each keystroke took about a
 * second per letter on a mid-range phone. Nobody scans past the first hundred anyway; the next
 * letter narrows it.
 */
export const MATCHES_SHOWN = 100;

/**
 * The list split under letter headings, A to Z and then "#" for names that don't start with a
 * Latin letter. Accents are dropped first, so "Ólafur" files under O rather than "#".
 */
export function groupByLetter(artists: DirectoryArtist[]): LetterGroup[] {
  const groups = new Map<string, DirectoryArtist[]>();
  for (const artist of artists) {
    const first = artist.name.normalize('NFD').replace(/\p{M}/gu, '').charAt(0).toUpperCase();
    const letter = /[A-Z]/.test(first) ? first : '#';
    const group = groups.get(letter);
    if (group) group.push(artist);
    else groups.set(letter, [artist]);
  }
  return [...groups.keys()]
    .sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)))
    .map(letter => ({ letter, artists: groups.get(letter)! }));
}

/** Twice the 36px circle the photo is drawn in, for sharp screens. */
const AVATAR_PIXELS = 72;

/**
 * The photo at a size worth downloading for a 36px circle. Both hosts below put the size in the
 * address, so ask for what's shown:
 *
 * - YouTube avatars arrive as `=s900`, about 140 KB each: 13 of them were 1.9 MB of a 4.4 MB page.
 * - Bandcamp photos arrive as `_23` (300px, ~18 KB) or `_21` (120px). Every Bandcamp image is
 *   also served as `_3`, a 100px square of ~2.6 KB, the smallest that stays sharp at 72px.
 * - Mirlo's arrive as `-x600.webp`, one of them 394 KB; each also has an `-x120.webp` (~11-27 KB).
 *
 * Anything else (our own uploads) passes through untouched.
 */
export function avatarImageUrl(url: string): string {
  return url
    .replace(
      /^(https:\/\/yt3\.(?:googleusercontent|ggpht)\.com\/.+=s)\d+(-[^/]*)?$/,
      (_match, prefix: string, options: string | undefined) => `${prefix}${AVATAR_PIXELS}${options ?? ''}`,
    )
    .replace(/^(https:\/\/f\d\.bcbits\.com\/img\/\w+)_\d+\.(jpg|png)$/, '$1_3.$2')
    .replace(/^(https:\/\/cdn\.mirlo\.space\/.+)-x\d+\.webp(\?[^/]*)?$/, '$1-x120.webp$2');
}
