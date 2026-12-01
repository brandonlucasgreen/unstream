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
 * A line that is only a cover role, with the name on the line below it, which is Bandcamp's
 * other common layout ("Artwork" or "Artwork by", then "Jane Doe"). A bare "Cover" counts
 * here, since a line holding nothing else can't be about a song.
 */
const COVER_HEADING = /^[\W_]*(?:(?:album|front|original)\s+)?(?:art|artwork|art work|illustrations?|graphic design|layout|cover(?: (?:art|artwork|photo\w*|design|image|painting|illustration))?)\s*(?:by|:)?\s*$/i;

/**
 * Where one line of credits holds several ("Recorded by A. Mixed by B. Artwork by C."):
 * semicolons, a full stop after a word (two lowercase letters, so "J. R. Smith" isn't split at
 * its initials), and a spaced bar or bullet. Not a dash, which credits use between a role and a
 * name. A spaced slash is tried only after these, because it often joins two parts of the same
 * credit ("Cover photo by X / design by Y"), and only sometimes two unrelated ones.
 *
 * No lookbehind for the full stop: this file loads in the browser, and Safari before 16.4 can't
 * parse one. The stop is marked with a line break first (lines have none by then) and split on.
 */
const SENTENCE_END = /([a-z]{2}\.)\s+/g;
const CREDIT_BREAK = /\n|;\s*|\s+[|•·]\s+/;
const SLASH_BREAK = /\s+\/\s+/;

/** Longest line taken as a name under a heading; anything longer is a sentence. */
const MAX_NAME_LENGTH = 60;

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

function isCoverCredit(text: string): boolean {
  return text.length <= MAX_CREDIT_LENGTH && (COVER_ROLE_CREDIT.test(text) || BARE_COVER_CREDIT.test(text));
}

/** The part of a line that is the cover's credit, without the other credits beside it. */
function creditIn(line: string): string | null {
  const parts = line.replace(SENTENCE_END, '$1\n').split(CREDIT_BREAK).map(part => tidy(part).replace(/[.;,]$/, ''));
  return parts.find(isCoverCredit)
    ?? parts.flatMap(part => part.split(SLASH_BREAK)).map(tidy).find(isCoverCredit)
    ?? null;
}

/** "Artwork" (or "Artwork by") with the name alone on the next line, as one credit. */
function creditUnderHeading(line: string, next: string | undefined): string | null {
  if (!next || !COVER_HEADING.test(line)) return null;
  // The next line has to be a name, not another credit or a sentence.
  if (next.length > MAX_NAME_LENGTH || /\bby\b|:/i.test(next)) return null;
  const credit = /\bby\s*$/i.test(line) ? `${line} ${next}` : `${line.replace(/[\s:]+$/, '')}: ${next}`;
  return credit.length <= MAX_CREDIT_LENGTH ? credit : null;
}

/**
 * The part of a release's Bandcamp credits that credits its cover, in the artist's own words,
 * or null when nothing clearly does. Bandcamp credits are free text holding everything (players,
 * studios, mastering, thanks, lyrics), and only the cover's credit is kept; the rest is never
 * stored. Found in the three shapes credits take:
 *
 * - a line of its own: "Artwork by Jane Doe", "Cover art: Jane Doe"
 * - one part of a line holding several: "Mixed by Sam Lee. Artwork by Jane Doe."
 * - a role with the name below it: "Artwork" then "Jane Doe", read as "Artwork: Jane Doe"
 *
 * "Photo by X", "Mixed by Y" and a bare "Artwork" with no name don't count. The first match
 * wins, since credits put the main one first. Anything too long to be one credit is skipped
 * rather than cut, because a cut credit can drop a name.
 *
 * Cheap on purpose: it runs on the release page the detail pass already fetches for prices, so
 * it costs no request, only a few regexes over a few lines, and stores one short line.
 */
export function coverCreditFromCredits(creditText: string | null | undefined): string | null {
  if (!creditText) return null;
  const lines = creditText.split(/\r?\n/).map(tidy).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const credit = creditIn(lines[i]) ?? creditUnderHeading(lines[i], lines[i + 1]);
    if (credit) return credit;
  }
  return null;
}
