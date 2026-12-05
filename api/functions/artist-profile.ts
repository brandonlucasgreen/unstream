// API endpoint: /api/artist-profile
// Authenticated endpoints for a claimed artist profile.
// PUT    — update the profile: slug changes, bio updates, platform link edits.
// DELETE — remove the claim, handing the page back to its unclaimed state.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { cacheDeleteByArtist } from './cache';
import { sendAdminPush } from './admin-push';
import {
  fileRenameRequest,
  getPendingRename,
  isSameName,
  nameBelongsToAnotherArtist,
  NAME_TAKEN_ERROR,
  slugIsAnotherArtistsAlias,
  withdrawRename,
  type PendingRename,
} from './artist-rename';
import { Sentry, withSentry } from '../lib/sentry';
import { invalidateArtistDirectory, purgeCacheTags } from './purge-cache';
import { buildLinkRows, DIVIDER_PLATFORM, type LinkEntry } from '../shared/link-dividers';
import { safeEmbedStyle } from '../shared/embed-style';
import { escapeHtml } from '../shared/html';
import { normalizeSectionOrder } from '../shared/page-sections';
import { cleanOneLine, MAX_CREDIT_LENGTH } from '../shared/image-credit';
import { canUseImageCredits } from './image-credits-access';

function getServiceClient() {
  return getClient();
}

/**
 * Tell the admin a claimed artist has asked to change their name or page address, which waits
 * for their approval at /admin/verify. The request is already filed, so a failed push is reported
 * and the save carries on.
 */
async function alertRenameRequested(name: string, slug: string, pending: PendingRename): Promise<void> {
  const changes = [
    pending.toName ? `to be called ${pending.toName}` : null,
    pending.toSlug ? `to move from /a/${slug} to /a/${pending.toSlug}` : null,
  ].filter(Boolean).join(', and ');
  const pushed = await sendAdminPush({
    title: `Rename to approve: ${name}`,
    message: `${name} asked ${changes}. Check it is still the artist who claimed the page.`,
    url: 'https://unstream.stream/admin/verify',
  });
  if (!pushed) {
    Sentry.captureMessage('Rename request push failed', { level: 'warning', extra: { artistSlug: slug } });
  }
}

// Allowed embed domains for featured releases
export const ALLOWED_EMBED_DOMAINS = [
  'bandcamp.com',
  'youtube.com',
  'youtube-nocookie.com',
  'soundcloud.com',
  'open.spotify.com',
  'embed.music.apple.com',
  'w.soundcloud.com',
  'player.vimeo.com',
  'embed.tidal.com',
];

// What an embedded player may ask the browser for. An embed code's own `allow` list is the
// artist's to paste, so it is filtered down to these: the ones the players' embed codes carry
// (YouTube, Spotify, Bandcamp, SoundCloud). Camera, microphone, location, screen capture and
// payment are not on it, whatever the pasted code says.
const ALLOWED_EMBED_FEATURES = new Set([
  'autoplay',
  'encrypted-media',
  'fullscreen',
  'picture-in-picture',
  'clipboard-write',
  'web-share',
  'accelerometer',
  'gyroscope',
]);

/** The `allow` attribute reduced to the features above, or null when none is left. */
function safeEmbedAllow(raw: string): string | null {
  const features = raw
    .split(';')
    .map(directive => directive.trim().split(/\s+/)[0]?.toLowerCase() ?? '')
    .filter(feature => ALLOWED_EMBED_FEATURES.has(feature));
  return features.length > 0 ? [...new Set(features)].join('; ') : null;
}

/**
 * Reduce a pasted embed code to one iframe on an allowed host, with only attributes we wrote.
 *
 * The result is set as HTML in the browser (RichArtistProfile), so what matters is the address
 * the BROWSER will load, which is the attribute after HTML has decoded it. This used to check
 * the attribute's raw text and write that same text back: `https://evil.example&sol;.bandcamp.com/`
 * has a host ending in .bandcamp.com as text, and is `https://evil.example/.bandcamp.com/` once
 * a browser decodes `&sol;` (2026-12-03 audit). So the address is parsed, its host must be plain
 * letters, digits, dots and hyphens, and what is written out is the parsed address, escaped.
 */
