// API endpoint: /api/page-style — the artist's own look for their pages: one accent color and one
// heading font (docs/specs/artist-plan-spec.md, "Step 3. Custom fonts and colors")
//
//   GET ?slug=                                what they picked, and whether they're on the plan
//   PUT { slug, accentColor, headingFont }    save both; null is Unstream's default (plan required)
//
// Reading stays open after the plan ends: the choice is kept, and the pages use it again if the
// artist comes back. The pages check the plan themselves when they draw it.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { getPageStyle } from './page-style-db';
import { purgeCacheTags } from './purge-cache';
import { respond } from './tips-http';
import { isAccentColor, isHeadingFont } from '../shared/page-style';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  if (!(await artistPlanOpenTo(user.email))) return respond(403, { error: "The artist plan isn't open yet" });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  const slug = String((method === 'GET' ? query.slug : body.slug) ?? '');
  const owned = await resolveOwnedArtist(slug, user.userId);
  if (!owned.ok) return respond(owned.status, { error: owned.error });
  const artistId = owned.artistId!;

  try {
    if (method === 'PUT') return await save(client, artistId, slug, body);
    const [style, onPlan] = await Promise.all([getPageStyle(client, artistId), hasArtistPlan(client, artistId)]);
    return respond(200, { artistName: owned.artistName, onPlan, style });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `page-style.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

async function save(client: SupabaseClient, artistId: string, slug: string, body: Record<string, unknown>) {
  const { accentColor, headingFont } = body;
  if (accentColor !== null && !isAccentColor(accentColor)) return respond(400, { error: 'Pick a color from the list' });
  if (headingFont !== null && !isHeadingFont(headingFont)) return respond(400, { error: 'Pick a font from the list' });
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Your own colors and fonts come with the artist plan' });

  const { error } = await client.from('artist_page_style').upsert({
    artist_id: artistId,
    accent_color: accentColor,
    heading_font: headingFont,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'artist_id' });
  if (error) throw new Error(`artist_page_style upsert failed: ${error.message}`);

  // The artist page's data, its crawler render, and every release page.
  await purgeCacheTags([`artist-page-${slug}`, `artist-${slug}`, `artist-releases-${slug}`], 'PageStyle');
  return respond(200, { style: { accentColor, headingFont } });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'PUT'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
