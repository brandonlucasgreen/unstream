// API endpoint: /api/artist-promote/assets — the Promote page's asset library
// (docs/specs/release-autopost-spec.md, "Pictures, and Instagram"). Brandon, 2026-11-02.
//
//   GET    /api/artist-promote/assets?artist={slug}          the library
//   POST   /api/artist-promote/assets?artist={slug}          upload one image: { data: base64 }
//   PUT    /api/artist-promote/assets?artist={slug}&id={id}  its credit and alt text: { credit, altText }
//   DELETE /api/artist-promote/assets?artist={slug}&id={id}  remove one
//
// The browser resizes every image to 2,048px on its long side and re-encodes it as a JPEG before
// sending it (AssetLibraryPage), which keeps a request far under a function's 6 MB body limit.
// The server trusts none of that: it reads the bytes' own header for the type and size, and
// refuses anything that isn't a JPEG or PNG within MAX_UPLOAD_BYTES.
//
// Uploads go to autopost's "Ways to support you" posts in turn, and to campaign posts the artist
// picks them for. Each may carry a credit line ({credit} in those posts) and alt text (sent to
// Buffer with the image), both optional and set after the upload (2026-12-01), behind the
// `imageCredits` flag: every answer says whether this account has them (`imageCredits`), and the
// PUT that writes them refuses an account that doesn't.

import { promoteBucketsFromEnv, fitsInstagram, scrubSafeSettingNames, storeImageBytes } from './autopost-media';
import { addAsset, listAssets, MAX_ASSETS, removeAsset, updateAssetDetails, type PromoteAsset } from './promote-assets-db';
import { cleanOneLine, MAX_ALT_TEXT_LENGTH, MAX_CREDIT_LENGTH } from '../shared/image-credit';
import { authorizePromoteRequest } from './promote-request';
import { canUseImageCredits } from './image-credits-access';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { Sentry, withSentry } from '../lib/sentry';

/** After the browser's resize, a photo is well under this. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shown(assets: PromoteAsset[], imageCredits: boolean) {
  return {
    available: true,
    max: MAX_ASSETS,
    // Whether the page offers each image's credit and alt text: the `imageCredits` gate.
    imageCredits,
    assets: assets.map(a => ({
      id: a.id, url: a.url, width: a.width, height: a.height, instagramOk: fitsInstagram(a),
      credit: imageCredits ? a.credit : null,
      altText: imageCredits ? a.altText : null,
    })),
  };
}

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  const auth = await authorizePromoteRequest(user, query);
  if ('response' in auth) return auth.response;
  const { artist } = auth;

  try {
    const imageCredits = await canUseImageCredits(user.email);
    const library = async () => shown(await listAssets(artist.id), imageCredits);
    if (method === 'GET') return { status: 200, body: await library() };

    // Only words, so no bucket needed: answered before the bucket check below.
    if (method === 'PUT') {
      if (!imageCredits) return { status: 403, body: { error: 'Image credits aren’t available on Unstream yet.' } };
      const id = query.id;
      if (!id || !UUID.test(id)) return { status: 400, body: { error: 'id is required' } };
      const credit = cleanOneLine(body.credit, MAX_CREDIT_LENGTH, 'The credit');
      const altText = cleanOneLine(body.altText, MAX_ALT_TEXT_LENGTH, 'The alt text');
      for (const value of [credit, altText]) {
        if (value && typeof value === 'object') return { status: 400, body: { error: value.error } };
      }
      const updated = await updateAssetDetails(artist.id, id, {
        credit: credit as string | null | undefined,
        altText: altText as string | null | undefined,
      });
      if (!updated) return { status: 404, body: { error: 'That image isn’t in your library' } };
      return { status: 200, body: await library() };
    }

    const buckets = promoteBucketsFromEnv();
    if ('missing' in buckets) {
      Sentry.captureMessage('[promote-assets] the media bucket is not configured', {
        level: 'error',
        tags: { area: 'release-autopost', kind: 'bucket-missing' },
        extra: { missing: buckets.missing },
      });
      return { status: 503, body: { error: 'Uploads aren’t available right now.' } };
    }
    // Half set up: uploads still work, in the cards bucket, where they expire. Worth knowing.
    if (buckets.incomplete) {
      // The literal names are for Netlify's logs; Sentry gets scrub-safe stand-ins, because its
      // secret scrubbing turns env-var names into [Filtered] (UNSTREAM-WEB-2V, 2026-12-06).
      console.warn('[promote-assets] uploads bucket missing settings:', buckets.incomplete.join(', '));
      Sentry.captureMessage('[promote-assets] the uploads bucket is only partly configured', {
        level: 'warning',
        tags: { area: 'release-autopost', kind: 'uploads-bucket-incomplete' },
        extra: {
          // Sentry scrubs the literal names; the legend for these is SCRUB_SAFE_SETTING_NAMES
          // in autopost-media.ts.
          missing: scrubSafeSettingNames(buckets.incomplete),
        },
      });
    }

    if (method === 'DELETE') {
      const id = query.id;
      if (!id) return { status: 400, body: { error: 'id is required' } };
      if (!(await removeAsset(buckets, artist.id, id, new Date()))) return { status: 404, body: { error: 'That image isn’t in your library' } };
      return { status: 200, body: await library() };
    }

    if (typeof body.data !== 'string') return { status: 400, body: { error: 'Send the image as base64 in data' } };
    const existing = await listAssets(artist.id);
    if (existing.length >= MAX_ASSETS) return { status: 400, body: { error: `Your library holds up to ${MAX_ASSETS} images. Remove one to add another.` } };

    const bytes = new Uint8Array(Buffer.from(body.data, 'base64'));
    if (bytes.length === 0) return { status: 400, body: { error: 'That image is empty' } };
    if (bytes.length > MAX_UPLOAD_BYTES) return { status: 413, body: { error: 'That image is too large. Try a smaller one.' } };

    let stored;
    try {
      stored = await storeImageBytes(buckets.current, bytes, `promote/${artist.id}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The bytes themselves: say so plainly. Anything else is ours to look into.
      if (/not a JPEG or PNG|size/.test(message)) return { status: 400, body: { error: 'Unstream can only use JPEG and PNG images.' } };
      throw error;
    }
    await addAsset({
      artistId: artist.id,
      userId: user.userId,
      storageKey: stored.key,
      url: stored.url,
      contentType: stored.contentType,
      width: stored.width,
      height: stored.height,
      byteSize: bytes.length,
    });
    return { status: 200, body: await library() };
  } catch (error) {
    Sentry.captureException(error, { tags: { area: 'release-autopost', kind: `promote-assets:${method}` }, extra: { artistId: artist.id } });
    return { status: 500, body: { error: 'Something went wrong. Try again in a moment.' } };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "public posting: sends posts to an artist's social accounts" },
  cors: 'site',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  auth: 'accountWithSecondStep',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
