// API endpoint: /api/page-style — the artist's own colors for their page and release pages on their
// own domain (docs/specs/artist-plan-spec.md, "Step 3")
//
//   GET ?slug=                                   what they picked, and whether it shows anywhere
//   PUT { slug, accentColor, backgroundColor }   save both; null is Unstream's default
//
// Part of the artist plan, and never shown on unstream.stream (Brandon, 2026-12-29).

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { getCustomDomain, isDomainLive } from './custom-domain-db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { getPageStyle } from './page-style-db';
import { purgeCacheTags } from './purge-cache';
import { respond } from './tips-http';
import { isAccentColor, isBackgroundColor } from '../shared/page-style';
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
    if (method === 'PUT') return await save(client, artistId, body);
    const [style, onPlan, domain] = await Promise.all([
      getPageStyle(client, artistId),
      hasArtistPlan(client, artistId),
      getCustomDomain(client, artistId),
    ]);
    return respond(200, {
      artistName: owned.artistName,
      style,
      onPlan,
      // Where the colors show, or null while there is nowhere yet.
      domain: domain && isDomainLive(domain) ? domain.hostname : null,
    });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `page-style.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

async function save(client: SupabaseClient, artistId: string, body: Record<string, unknown>) {
  const { accentColor, backgroundColor } = body;
  if (accentColor !== null && !isAccentColor(accentColor)) return respond(400, { error: 'Pick a color from the list' });
  if (backgroundColor !== null && !isBackgroundColor(backgroundColor)) return respond(400, { error: 'Pick a background from the list' });
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Page colors come with the artist plan' });

  const { error } = await client.from('artist_page_style').upsert({
    artist_id: artistId,
    accent_color: accentColor,
    background_color: backgroundColor,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'artist_id' });
  if (error) throw new Error(`artist_page_style upsert failed: ${error.message}`);

  // The colors travel in the domain's resolve answer; the Worker's own copy expires within a minute.
  const domain = await getCustomDomain(client, artistId);
  if (domain) await purgeCacheTags([`custom-domain-${domain.hostname}`], 'PageStyle');
  return respond(200, { style: { accentColor, backgroundColor } });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'PUT'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
