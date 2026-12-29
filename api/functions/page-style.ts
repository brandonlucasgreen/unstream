// API endpoint: /api/page-style — the artist's own accent color for their pages
// (docs/specs/artist-plan-spec.md, "Step 3")
//
//   GET ?slug=                   what they picked
//   PUT { slug, accentColor }    save it; null is Unstream's default
//
// Free for every verified artist, plan or not (Brandon, 2026-12-29).

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { getPageStyle } from './page-style-db';
import { purgeCacheTags } from './purge-cache';
import { respond } from './tips-http';
import { isAccentColor } from '../shared/page-style';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  const slug = String((method === 'GET' ? query.slug : body.slug) ?? '');
  const owned = await resolveOwnedArtist(slug, user.userId);
  if (!owned.ok) return respond(owned.status, { error: owned.error });
  const artistId = owned.artistId!;

  try {
    if (method === 'PUT') return await save(client, artistId, slug, body);
    return respond(200, { artistName: owned.artistName, style: await getPageStyle(client, artistId) });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `page-style.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

async function save(client: SupabaseClient, artistId: string, slug: string, body: Record<string, unknown>) {
  const { accentColor } = body;
  if (accentColor !== null && !isAccentColor(accentColor)) return respond(400, { error: 'Pick a color from the list' });

  const { error } = await client.from('artist_page_style').upsert({
    artist_id: artistId,
    accent_color: accentColor,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'artist_id' });
  if (error) throw new Error(`artist_page_style upsert failed: ${error.message}`);

  // The artist page's data, its crawler render, and every release page.
  await purgeCacheTags([`artist-page-${slug}`, `artist-${slug}`, `artist-releases-${slug}`], 'PageStyle');
  return respond(200, { style: { accentColor } });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'PUT'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
