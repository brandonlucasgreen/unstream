import * as z from 'zod';
import { defineTool } from './define';
import { errorText } from './format';
import { suggestArtistNames } from '../../functions/search-suggest';
import type { ArtistSuggestion } from '../../functions/db';

export const suggestArtists = defineTool({
  name: 'suggest_artists',
  title: 'Suggest artist names',
  description:
    'Artists Unstream already knows whose names start with or contain a partial name. Fast, and reads ' +
    'only stored artists: use it to settle a spelling, then search_artists or get_artist for the details.',
  input: z.object({
    query: z.string().min(2).max(200).describe('At least two characters of a name'),
  }),
  output: z.object({
    suggestions: z.array(z.object({ name: z.string(), slug: z.string() })),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['search-suggest'],
  async handler({ query }) {
    const result = await suggestArtistNames(query);
    if (result.status !== 200) return { ok: false, message: errorText(result.body, 'Suggestions are unavailable right now.') };
    const { suggestions } = result.body as { suggestions: ArtistSuggestion[] };
    return { ok: true, data: { suggestions: suggestions.map((s) => ({ name: s.name, slug: s.slug })) } };
  },
});
