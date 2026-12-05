import * as z from 'zod';
import { defineTool } from './define';
import { TIMED_OUT, mapWithLimit, withinDeadline } from './deadline';
import { artistResults, artistSummarySchema, summarizeResult, type ArtistSummary } from './format';
import { findStoredArtists } from '../../functions/stored-artists';
import { searchSources } from '../../functions/search-sources';
import { resolveUrl } from '../../functions/resolve-url';
import { getFeatureFlag } from '../../functions/feature-flags';
import { getTipsLiveSlugs } from '../../functions/tips-db';
import { attachTipsEnabled, normalizeSearchQuery, resultPageSlug, type AggregatedResult } from '../../functions/search-utils';

export const MAX_LOOKUP_ENTRIES = 50;
/** Names with no stored match that get a live search in one call. The rest are left to search_artists. */
export const LIVE_SEARCH_LIMIT = 3;
const MATCHES_PER_ENTRY = 3;
/**
 * Streaming links read per call. Each is a request to Spotify or Apple, which one rate-limit draw
 * pays for, so it is capped well below MAX_LOOKUP_ENTRIES: enough for a short list, not a way to
 * have Unstream fetch a playlist's worth of pages (2026-12-05 review). The rest come back
 * not_checked, for resolve_link or another call.
 */
export const MAX_LINKS_PER_CALL = 10;
/** Spotify and Apple Music pages read at once, and how long reading them all may take. */
const LINK_CONCURRENCY = 4;
const LINK_DEADLINE_MS = 8_000;
const STORED_CONCURRENCY = 8;
/** How long the live searches may run, together. */
const LIVE_DEADLINE_MS = 18_000;

const STREAMING_LINK = /^(?:https:\/\/(?:open\.spotify\.com|music\.apple\.com)\/|spotify:)/i;

const entrySchema = z.object({
  input: z.string(),
  name: z.string().nullable().describe('The artist name looked up; for a link, the name read from it'),
  status: z.enum(['found', 'not_found', 'not_checked', 'unreadable_link']).describe(
    'found: matches below. not_found: no match in what was checked. not_checked: past what one call covers (its live searches or its links); ' +
    'run search_artists or resolve_link for it. unreadable_link: no artist could be read from the link',
  ),
  source: z.enum(['stored', 'live']).nullable(),
  matches: z.array(artistSummarySchema),
});

type Entry = z.infer<typeof entrySchema>;

