import * as z from 'zod';

// Every artist and release slug Unstream mints is lowercase letters, digits and hyphens
// (release-detail.ts, SLUG_PATTERN), so anything else is a guess and is refused before any read.
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,119}$/;

// Checked against SLUG_PATTERN in each handler rather than here, so a malformed slug is answered
// with unknownArtistMessage's sentence instead of the SDK's validation error.
export const artistSlugInput = z.string().min(1).max(200).describe(
  "The artist's Unstream slug, exactly as search_artists or lookup_artists returned it. Never construct or guess one.",
);

/** The sentence for an address we don't hold. */
export function unknownArtistMessage(slug: string): string {
  return `No artist on Unstream has the address "${slug}". Get the slug from search_artists or lookup_artists rather than guessing it.`;
}
