// API endpoint: GET /api/social-card/{artistSlug}/{slide}.png?platform={id}&release={releaseSlug}
//
// KEPT ONLY FOR POSTS ALREADY IN BUFFER. The weekly generator now draws the cards itself when it
// schedules the week and uploads them to R2 (scripts/social-cards.ts), so nothing new points
// here. Posts scheduled before that, up to two weeks out, and Instagram drafts from before
// INSTAGRAM_DRAFTS_BEFORE still do, and Buffer fetches them on publish day. Remove this function,
// its test, its netlify.toml route and [functions] block, loadCardAssetsWith, and the image hosts
// only it fetches from ALLOWED_OUTBOUND_HOSTNAMES two weeks after the first Monday run that used
// R2, once no draft in Buffer still points here.
//
// One slide of an indie spotlight's Instagram carousel, drawn on request from the artist's
// Unstream data: the same artist row, profile, links and catalogue /api/artist-page reads, and
// payouts from the platform registry. scripts/generate-social-posts.ts wrote these URLs into
// Buffer, and Buffer fetches them when the post publishes.
//
// The platform and release come from the URL because the generator picked them when it wrote
// the caption (see socialCardUrl). They are checked here against the artist's own data, so a URL
// can only ever draw something true: a platform the artist links to and a release in their
// catalogue there. Only claimed artists get cards, the same pool the indie spotlights draw from;
// prominent artists never reshared, and a press photo is least defensible for them.
//
// The payout is the registry's everyday figure even on Bandcamp Friday. A slide is cached for a
// month and drawn at a time nobody controls, so it can't carry a date-dependent claim; the
// caption says when it's Bandcamp Friday.

import { readFileSync } from 'fs';
import { join } from 'path';
import { getArtistProfileBySlug, getArtistReleases } from './db';
import { isUrlHostnameAllowed } from './middleware';
import { resolvesToPublicAddress, safeHostname } from './safe-fetch';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';
import { PLATFORMS } from '../shared/platform-registry';
import {
  cardImageUrl,
  cardSlides,
  isSearchUrl,
  photoSource,
  pickCatalogueRelease,
  CARD_SLIDES,
  type CardData,
  type CardSlide,
} from '../shared/social-card';
import {
  CARD_FONT_FILES,
  loadCardAssetsWith,
  renderSocialCard,
  sniffImageType,
  type CardImage,
} from '../../scripts/social-card-render';

// The renderer finds its fonts through import.meta.url, which is empty in this function's bundle:
// Netlify builds it as CommonJS despite "type": "module". So they're found through __dirname and
// require instead. netlify.toml's included_files puts scripts/social-card-fonts/ in the zip at the
// same place relative to this file as in the repo, and external_node_modules ships resvg whole,
// so both paths hold deployed and under vitest, which provides the same globals. (Checked by
// bundling with zip-it-and-ship-it and rendering from the unzipped folder. The bundler's warning
// that import.meta will be empty is about the renderer's own loader, which this replaces.)
loadCardAssetsWith(() => ({
  fonts: CARD_FONT_FILES.map(file => readFileSync(join(__dirname, '..', '..', 'scripts', 'social-card-fonts', file))),
  wasm: readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')),
}));

/** A month at the CDN. The URL pins the platform and release, so the slide doesn't go stale. */
const IMAGE_CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=86400',
  'CDN-Cache-Control': 'public, s-maxage=2592000, stale-while-revalidate=86400',
};

/** "Nothing to draw" is an answer, so it's cached, but briefly: the artist may add the missing piece. */
const MISS_CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=300',
  'CDN-Cache-Control': 'public, s-maxage=300',
};

/** The database or an image host didn't answer. Never cached: that isn't "nothing to draw". */
const FAILURE_HEADERS = { 'Cache-Control': 'no-store' };

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 8000;

function notFound(reason: string): EndpointResult {
  return { status: 404, body: { error: reason }, headers: MISS_CACHE_HEADERS };
}

function unavailable(reason: string): EndpointResult {
  return { status: 502, body: { error: reason }, headers: FAILURE_HEADERS };
}

type ImageResult = { image: CardImage } | { missing: string } | { failed: string };

/**
 * An image for a slide, or why there isn't one. "Missing" is a definite answer (no such file, or
 * a format the renderer can't decode); "failed" means the host didn't answer properly.
 */