/** Same name, ignoring case, accents and punctuation: the bar for a stored match to count. */
function sameName(a: string, b: string): boolean {
  const key = (s: string) => normalizeSearchQuery(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return key(a) === key(b);
}

async function nameFromLink(link: string): Promise<string | null> {
  const result = await resolveUrl({ url: link });
  return result.status === 200 ? (result.body as { artistName: string }).artistName : null;
}

export const lookupArtists = defineTool({
  name: 'lookup_artists',
  title: 'Look up a list of artists',
  description:
    `Check up to ${MAX_LOOKUP_ENTRIES} artists at once (names, or up to ${MAX_LINKS_PER_CALL} Spotify / Apple Music artist links) against ` +
    'Unstream, for when a person shares a playlist, a library or a list of favourites. Answers from the artists ' +
    `Unstream already holds first; only the first ${LIVE_SEARCH_LIMIT} names with no stored match are searched live, ` +
    'and the rest come back as not_checked for search_artists. Every match has a slug for get_artist.',
  input: z.object({
    artists: z.array(z.string().min(1).max(300)).min(1).max(MAX_LOOKUP_ENTRIES)
      .describe('Artist names, or open.spotify.com / music.apple.com artist links'),
  }),
  output: z.object({
    results: z.array(entrySchema),
    liveSearched: z.number().describe('How many names were searched live in this call'),
  }),
  // Not read-only: the live search saves the artists it finds (see ToolAnnotations).
  annotations: { readOnlyHint: false, openWorldHint: true },
  auth: 'none',
  rateTier: 'strict',
  backedBy: ['search-stored'],
  async handler({ artists }) {
    // One entry per distinct input (ignoring case), as first spelled, in the order given.
    const seen = new Set<string>();
    const inputs = artists.map((a) => a.trim()).filter((a) => {
      const key = a.toLowerCase();
      if (!a || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // 1. Links become names. Reading each is a request to Spotify or Apple, so a few at a time,
    //    and the whole step is bounded: a link not read in time is reported, not waited on.
    const links = inputs.filter((i) => STREAMING_LINK.test(i)).slice(0, MAX_LINKS_PER_CALL);
    const linkNames = new Map<string, string | null>();
    const stop = new AbortController();
    const reads = await withinDeadline(mapWithLimit(links, LINK_CONCURRENCY, nameFromLink, stop.signal), LINK_DEADLINE_MS);
    // Past the deadline nobody reads the rest, so none is started.
    if (reads === TIMED_OUT) stop.abort();
    links.forEach((link, i) => linkNames.set(link, reads === TIMED_OUT ? null : reads[i] ?? null));

    const entries: Entry[] = inputs.map((input) => {
      if (!STREAMING_LINK.test(input)) return { input, name: input, status: 'not_found', source: null, matches: [] };
      // A link past MAX_LINKS_PER_CALL was never read.
      if (!linkNames.has(input)) return { input, name: null, status: 'not_checked', source: null, matches: [] };
      const name = linkNames.get(input) ?? null;
      return { input, name, status: name ? 'not_found' : 'unreadable_link', source: null, matches: [] };
    });

    // 2. Stored artists, by exact name. Database reads only.
    const lookups = entries.filter((e) => e.name);
    const stored = (await mapWithLimit(lookups, STORED_CONCURRENCY, async (entry) => {
      const found = await findStoredArtists(normalizeSearchQuery(entry.name!), 'fuzzy');
      return found.filter((r) => sameName(r.name, entry.name!)).slice(0, MATCHES_PER_ENTRY);
    })).map((matches) => matches ?? []);

    // Which stored artists take tips: one read for the whole list, behind the fan-facing flag,
    // as search-sources.ts does for a page of results.
    const storedResults = stored.flat();
    const tipsFlagOn = await getFeatureFlag('tipsFans');
    const slugs = storedResults.map(resultPageSlug).filter((s): s is string => !!s);
    attachTipsEnabled(storedResults, tipsFlagOn && slugs.length > 0 ? await getTipsLiveSlugs(slugs) : null, tipsFlagOn);

    lookups.forEach((entry, i) => {
      if (stored[i].length === 0) return;
      entry.status = 'found';
      entry.source = 'stored';
      entry.matches = stored[i].map((r) => summarizeResult(r));
    });

    // 3. A handful of the rest, searched live together, within the deadline.
    const unmatched = lookups.filter((e) => e.status === 'not_found');
    const toSearch = unmatched.slice(0, LIVE_SEARCH_LIMIT);
    for (const entry of unmatched.slice(LIVE_SEARCH_LIMIT)) entry.status = 'not_checked';

    const live = await withinDeadline(
      Promise.all(toSearch.map((entry) => searchSources({ query: entry.name!, mode: 'exact' }))),
      LIVE_DEADLINE_MS,
    );
    toSearch.forEach((entry, i) => {
      if (live === TIMED_OUT || live[i].status !== 200) {
        entry.status = 'not_checked';
        return;
      }
      const matches: ArtistSummary[] = artistResults((live[i].body as { results: AggregatedResult[] }).results)
        .slice(0, MATCHES_PER_ENTRY)
        .map((r) => summarizeResult(r));
      if (matches.length > 0) {
        entry.status = 'found';
        entry.source = 'live';
        entry.matches = matches;
      }
    });

    return { ok: true, data: { results: entries, liveSearched: toSearch.length } };
  },
});
