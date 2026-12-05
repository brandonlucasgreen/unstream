// API endpoint: /api/me/collection
// GET  — the signed-in user's collection items (including hidden ones — this is the
//        owner's view; the public page filters to provenance='purchased' AND NOT hidden).
// POST — { id, hidden }: hide or unhide one of the user's own items on the public page.
//
// Support Loop Step 1 (support-loop-spec.md); the collection page rebuild (Step 3) renders
// from this. Writes to collection_items happen only in sync code (bandcamp-sync-background)
// — this endpoint can flip `hidden` and nothing else, so provenance stays server-asserted.

import { withSentry } from '../lib/sentry';
import { getClient, readAllPages } from './db';
import { purgeUserShareCacheForUser } from './purge-cache';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import {
  artistUrlFor,
  collectionArtUrl,
  releaseUrlFor,
  resolveArtistPages,
  type CollectionRowWithRelease,
} from './collection-utils';

const ITEM_COLUMNS =
  'id, source, title, artist_name, art_url, acquired_at, provenance, acquisition, hidden, release_id';

/** The same columns plus the joins the grid needs to build release and artist links. */
const ITEM_COLUMNS_WITH_LINKS = `${ITEM_COLUMNS}, releases!left (slug, artwork_url, artists (slug))`;

async function handleRequest({ method, user, body }: SignedInRequest): Promise<EndpointResult> {
  const client = getClient();
  if (!client) {
    return { status: 500, body: { error: 'Database not configured' } };
  }

  if (method === 'GET') {
    // Paged read: a real Bandcamp collection can exceed PostgREST's silent 1,000-row cap.
    const read = await readAllPages<Record<string, unknown> & CollectionRowWithRelease & { id: string }>(
      (from, to) =>
        client
          .from('collection_items')
          .select(ITEM_COLUMNS_WITH_LINKS)
          .eq('user_id', user.userId)
          .order('acquired_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false })
          .range(from, to),
      'collection_items'
    );

    if (!read.ok) {
      console.error('[me-collection] Error fetching items:', read.reason);
      return { status: 500, body: { error: 'Failed to load collection' } };
    }

    const artistPages = await resolveArtistPages(read.rows.map(r => r.artist_name));

    const items = read.rows.map(({ releases, ...row }) => ({
      ...row,
      // Same art fallback as the public page: unmatched items get their cover from Bandcamp
      // via the proxy rather than rendering an empty box. Tokened, because this response just
      // authenticated the owner and an <img> tag can't carry that proof itself — the token is
      // what lets a non-public owner see their own art (browsers send no auth on images), and
      // what saves the proxy re-deriving permission from the database per tile.
      art_url: row.art_url || releases?.artwork_url || collectionArtUrl(row.id),
      url: releaseUrlFor({ ...row, releases }),
      artist_url: artistUrlFor({ ...row, releases }, artistPages),
    }));

    return {
      status: 200,
      body: { items, total: items.length },
    };
  }

  // POST from here on: the wrapper has already refused every other method.
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id) {
    return { status: 400, body: { error: 'id is required' } };
  }
  if (typeof body.hidden !== 'boolean') {
    return { status: 400, body: { error: 'hidden must be a boolean' } };
  }

  // The user_id filter is the ownership check — the service-role client bypasses RLS,
  // so it has to be in the query, not assumed from it.
  const { data: row, error } = await client
    .from('collection_items')
    .update({ hidden: body.hidden })
    .eq('id', id)
    .eq('user_id', user.userId)
    .select(ITEM_COLUMNS)
    .maybeSingle();

  if (error) {
    console.error('[me-collection] Error updating item:', error.message);
    return { status: 500, body: { error: 'Failed to update item' } };
  }
  if (!row) {
    return { status: 404, body: { error: 'Item not found' } };
  }

  // Hiding an item changes the public page, which is CDN-cached under this tag. Awaited:
  // a serverless response ends the invocation, so fire-and-forget purges never happen.
  await purgeUserShareCacheForUser(user.userId, 'me-collection');

  return { status: 200, body: row };
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 2 (fan tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'POST'],
  auth: 'account',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