export function sanitizeEmbed(raw: string | null, ownedHostnames: string[] = []): string | null {
  if (!raw || !raw.trim()) return null;

  // Extract iframe src and validate it's a proper URL
  const iframeMatch = raw.match(/<iframe[^>]*\ssrc=["']([^"']+)["'][^>]*>/i);
  if (!iframeMatch) return null;

  // `&amp;` is the one entity an embed code legitimately carries (between query parameters,
  // and in every embed this function has already stored). Any other is left as it is, which
  // makes it literal text in a path or query and fails the host check below in a host.
  const src = iframeMatch[1].replace(/&amp;/gi, '&');
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(src);
    if (parsedUrl.protocol !== 'https:') return null;
  } catch {
    return null;
  }

  // Validate embed domain: either a trusted major platform, or a domain the
  // artist already has a verified link to (e.g. a self-hosted Faircamp site,
  // which has no single fixed domain to allowlist).
  const hostname = parsedUrl.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(hostname)) return null;
  if (parsedUrl.username || parsedUrl.password) return null;
  const domainAllowed = ALLOWED_EMBED_DOMAINS.some(
    d => hostname === d || hostname.endsWith('.' + d)
  ) || ownedHostnames.includes(hostname);
  if (!domainAllowed) return null;

  // Rebuild iframe with only safe attributes (whitelist approach)
  const safeAttrs: Record<string, string> = { src: parsedUrl.href };

  // Extract safe attributes from original
  const widthMatch = raw.match(/\bwidth=["']([^"']+)["']/i);
  const heightMatch = raw.match(/\bheight=["']([^"']+)["']/i);
  const styleMatch = raw.match(/\bstyle=["']([^"']+)["']/i);
  const allowMatch = raw.match(/\ballow=["']([^"']+)["']/i);
  const allowfullscreen = /\ballowfullscreen\b/i.test(raw);

  if (widthMatch) safeAttrs.width = widthMatch[1];
  if (heightMatch) safeAttrs.height = heightMatch[1];
  const style = styleMatch ? safeEmbedStyle(styleMatch[1]) : null;
  if (style) safeAttrs.style = style;
  const allow = allowMatch ? safeEmbedAllow(allowMatch[1]) : null;
  if (allow) safeAttrs.allow = allow;

  // Build clean iframe from whitelist. Every value is escaped for HTML, so what the browser
  // decodes is exactly the value checked above.
  const attrs = Object.entries(safeAttrs)
    .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
    .join(' ');
  // title is required for axe frame-title (wcag2a); the sanitized markup drops
  // everything not whitelisted above, so supply our own.
  const iframe = `<iframe ${attrs} title="Featured release player"${allowfullscreen ? ' allowfullscreen' : ''} loading="lazy" sandbox="allow-scripts allow-same-origin allow-popups"></iframe>`;

  // An embed too long to keep is dropped, not cut: half an iframe tag is not a safe one.
  return iframe.length <= 2000 ? iframe : null;
}

