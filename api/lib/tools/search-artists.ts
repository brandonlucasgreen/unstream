import * as z from 'zod';
import { defineTool } from './define';
import { TIMED_OUT, withinDeadline } from './deadline';
import { artistResults, artistSummarySchema, errorText, summarizeResult } from './format';
import { searchSources } from '../../functions/search-sources';
import { findStoredArtists } from '../../functions/stored-artists';
import { normalizeSearchQuery, type AggregatedResult } from '../../functions/search-utils';

/** How long the live search may run before the answer falls back to what we already hold. */
export const SEARCH_DEADLINE_MS = 20_000;
const MAX_RESULTS = 15;

export const searchArtists = defineTool({
  name: 'search_artists',
  title: 'Search for an artist',
  description:
    'Find where an artist sells music and takes support outside streaming: Bandcamp, Mirlo, Ampwall, ' +
    'Subvert, Faircamp, Jam.coop, Patreon, their own site and more, each with the share of a purchase ' +
    'that reaches the artist. Searches those platforms live, so it takes a few seconds. ' +
    'Use it for one artist a person names; for a list of artists use lookup_artists. ' +
    'A result with a slug can be opened with get_artist.',
  input: z.object({
    query: z.string().min(1).max(200).describe("The artist's name"),
    exact: z.boolean().optional().describe(
      'True when the name is exact (from track metadata or a link), so partial-name matches are left out',
    ),
  }),
  output: z.object({
    query: z.string(),
    complete: z.boolean().describe('False when the live search ran out of time and only artists Unstream already holds are listed'),
    results: z.array(artistSummarySchema),
  }),
  // Not read-only: the live search saves the artists it finds (see ToolAnnotations).
  annotations: { readOnlyHint: false, openWorldHint: true },
  auth: 'none',
  rateTier: 'strict',
  backedBy: ['search-sources', 'search-sources-v1', 'search-musicbrainz'],
  rest: { method: 'GET', path: '/api/v1/search' },
  async handler({ query, exact }) {
    const mode = exact ? 'exact' : 'fuzzy';
    const live = await withinDeadline(searchSources({ query, mode }), SEARCH_DEADLINE_MS);

    let results: AggregatedResult[];
    let complete = true;
    if (live === TIMED_OUT) {
      // The artists we already hold are a few database reads away; better those than nothing.
      results = await findStoredArtists(normalizeSearchQuery(query), mode);
      complete = false;
    } else if (live.status !== 200) {
      return { ok: false, message: errorText(live.body, 'The search failed. Try again in a moment.') };
    } else {
      results = (live.body as { results: AggregatedResult[] }).results;
    }

    return {
      ok: true,
      data: {
        query,
        complete,
        results: artistResults(results).slice(0, MAX_RESULTS).map((r) => summarizeResult(r)),
      },
    };
  },
});
