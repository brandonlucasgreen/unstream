// Release autopost: images, kept where Buffer can fetch them (docs/specs/release-autopost-spec.md,
// "Pictures" and "Storage").
//
// **Buffer fetches a post's image on the day it publishes, not when the post is created**
// (scripts/CLAUDE.md, "Social posts": a missing image fails the post). Bandcamp deletes old files, and a
// post goes to Buffer up to three days ahead. So every image is copied into the public R2 bucket
// the weekly social cards already use when its post is pushed, and Buffer gets that copy.
//
// **All media goes through this file.** When Buffer's own media library takes uploads through
// its API, moving there is a change to this file alone (spec, "Later: Buffer's media library").
//
// The bucket settings are the social cards' own variables (scripts/social-cards.ts,
// `cardBucketFromEnv`). That module isn't imported because it pulls in the card renderer and
// its WebAssembly, which this function has no use for.

import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { isUrlHostnameAllowed } from './middleware';
import { safeFetch } from './safe-fetch';
import { cardImageUrl } from '../shared/social-card';

export interface MediaBucket {
  name: string;
  publicBaseUrl: string;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const BUCKET_ENV: Record<keyof MediaBucket, string> = {
  name: 'SOCIAL_CARDS_BUCKET',
  publicBaseUrl: 'SOCIAL_CARDS_PUBLIC_BASE_URL',
  accountId: 'R2_ACCOUNT_ID',
  accessKeyId: 'SOCIAL_CARDS_R2_ACCESS_KEY_ID',
  secretAccessKey: 'SOCIAL_CARDS_R2_SECRET_ACCESS_KEY',
};

/** The bucket, or the names of the settings that are missing. */
export function mediaBucketFromEnv(env: Record<string, string | undefined> = process.env): MediaBucket | { missing: string[] } {
  const missing = Object.values(BUCKET_ENV).filter(name => !env[name]?.trim());
  if (missing.length > 0) return { missing };
  const read = (key: keyof MediaBucket) => env[BUCKET_ENV[key]]!.trim();
  return {
    name: read('name'),
    publicBaseUrl: read('publicBaseUrl').replace(/\/+$/, ''),
    accountId: read('accountId'),
    accessKeyId: read('accessKeyId'),
    secretAccessKey: read('secretAccessKey'),
  };
}

export interface StoredImage {
  url: string;
  width: number;
  height: number;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
/** A year, never revalidated: a key is the hash of its bytes, so they never change. */
const CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** Instagram takes 4:5 (portrait) to 1.91:1 (landscape). */
export function fitsInstagram(image: { width: number; height: number }): boolean {
  if (!image.width || !image.height) return false;
  const ratio = image.width / image.height;
  return ratio >= 0.8 && ratio <= 1.91;
}

/** JPEG or PNG by their first bytes; anything else is refused (a copied WebP cover is converted first). */
export function sniffImage(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  return null;
}

/** WebP by its header: "RIFF", four bytes of length, then "WEBP". */
export function isWebp(bytes: Uint8Array): boolean {
  return bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

/**
 * A WebP cover as a JPEG; anything else comes back untouched. Mirlo serves some covers only as
 * WebP (its `mirlo-images/` paths, which `cardImageUrl` doesn't rewrite), and Instagram through
 * Buffer takes JPEG or PNG. Transparency is laid on white, since JPEG has none.
 *
 * sharp is imported here, not at the top, so the functions that share this file without ever
 * meeting a WebP don't load its native binary.
 */
export async function jpegIfWebp(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isWebp(bytes)) return bytes;
  const { default: sharp } = await import('sharp');
  const jpeg = await sharp(bytes).flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  return new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
}

/** Width and height from the file's own header, or null when it can't be read. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (sniffImage(bytes) === 'image/png') {
    // The IHDR chunk always comes first: width and height at bytes 16 and 20.
    if (bytes.length < 24) return null;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (sniffImage(bytes) === 'image/jpeg') {
    // Walk the segments to the first start-of-frame marker, which holds the dimensions.
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      const length = view.getUint16(i + 2);
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
      i += 2 + length;
    }
  }
  return null;
}

/**
 * Copy an image (a release cover or the artist's photo, from a database row) into R2 and return
 * its public URL and size.
 *
 * A WebP is converted to JPEG first; JPEG and PNG are stored as they came.
 *
 * Throws, saying why, when it can't: a host off the allowlist, a 404, something that isn't a
 * JPEG, PNG or WebP, or an upload that doesn't come back from the public address the way Buffer will
 * fetch it. The caller then posts without the image, or skips Instagram.
 */
export async function storeImageFromUrl(bucket: MediaBucket, sourceUrl: string): Promise<StoredImage> {
  // Bandcamp's full-size rendition, and Mirlo's JPEG one, as the social cards use.
  const url = cardImageUrl(sourceUrl);
  if (!isUrlHostnameAllowed(url)) throw new Error(`image host not allowed: ${url}`);

  // safeFetch because the URL came from the database: it re-checks every redirect hop.
  const res = await safeFetch(url, FETCH_TIMEOUT_MS, { Accept: 'image/jpeg, image/png' });
  if (!res) throw new Error(`image refused or unreachable: ${url}`);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`image host returned ${res.status} for ${url}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`image too large: ${url}`);
  try {
    const stored = await storeImageBytes(bucket, await jpegIfWebp(bytes), 'autopost');
    return { url: stored.url, width: stored.width, height: stored.height };
  } catch (error) {
    // With the source, so Sentry says which cover or photo it was.
    throw new Error(`${error instanceof Error ? error.message : String(error)}: ${url}`);
  }
}

export interface StoredObject extends StoredImage {
  key: string;
  contentType: 'image/jpeg' | 'image/png';
}

function r2Client(bucket: MediaBucket) {
  return new AwsClient({ accessKeyId: bucket.accessKeyId, secretAccessKey: bucket.secretAccessKey, service: 's3', region: 'auto' });
}

function objectUrls(bucket: MediaBucket, key: string) {
  const uploadUrl = `https://${bucket.accountId}.r2.cloudflarestorage.com/${bucket.name}/${key}`;
  const publicUrl = `${bucket.publicBaseUrl}/${key}`;
  if (!isUrlHostnameAllowed(uploadUrl) || !isUrlHostnameAllowed(publicUrl)) {
    throw new Error(`media bucket host not allowed: ${bucket.publicBaseUrl}`);
  }
  return { uploadUrl, publicUrl };
}

/**
 * Store an image's bytes under `{prefix}/{hash}.{ext}` and return where it is. The bytes are
 * checked first: a JPEG or PNG whose size can be read, or it throws saying why.
 *
 * Copied covers use the prefix `autopost`; an artist's uploads use `promote/{artistId}`, so
 * removing one artist's upload can never take away a file another artist (or a cover) uses.
 */
export async function storeImageBytes(bucket: MediaBucket, bytes: Uint8Array, prefix: string): Promise<StoredObject> {
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('image too large');
  const mimeType = sniffImage(bytes);
  if (!mimeType) throw new Error('image is not a JPEG or PNG');
  const size = imageSize(bytes);
  if (!size) throw new Error('couldn’t read the image’s size');

  // Keyed by content, so an image posted every month is stored once.
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const key = `${prefix}/${hash}.${mimeType === 'image/png' ? 'png' : 'jpg'}`;
  const { uploadUrl, publicUrl } = objectUrls(bucket, key);

  const upload = await r2Client(bucket).fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mimeType, 'Cache-Control': CACHE_CONTROL },
    body: bytes,
  });
  if (!upload.ok) {
    const reason = (await upload.text()).match(/<Code>([^<]+)<\/Code>/)?.[1];
    throw new Error(`R2 upload returned ${upload.status}${reason ? ` ${reason}` : ''}`);
  }
  await upload.body?.cancel();

  // Fetched back from the public address, as Buffer will on publish day, so a misconfigured
  // domain is found now rather than as a failed post.
  const check = await fetch(publicUrl, { method: 'HEAD', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (check.status !== 200 || check.headers.get('content-type') !== mimeType) {
    throw new Error(`${publicUrl} answered ${check.status} ${check.headers.get('content-type') ?? 'with no content type'}`);
  }
  return { key, url: publicUrl, contentType: mimeType, ...size };
}

/**
 * Whether an image already in the bucket still answers at its public address, asked just before
 * Buffer is handed it. An artist's upload is stored once and never written again, so if it goes
 * missing from the bucket (Dec 2026: uploads about 30 days old started answering with an error,
 * while re-copied covers kept working), Buffer only says "Image could not be read from its URL"
 * for every channel. This names the real cause instead.
 *
 * `missing` only on an answer that says so (404, 410, 403): a timeout or network error is
 * `unknown`, and the caller hands the image over as before rather than dropping it on a guess.
 */
export async function storedImageStatus(url: string): Promise<'ok' | 'missing' | 'unknown'> {
  if (!isUrlHostnameAllowed(url)) return 'unknown';
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    await res.body?.cancel();
    if (res.ok) return 'ok';
    return res.status === 404 || res.status === 410 || res.status === 403 ? 'missing' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Delete a stored object for good (spec, "Deleting has to be real"). Only for an artist's own
 * uploads: copied covers are shared by hash and never deleted one by one. A 404 counts as done.
 */
export async function deleteStoredObject(bucket: MediaBucket, key: string): Promise<void> {
  if (!key.startsWith('promote/')) throw new Error(`refusing to delete ${key}: not an upload`);
  const { uploadUrl } = objectUrls(bucket, key);
  const res = await r2Client(bucket).fetch(uploadUrl, { method: 'DELETE' });
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`R2 delete returned ${res.status}`);
}
