import * as z from 'zod';
import { defineTool } from './define';
import { errorText } from './format';
import { resolveUrl } from '../../functions/resolve-url';

export const resolveLink = defineTool({
  name: 'resolve_link',
  title: 'Name the artist behind a streaming link',
  description:
    'Read the artist name from a Spotify or Apple Music link (artist, album or track) or a spotify: URI. ' +
    'Pass the name to search_artists next. For many links at once, lookup_artists takes them directly.',
  input: z.object({
    url: z.string().min(1).max(500).describe('An open.spotify.com or music.apple.com link, or a spotify:artist: URI'),
  }),
  output: z.object({
    artistName: z.string(),
    source: z.enum(['spotify', 'apple']),
  }),
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: 'none',
  rateTier: 'strict',
  backedBy: ['resolve-url', 'resolve-url-v1'],
  rest: { method: 'GET', path: '/api/v1/resolve' },
  async handler({ url }) {
    const result = await resolveUrl({ url });
    if (result.status !== 200) {
      return { ok: false, message: errorText(result.body, "Couldn't read an artist from that link.") };
    }
    return { ok: true, data: result.body as { artistName: string; source: 'spotify' | 'apple' } };
  },
});
