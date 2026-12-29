// API endpoint: /api/page-style — the artist's own look for their pages: one accent color, and a
// logo in place of their name (docs/specs/artist-plan-spec.md, "Step 3")
//
//   GET ?slug=                        what they picked, and whether they're on the plan
//   PUT { slug, accentColor, logo }   save (plan required). accentColor null is Unstream's default.
//                                     logo is a new image as base64, null to remove it, or left out
//                                     to keep the one there
//
// Reading stays open after the plan ends: the choice is kept, and the pages use it again if the
// artist comes back. The pages check the plan themselves when they draw it.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { deleteLogoFile, storeLogo, type StoredLogo } from './page-logo';
import { getPageStyle } from './page-style-db';
import { purgeCacheTags } from './purge-cache';
import { respond } from './tips-http';
import { isAccentColor } from '../shared/page-style';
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
  const { accentColor, logo } = body;
  if (accentColor !== null && !isAccentColor(accentColor)) return respond(400, { error: 'Pick a color from the list' });
  if (logo !== undefined && logo !== null && typeof logo !== 'string') return respond(400, { error: 'Send the logo as base64' });
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Your own logo and color come with the artist plan' });

  const choice: Record<string, unknown> = {
    artist_id: artistId,
    accent_color: accentColor,
    updated_at: new Date().toISOString(),
  };
  let replacedKey: string | null = null;
  let stored: StoredLogo | null = null;
  if (logo !== undefined) {
    const { data, error } = await client.from('artist_page_style').select('logo_key').eq('artist_id', artistId).maybeSingle();
    if (error) throw new Error(`artist_page_style read failed: ${error.message}`);
    replacedKey = data?.logo_key ?? null;
    if (logo !== null) {
      const result = await storeLogo(artistId, logo);
      if ('error' in result) return respond(result.status, { error: result.error });
      stored = result;
    }
    Object.assign(choice, {
      logo_url: stored?.url ?? null,
      logo_key: stored?.key ?? null,
      logo_width: stored?.width ?? null,
      logo_height: stored?.height ?? null,
    });
  }

  const { error } = await client.from('artist_page_style').upsert(choice, { onConflict: 'artist_id' });
  if (error) throw new Error(`artist_page_style upsert failed: ${error.message}`);

  // The artist page's data, its crawler render, and every release page.
  await purgeCacheTags([`artist-page-${slug}`, `artist-${slug}`, `artist-releases-${slug}`], 'PageStyle');

  // After the purge, so no cached page is left pointing at it. The same file uploaded again has the
  // same key and stays. The save is already done, so a failure here is ours to look into.
  if (replacedKey && replacedKey !== stored?.key) {
    await deleteLogoFile(replacedKey).catch(err =>
      Sentry.captureException(err, { extra: { context: 'page-style.delete-logo', key: replacedKey } }));
  }
  return respond(200, { style: await getPageStyle(client, artistId) });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'PUT'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
