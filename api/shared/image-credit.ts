// Image credits: who made an image Unstream posts or shows (Brandon, 2026-12-01; migration
// 20261201120000_image-credits.sql).
//
// A credit is one free-text line the artist writes ("Photo by Jane Doe", "Cover art by X, design
// by Y") and is printed exactly as written, as {credit} in Promote's templates and beside the
// image on the release and artist pages. Free text rather than a "photographer" field, because a
// cover may be a painting, a photo, a design or all three, and only the artist knows how its
// maker likes to be credited.
//
// **Only ever what the artist wrote** (Brandon, 2026-12-01). Reading a cover's credit out of a
// release's Bandcamp credits was built and removed the same day: credits there are free text
// (players, studios, thanks), and a wrong guess posted from the artist's own account, crediting
// the wrong photographer, does more harm than no credit. Don't bring it back without the artist
// confirming each one.
//
// Shared by the functions, the edge functions and the web app: keep it free of imports.

/** Longest credit line stored (the columns' CHECK). Room for two or three names. */
export const MAX_CREDIT_LENGTH = 120;

/** Longest alt text stored: the shortest limit among the networks Buffer posts to. */
export const MAX_ALT_TEXT_LENGTH = 1000;

/**
 * A credit, alt text or release note as sent by a browser: trimmed, with line breaks folded to
 * spaces (a credit is one line, and alt text is read aloud as one). `undefined` leaves the stored
 * value alone; `null` or an empty string clears it. `{ error }` when it isn't text or is too long.
 */
export function cleanOneLine(value: unknown, maxLength: number, label: string): string | null | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return { error: `${label} must be text` };
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (cleaned.length > maxLength) return { error: `${label} must be ${maxLength} characters or fewer` };
  return cleaned || null;
}
