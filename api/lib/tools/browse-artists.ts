import * as z from 'zod';
import { defineTool } from './define';
import { SITE, errorText } from './format';
import { artistDirectory } from '../../functions/artist-directory';

interface DirectoryEntry {
  slug: string;
  name: string;
}

export const browseArtists = defineTool({
  name: 'browse_artists',
  title: 'Browse artists on Unstream',
  description:
    'The artist directory, alphabetical. scope "claimed" (the default) lists artists who run their own ' +
    'Unstream page; "known" lists artists Unstream has confirmed and who sell music directly. ' +
    'Optionally narrow by part of a name. Open one with get_artist.',
  input: z.object({
    scope: z.enum(['claimed', 'known']).optional(),
    nameContains: z.string().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(100).optional().describe('Default 50'),
  }),
  output: z.object({
    scope: z.enum(['claimed', 'known']),
    total: z.number().describe('Artists matching, before paging'),
    artists: z.array(z.object({ name: z.string(), slug: z.string(), pageUrl: z.string() })),
    nextOffset: z.number().nullable(),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['artist-directory'],
  async handler({ scope = 'claimed', nameContains, offset = 0, limit = 50 }) {
    const result = await artistDirectory(scope === 'known' ? 'known' : undefined);
    if (result.status !== 200) return { ok: false, message: errorText(result.body, 'The artist directory is unavailable right now.') };
    const needle = nameContains?.toLocaleLowerCase();
    const all = (result.body as { artists: DirectoryEntry[] }).artists
      .filter((a) => !needle || a.name.toLocaleLowerCase().includes(needle));
    const page = all.slice(offset, offset + limit);
    const pagePath = scope === 'known' ? 'artist' : 'a';
    return {
      ok: true,
      data: {
        scope,
        total: all.length,
        artists: page.map((a) => ({ name: a.name, slug: a.slug, pageUrl: `${SITE}/${pagePath}/${encodeURIComponent(a.slug)}` })),
        nextOffset: offset + page.length < all.length ? offset + page.length : null,
      },
    };
  },
});