// Hostnames the artist already has a verified link to, used to allow embeds
// from self-hosted platforms (Faircamp and similar) that have no single
// fixed domain to put in ALLOWED_EMBED_DOMAINS. `bodyLinks` is the editor's
// full desired link list when provided (this save may add the link and embed
// it in the same request); otherwise fall back to what's already stored.
async function getOwnedLinkHostnames(
  client: SupabaseClient,
  artistId: string,
  bodyLinks: LinkEntry[] | undefined
): Promise<string[]> {
  const hostnames = new Set<string>();
  const urls: string[] = [];

  if (bodyLinks) {
    urls.push(...bodyLinks.map(l => l.url).filter((url): url is string => !!url));
  } else {
    const { data: links } = await client
      .from('artist_links')
      .select('url')
      .eq('artist_id', artistId);
    urls.push(...(links || []).map(l => l.url));
  }

  for (const url of urls) {
    try {
      hostnames.add(new URL(url).hostname.toLowerCase());
    } catch {
      // Invalid URLs are rejected elsewhere; just skip for hostname purposes.
    }
  }

  return [...hostnames];
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Search results and the artist's server-rendered page are both cached; anything that changes
// what the page says has to clear them or the edit looks like it didn't save.
export async function purgeArtistCaches(artistName: string, slug: string): Promise<void> {
  try {
    await cacheDeleteByArtist(artistName);
  } catch (e) {
    console.error('[Profile] Redis cache purge failed:', e);
  }

  // Through the shared helper, which purges whichever CDNs are configured. This used to be a
  // hand-rolled fetch straight at Netlify's purge API, which was invisible as long as Netlify
  // was the only CDN — and would have gone on purging a CDN that no longer served the site
  // after the Cloudflare cutover, leaving an artist's own edit stale for the whole TTL.
  // `artist-page-${slug}` is purged nowhere else.
  await purgeCacheTags([`artist-${slug}`, `artist-page-${slug}`], 'Profile');

  // The directory lists each claimed artist's name and photo, and a removed claim drops them.
  // Cheaper to clear it on every edit than to work out which edits touched those.
  await invalidateArtistDirectory('Profile');
}

// Removing a claim un-verifies the artist rather than deleting them. The artists row is public
// search data that existed before the claim and still describes a real artist; what goes is
// everything the claim added — bio, photo, featured release, divider layout — all of which live
// on the artist_profiles row. Platform links stay: they were discoverable before the claim too.
async function handleRemoveClaim(client: SupabaseClient, slug: string, userId: string): Promise<EndpointResult> {
  const owned = await resolveOwnedArtist(slug, userId);
  if (!owned.ok || !owned.artistId || !owned.artistName) {
    return { status: owned.status, body: { error: owned.error } };
  }

  // Scoped to user_id as well as artist_id even though ownership is already proven: this is the
  // one destructive action an artist can take on their own profile, so it shouldn't rely on a
  // check made a few milliseconds earlier.
  const { error: deleteError, count } = await client
    .from('artist_profiles')
    .delete({ count: 'exact' })
    .eq('artist_id', owned.artistId)
    .eq('user_id', userId);

  if (deleteError) {
    console.error('[Profile] Claim removal failed:', deleteError);
    Sentry.captureException(new Error(`artist_profiles delete failed: ${deleteError.message}`), {
      tags: { subsystem: 'artist-profile' },
      extra: { artistId: owned.artistId, slug },
    });
    return { status: 500, body: { error: 'Failed to remove this artist. Please try again.' } };
  }

  if (!count) {
    return { status: 409, body: { error: 'This artist is no longer claimed by your account.' } };
  }

  // Back to auto-discovered. Left flagged as claimed, the row would never expire and enrichment
  // would keep skipping it (see getArtistBySlug and the enrichment guard in db.ts), so the page
  // would stay frozen on the last edit of an artist who just asked to be removed.
  const { error: revertError } = await client
    .from('artists')
    .update({ match_confidence: 'unverified', source: 'auto', updated_at: new Date().toISOString() })
    .eq('id', owned.artistId);

  if (revertError) {
    // The removal itself stands — the page renders unclaimed with no profile row either way —
    // but the artist row is now in a state only a human can fix, so say so loudly.
    console.error('[Profile] Artist revert after claim removal failed:', revertError);
    Sentry.captureException(new Error(`artist revert after claim removal failed: ${revertError.message}`), {
      tags: { subsystem: 'artist-profile' },
      extra: { artistId: owned.artistId, slug },
    });
  }

  await purgeArtistCaches(owned.artistName, slug);
  console.log(`[Profile] Claim removed for "${owned.artistName}" (${slug})`);

  return { status: 200, body: { success: true } };
}

async function handleRequest(request: SignedInRequest): Promise<EndpointResult> {
  const { method, query } = request;
  const userId = request.user.userId;

  const client = getServiceClient();
  if (!client) {
    return { status: 500, body: { error: 'Database not configured' } };
  }

  // DELETE takes its slug from the query string like the other delete endpoints here — a body
  // on DELETE is inconsistently forwarded, and there's nothing else to send.
  if (method === 'DELETE') {
    const slug = query.slug;
    if (!slug) {
      return { status: 400, body: { error: 'slug is required' } };
    }
    return handleRemoveClaim(client, slug, userId);
  }

  // GET: the artist's rename request waiting for the admin, for the edit page to show.
  // POST { action: 'withdraw-rename' }: take it back.
  if (method === 'GET' || method === 'POST') {
    const slug = method === 'GET' ? query.slug : (request.body.slug as string | undefined);
    if (!slug) return { status: 400, body: { error: 'slug is required' } };
    const owned = await resolveOwnedArtist(slug, userId);
    if (!owned.ok) return { status: owned.status, body: { error: owned.error } };
    if (method === 'GET') {
      return { status: 200, body: { pendingRename: await getPendingRename(client, owned.artistId as string) } };
    }
    if (request.body.action !== 'withdraw-rename') return { status: 400, body: { error: 'Unknown action' } };
    return { status: 200, body: { withdrawn: await withdrawRename(client, owned.artistId as string) } };
  }

  // PUT from here on.
  const body = request.body as {
    slug: string;
    newSlug?: string;
    newName?: string;
    bio?: string;
    // False turns off the bio on search results entirely — no fallback to a third party.
    showBio?: boolean;
    featuredEmbed?: string | null;
    customImageUrl?: string | null;
    // Who took their photo, as one line; empty or null clears it.
    imageCredit?: unknown;
    // A `platform: 'divider'` entry is a position marker in the artist's link
    // order, not a link — it carries no URL and is stored on the profile
    // (artist_profiles.link_dividers) rather than as an artist_links row.
    links?: LinkEntry[];
    location?: { city?: string; country?: string };
    // UNS-221: the artist's page-section arrangement. Validated against the shared section
    // list before any write; stored raw (the renderer normalizes).
    sectionOrder?: string[];
  };

  const { slug } = body;
  if (!slug) {
    return { status: 400, body: { error: 'slug is required' } };
  }
  // Validated before any write, so a bad value can't leave half an update applied.
  if (body.showBio !== undefined && typeof body.showBio !== 'boolean') {
    return { status: 400, body: { error: 'showBio must be a boolean' } };
  }
  const imageCredit = cleanOneLine(body.imageCredit, MAX_CREDIT_LENGTH, 'The photo credit');
  if (imageCredit && typeof imageCredit === 'object') return { status: 400, body: { error: imageCredit.error } };
  // Behind the imageCredits flag. Only asked when a credit was sent, so an ordinary profile save
  // spends no flag read.
  if (imageCredit !== undefined && !(await canUseImageCredits(request.user.email))) {
    return { status: 403, body: { error: 'Photo credits aren’t available on Unstream yet.' } };
  }

  // Find the artist and verify ownership
  const { data: artist, error: findError } = await client
    .from('artists')
    .select('id, name, slug')
    .eq('slug', slug)
    .single();

  if (findError || !artist) {
    return { status: 404, body: { error: 'Artist not found' } };
  }

  const { data: profile, error: profileError } = await client
    .from('artist_profiles')
    .select('id, user_id, verified_at')
    .eq('artist_id', artist.id)
    .single();

  if (profileError || !profile) {
    return { status: 404, body: { error: 'Profile not found' } };
  }

  if (profile.user_id !== userId) {
    return { status: 403, body: { error: 'You do not own this profile' } };
  }

  if (!profile.verified_at) {
    return { status: 403, body: { error: 'Profile not yet verified' } };
  }

  // --- Name and page address ---
  // A real change of either waits for the admin (artist-rename.ts); everything else in this save
  // applies now. Both are checked first, so a refusal leaves the save untouched.
  let requestedSlug: string | null = null;
  if (body.newSlug && body.newSlug !== slug) {
    const newSlug = slugify(body.newSlug);
    if (!newSlug || newSlug.length < 2) {
      return { status: 400, body: { error: 'Slug must be at least 2 characters' } };
    }

    // Check if slug is already taken
    const { data: existing } = await client
      .from('artists')
      .select('id')
      .eq('slug', newSlug)
      .neq('id', artist.id)
      .single();

    if (existing || (await slugIsAnotherArtistsAlias(client, artist.id, newSlug))) {
      return { status: 409, body: { error: 'That URL slug is already taken' } };
    }
    if (newSlug !== slug) requestedSlug = newSlug;
  }

  let requestedName: string | null = null;
  let respelledName: string | null = null;
  if (body.newName && body.newName !== artist.name) {
    const newName = body.newName.trim();
    if (!newName || newName.length < 1) {
      return { status: 400, body: { error: 'Artist name cannot be empty' } };
    }
    if (newName.length > 100) {
      return { status: 400, body: { error: 'Artist name is too long' } };
    }
    if (isSameName(artist.name, newName)) {
      respelledName = newName;
    } else if (await nameBelongsToAnotherArtist(client, artist.id, newName)) {
      // A claim proves one artist; it can't be renamed into another one.
      return { status: 409, body: { error: NAME_TAKEN_ERROR } };
    } else {
      requestedName = newName;
    }
  }

  // The same name written differently isn't a rename, so it needs nobody's approval.
  if (respelledName) {
    const { error: nameError } = await client
      .from('artists')
      .update({ name: respelledName, updated_at: new Date().toISOString() })
      .eq('id', artist.id);

    if (nameError) {
      console.error('[Profile] Name update failed:', nameError);
      return { status: 500, body: { error: 'Failed to update name' } };
    }
    console.log(`[Profile] Name respelled: "${artist.name}" → "${respelledName}" for slug "${slug}"`);
  }

  let pendingRename: PendingRename | null = null;
  if (requestedName || requestedSlug) {
    pendingRename = await fileRenameRequest(client, {
      artistId: artist.id,
      userId,
      email: request.user.email,
      fromName: artist.name,
      fromSlug: slug,
      toName: requestedName,
      toSlug: requestedSlug,
    });
    await alertRenameRequested(artist.name, slug, pendingRename);
  }

  // --- Update location (city, country) ---
  // Stored on artists (not artist_profiles) so unclaimed artists can also carry
  // enrichment-discovered locations. Artist's answer overrides MB enrichment,
  // so we clear country_code whenever the artist sets country — the alpha-2
  // fallback only makes sense when there's no full country name.
  if (body.location !== undefined) {
    const locationUpdate: { city?: string | null; country?: string | null; country_code?: null; updated_at: string } = {
      updated_at: new Date().toISOString(),
    };
    if (body.location.city !== undefined) {
      const city = body.location.city.trim().slice(0, 100);
      locationUpdate.city = city || null;
    }
    if (body.location.country !== undefined) {
      const country = body.location.country.trim().slice(0, 100);
      locationUpdate.country = country || null;
      locationUpdate.country_code = null;
    }

    const { error: locationError } = await client
      .from('artists')
      .update(locationUpdate)
      .eq('id', artist.id);

    if (locationError) {
      console.error('[Profile] Location update failed:', locationError);
      return { status: 500, body: { error: 'Failed to update location' } };
    }
  }

  // --- Update bio ---
  if (body.bio !== undefined) {
    const bio = body.bio.trim().slice(0, 500) || null;
    const { error: bioError } = await client
      .from('artist_profiles')
      .update({ bio, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (bioError) {
      console.error('[Profile] Bio update failed:', bioError);
      return { status: 500, body: { error: 'Failed to update bio' } };
    }
  }

  // --- Update search-result bio visibility ---
  if (body.showBio !== undefined) {
    const { error: showBioError } = await client
      .from('artist_profiles')
      .update({ show_bio: body.showBio, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (showBioError) {
      console.error('[Profile] Bio visibility update failed:', showBioError);
      return { status: 500, body: { error: 'Failed to update bio visibility' } };
    }
  }

  // --- Update custom image ---
  if (body.customImageUrl !== undefined) {
    let imageUrl: string | null = null;
    if (body.customImageUrl) {
      try {
        const parsed = new URL(body.customImageUrl);
        if (parsed.protocol !== 'https:') {
          return { status: 400, body: { error: 'Image URL must use HTTPS' } };
        }
        imageUrl = body.customImageUrl;
      } catch {
        return { status: 400, body: { error: 'Invalid image URL' } };
      }
    }
    const { error: imageError } = await client
      .from('artist_profiles')
      .update({ custom_image_url: imageUrl, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (imageError) {
      console.error('[Profile] Image URL update failed:', imageError);
      return { status: 500, body: { error: 'Failed to update image' } };
    }
  }

  // --- Update the photo's credit ---
  if (imageCredit !== undefined) {
    const { error: creditError } = await client
      .from('artist_profiles')
      .update({ image_credit: imageCredit ?? null, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (creditError) {
      console.error('[Profile] Photo credit update failed:', creditError);
      return { status: 500, body: { error: 'Failed to update the photo credit' } };
    }
  }

  // --- Update featured embed ---
  if (body.featuredEmbed !== undefined) {
    let embed: string | null = null;

    // A non-empty value that fails validation is a rejection, not a clear —
    // report it instead of silently saving null under a "success" response
    // (see the featured-embed persistence investigation, 2026-07-31).
    if (body.featuredEmbed && body.featuredEmbed.trim()) {
      const ownedHostnames = await getOwnedLinkHostnames(client, artist.id, body.links);
      embed = sanitizeEmbed(body.featuredEmbed, ownedHostnames);

      if (!embed) {
        return {
          status: 400,
          body: {
            error: "That embed code isn't supported. Use an embed from Bandcamp, YouTube, Spotify, SoundCloud, Apple Music, Vimeo, Tidal, or a platform you've linked on this profile.",
          },
        };
      }
    }

    const { error: embedError } = await client
      .from('artist_profiles')
      .update({ featured_embed: embed, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (embedError) {
      console.error('[Profile] Embed update failed:', embedError);
      return { status: 500, body: { error: 'Failed to update embed' } };
    }
  }

  // --- Update page-section order (UNS-221) ---
  // Validated before any write, like showBio: a bad value can't leave half an update applied.
  if (body.sectionOrder !== undefined) {
    const sectionOrder = normalizeSectionOrder(body.sectionOrder);
    if (!sectionOrder) {
      return { status: 400, body: { error: 'sectionOrder must be a list of section keys' } };
    }
    const { error: sectionError } = await client
      .from('artist_profiles')
      .update({ section_order: sectionOrder, updated_at: new Date().toISOString() })
      .eq('id', profile.id);

    if (sectionError) {
      console.error('[Profile] Section order update failed:', sectionError);
      return { status: 500, body: { error: 'Failed to update section order' } };
    }
  }

  // --- Update links ---
  if (body.links !== undefined) {
    // Keep only entries we can actually store, then let buildLinkRows work out
    // the storage shape. The editor sends links and dividers as one ordered
    // list, so the artist's arrangement stays a single source of truth.
    const entries = (body.links || []).filter(l => {
      if (l.platform === DIVIDER_PLATFORM) return true;
      if (!l.platform || !l.url) return false;
      try {
        const parsed = new URL(l.url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    });

    const { links, dividers } = buildLinkRows(entries);

    // One transaction replaces the whole set. This used to be a delete followed
    // by a separate divider update and insert, which meant a failure partway
    // through left the artist with zero links and no way to recover them — see
    // supabase/migrations/20260730013000_atomic-artist-link-replace.sql.
    const { error: replaceError } = await client.rpc('replace_artist_links', {
      p_artist_id: artist.id,
      p_links: links,
      p_dividers: dividers,
    });

    if (replaceError) {
      // Loudly: the artist just tried to save their page and it didn't happen.
      // Nothing was lost (the function rolls back), but we want to know.
      console.error('[Profile] Link replace failed:', JSON.stringify(replaceError));
      Sentry.captureException(new Error(`replace_artist_links failed: ${replaceError.message}`), {
        tags: { subsystem: 'artist-profile' },
        extra: { artistId: artist.id, linkCount: links.length, dividerCount: dividers.length },
      });
      return { status: 500, body: { error: 'Failed to update links' } };
    }

    console.log(`[Profile] Updated ${links.length} links and ${dividers.length} dividers for artist "${artist.name}"`);
  }

  await purgeArtistCaches(artist.name, slug);

  return { status: 200, body: { success: true, slug, pendingRename } };
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  // Profile edits change an artist's payment links, so the token is checked against Supabase on
  // every request, and that check refuses a session that hasn't completed the account's second
  // factor (middleware.ts explains).
  auth: 'bearer',
  rateLimit: 'standard',
  jsonBody: true,
}, handleRequest));
