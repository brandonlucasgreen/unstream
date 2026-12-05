import * as z from 'zod';
import { defineTool } from './define';
import { SITE } from './format';
import { readArtistPage } from './artist-page-read';
import { artistSlugInput } from './slugs';

export const listArtistReleases = defineTool({
  name: 'list_artist_releases',
  title: "List an artist's releases",
  description:
    "An artist's releases in the order their page shows them, each with where it is sold and a price " +
    'summary ("from $8 · ≈$6.80 to artist"). Page through with offset. Open one with get_release.',
  input: z.object({
    slug: artistSlugInput,
    offset: z.number().int().min(0).max(59).optional().describe('Releases to skip; default 0'),
    limit: z.number().int().min(1).max(60).optional().describe('Releases to return; default 20'),
  }),
  output: z.object({
    artist: z.object({ name: z.string(), slug: z.string() }),
    total: z.number().describe('Every release Unstream holds for the artist'),
    releases: z.array(z.object({
      slug: z.string().describe('Pass to get_release with the artist slug'),
      title: z.string(),
      releaseType: z.string(),
      releaseDate: z.string().nullable(),
      status: z.string(),
      offerSummary: z.string(),
      platforms: z.array(z.string()).describe('Where it is sold, the platform paying the artist most first'),
      pageUrl: z.string(),
    })),
    nextOffset: z.number().nullable().describe('Pass as offset for more; null when there are no more to page through'),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  // The public read of the catalogue is the artist page's. artist-releases.ts is the artist's own
  // editing endpoint and is marked for stage 3 there.
  backedBy: ['artist-page'],
  async handler({ slug, offset = 0, limit = 20 }) {
    const read = await readArtistPage(slug);
    if (!read.ok) return read;
    const { artist, releases, releaseCount } = read.page;
    // The page payload carries up to 60 releases, which covers every catalogue measured so far.
    const page = releases.slice(offset, offset + limit);
    const end = offset + page.length;
    return {
      ok: true,
      data: {
        artist: { name: artist.name, slug: artist.slug },
        total: releaseCount,
        releases: page.map((r) => ({
          slug: r.slug,
          title: r.title,
          releaseType: r.releaseType,
          releaseDate: r.releaseDate,
          status: r.status,
          offerSummary: r.offerSummary,
          platforms: r.platforms,
          pageUrl: `${SITE}/a/${encodeURIComponent(artist.slug)}/${encodeURIComponent(r.slug)}`,
        })),
        nextOffset: end < releases.length ? end : null,
      },
    };
  },
});