async function fetchCardImage(storedUrl: string): Promise<ImageResult> {
  const url = cardImageUrl(storedUrl);
  // The stored URL can be one a claimed artist typed in (custom_image_url), so this check is
  // what stands between it and a request to anywhere.
  if (!isUrlHostnameAllowed(url)) return { missing: 'Image host not allowed' };
  // The allowlist reads the name, and passes any host with a `faircamp` label; a name can
  // resolve anywhere, so the addresses it resolves to have to be public too (safe-fetch.ts).
  // "Failed", not "missing": a name that didn't resolve just now may tomorrow, and a failure
  // isn't cached.
  if (!(await resolvesToPublicAddress(safeHostname(url)))) return { failed: 'Image fetch failed' };

  let res: Response;
  try {
    // redirect: 'error' so a redirect can't take the request off the allowlist.
    res = await fetch(url, {
      headers: { Accept: 'image/jpeg, image/png' },
      redirect: 'error',
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
    });
  } catch {
    // One answer for every failure: this endpoint is anonymous, and the error's own text or
    // the host's status code told a caller what was listening at an address they had chosen.
    return { failed: 'Image fetch failed' };
  }
  if (res.status === 404 || res.status === 410) return { missing: 'Image not found' };
  if (!res.ok) return { failed: 'Image fetch failed' };

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) return { missing: 'Image too large' };
  const mimeType = sniffImageType(bytes);
  if (!mimeType) return { missing: 'Image is not a JPEG or PNG' };
  return { image: { mimeType, bytes } };
}

const PATH_PATTERN = new RegExp(`/api/social-card/([a-z0-9-]{1,100})/(${CARD_SLIDES.join('|')})\\.png$`);

async function handleRequest({ path, query }: PublicRequest): Promise<EndpointResult> {
  const match = path.match(PATH_PATTERN);
  const platformId = query.platform ?? '';
  const releaseSlug = query.release ?? null;
  const platformMeta = PLATFORMS[platformId];
  if (!match || !platformMeta || (releaseSlug !== null && !/^[a-z0-9-]{1,200}$/.test(releaseSlug))) {
    return { status: 400, body: { error: 'Invalid card URL' } };
  }
  const [, artistSlug, slideName] = match;
  const slide = slideName as CardSlide;

  const { bundle, failed } = await getArtistProfileBySlug(artistSlug);
  if (failed) return unavailable('Artist lookup failed');
  if (!bundle) return notFound('Artist not found');

  const { artist, profile, links } = bundle;
  // Same claimed test as /api/artist-page and the artist-page-static edge function.
  if (artist.match_confidence !== 'claimed' || !profile?.verified_at) return notFound('Cards are for claimed artists');
  if (!links.some(l => l.platform === platformId && !isSearchUrl(l.url))) return notFound('Artist has no link on this platform');

  let release: CardData['release'] = null;
  if (slide === 'record') {
    if (!releaseSlug) return notFound('No release named');
    const { releases } = await getArtistReleases(artist.id, 60);
    const found = releases.find(r =>
      r.slug === releaseSlug && r.status === 'released' && r.sources.some(s => s.platform === platformId)
    );
    if (!found) return notFound('Release not found on this platform');
    // "Latest" by the rule the caption used. If the artist has put out something newer since the
    // post was written, the slide stops calling this one their latest, which is still true.
    const picked = pickCatalogueRelease(releases, platformId);
    release = {
      title: found.title.trim(),
      type: found.releaseType,
      latest: !!picked?.latest && picked.slug === found.slug,
      artworkUrl: found.artworkUrl,
    };
  }

  const data: CardData = {
    artistName: artist.name,
    location: artist.city || artist.country || null,
    platform: { id: platformId, name: platformMeta.name, payout: platformMeta.payoutPercent ?? null },
    release,
    // The artist page's choice: their own image when they've set one.
    imageUrl: profile.custom_image_url || artist.image_url || null,
  };
  if (!cardSlides(data).includes(slide)) return notFound('Nothing to draw on this slide');

  let image: CardImage | null = null;
  const imageUrl = slide === 'record' ? data.release!.artworkUrl! : slide === 'photo' ? data.imageUrl! : null;
  if (imageUrl) {
    // A photo goes on a slide only when the credit line can say where it came from.
    if (slide === 'photo' && !photoSource(imageUrl)) return notFound('Photo has no known source to credit');
    const result = await fetchCardImage(imageUrl);
    if ('failed' in result) {
      console.warn(`[social-card] ${artistSlug}/${slide}: ${result.failed}`);
      return unavailable(result.failed);
    }
    if ('missing' in result) return notFound(result.missing);
    image = result.image;
  }

  try {
    const png = await renderSocialCard(slide, data, image);
    return {
      status: 200,
      raw: Buffer.from(png).toString('base64'),
      headers: { ...IMAGE_CACHE_HEADERS, 'Content-Type': 'image/png' },
      isBase64Encoded: true,
    };
  } catch (error) {
    Sentry.captureException(error, { tags: { slug: artistSlug, slide }, extra: { context: 'social-card.render' } });
    console.error('[social-card] render failed:', error);
    return { status: 500, body: { error: 'Render failed' }, headers: FAILURE_HEADERS };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'renders images for social posts' },
  cors: 'none',
  // An image fetcher may check the type with HEAD before downloading; the wrapper answers it as a GET.
  methods: ['GET'],
  auth: 'none',
  // 'lenient', not 'standard': the weekly generator used to render every card once to check it,
  // from one IP and in the same minute as its /api/artist-page reads, and 'standard' is one
  // 30/min bucket shared by both. The other callers are Buffer and the CDN in front of this, so
  // the limit only bites someone rendering cards in a loop.
  rateLimit: 'lenient',
  jsonBody: false,
}, handleRequest));
