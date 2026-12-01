// Image credits: who made an image Unstream posts or shows (Brandon, 2026-12-01; migration
// 20261201120000_image-credits.sql).
//
// A credit is one free-text line the artist writes ("Photo by Jane Doe", "Cover art by X, design
// by Y") and is printed exactly as written, as {credit} in Promote's templates and beside the
// image on the release and artist pages. Free text rather than a "photographer" field, because a
// cover may be a painting, a photo, a design or all three, and only the artist knows how its
// maker likes to be credited.
//
// Shared by the functions, the edge functions and the web app: keep it free of imports.

/** Longest credit line stored (the columns' CHECK). Room for two or three names. */
export const MAX_CREDIT_LENGTH = 120;

/** Longest alt text stored: the shortest limit among the networks Buffer posts to. */
export const MAX_ALT_TEXT_LENGTH = 1000;

/**
 * The credit a release's cover goes out with: the artist's own when they set one, otherwise
 * what the release's Bandcamp credits say. An empty string from the artist means "no credit",
 * on purpose, whatever Bandcamp says.
 */
export function effectiveArtworkCredit(artistCredit: string | null | undefined, sourceCredit: string | null | undefined): string | null {
  if (artistCredit !== null && artistCredit !== undefined) return artistCredit.trim() || null;
  return sourceCredit?.trim() || null;
}

/**
 * A credit, alt text or release note as sent by a browser: trimmed, with line breaks folded to
 * spaces (a credit is one line, and alt text is read aloud as one). `undefined` leaves the stored value alone;
 * `null` or an empty string clears it. `{ error }` when it isn't text or is too long.
 */
export function cleanOneLine(value: unknown, maxLength: number, label: string): string | null | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return { error: `${label} must be text` };
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (cleaned.length > maxLength) return { error: `${label} must be ${maxLength} characters or fewer` };
  return cleaned || null;
}

/**
 * A credit line that starts with the cover's role, then names someone: "Artwork by Jane Doe",
 * "Cover art: Jane Doe", "Illustration – X", "Cover photo by X / design by Y". The role has to
 * come first, as credits conventionally write it, so "Recorded at Art Farm by X" doesn't count.
 *
 * Deliberately not "photo" on its own: Bandcamp credits list the band photos inside a gatefold
 * as often as the cover, and crediting the wrong person in a post from the artist's own account
 * is worse than crediting nobody. "Cover" on its own only straight before a colon or dash,
 * because "Cover of Heroes by David Bowie" is about a song; "design" only as graphic design,
 * because "sound design by" is about the audio.
 */
const COVER_ROLE_CREDIT = /^[\W_]*(?:(?:album|front|original)\s+)?(?:art|artwork|art work|illustrations?|illustrated|graphic design|layout|cover (?:art|artwork|photo\w*|design|image|painting|illustration))\b[^:–—]*?(?:\bby\b|[:–—-])\s*\S/i;
const BARE_COVER_CREDIT = /^[\W_]*cover\s*[:–—-]\s*\S/i;

/**
 * The line of a release's Bandcamp credits that credits its cover, as the artist wrote it there,
 * or null when no line clearly does. "Artwork by Jane Doe", "Cover art: Jane Doe" and "Cover
 * photo by X / design by Y" qualify; "Photo by X", "Mixed by Y" and a bare "Artwork" don't.
 *
 * The first qualifying line wins, since credits put the main one first. A line too long to be
 * one credit (a paragraph of thanks that mentions the cover) is skipped rather than cut, because
 * a cut credit can drop a name.
 */
export function coverCreditFromCredits(creditText: string | null | undefined): string | null {
  if (!creditText) return null;
  for (const raw of creditText.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || line.length > MAX_CREDIT_LENGTH) continue;
    // "Artwork by" with the name on the next line doesn't match: the regexes need a name after.
    if (COVER_ROLE_CREDIT.test(line) || BARE_COVER_CREDIT.test(line)) return line;
  }
  return null;
}
