// The artist page payload (api/functions/artist-page.ts), read once for get_artist and
// list_artist_releases so both describe an artist exactly as the page does.

import { artistPage } from '../../functions/artist-page';
import { errorText } from './format';
import { SLUG_PATTERN, unknownArtistMessage } from './slugs';

/** The parts of artist-page.ts's payload these tools read. */
export interface ArtistPagePayload {
  artist: {
    slug: string;
    name: string;
    matchConfidence: 'verified' | 'unverified' | 'claimed';
    country: string | null;
    city: string | null;
  };
  profile: { bio: string | null; verifiedAt: string | null } | null;
  linkGroups: {
    section: string;
    links: { platform: string; url: string; displayName: string | null; payoutPercent: string | null }[];
  }[];
  releases: {
    slug: string;
    title: string;
    releaseType: string;
    releaseDate: string | null;
    status: string;
    offerSummary: string;
    platforms: string[];
  }[];
  releaseCount: number;
  bandcampFriday: boolean;
  tips: { enabled: boolean };
}

export type ArtistPageRead = { ok: true; page: ArtistPagePayload } | { ok: false; message: string };

export async function readArtistPage(slug: string): Promise<ArtistPageRead> {
  if (!SLUG_PATTERN.test(slug)) return { ok: false, message: unknownArtistMessage(slug) };
  const result = await artistPage(slug);
  if (result.status === 404) return { ok: false, message: unknownArtistMessage(slug) };
  if (result.status !== 200) {
    return { ok: false, message: errorText(result.body, "Unstream couldn't read that artist just now. Try again in a moment.") };
  }
  return { ok: true, page: result.body as ArtistPagePayload };
}
