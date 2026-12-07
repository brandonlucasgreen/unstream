// Release autopost images: telling what an image is and whether Instagram will take it, from the
// file itself, before Buffer finds out on publish day.

import { describe, it, expect, vi, afterEach } from 'vitest';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import {
  deleteUpload, findStoredUpload, fitsInstagram, imageSize, isWebp, jpegIfWebp, mediaBucketFromEnv, moveUploadToCurrent,
  promoteBucketsFromEnv, readStoredObject, scrubSafeSettingNames, sniffImage, storedImageStatus, uploadUrlCandidates, type PromoteBuckets,
} from '../autopost-media';

/** A PNG with just enough header: signature, then an IHDR with width and height. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/** A JPEG: SOI, an APP0 segment to skip, then a baseline SOF0 frame with its size. */
function jpeg(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, ...new Array(9).fill(0)];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof0]);
}

describe('reading an image', () => {
  it('knows a JPEG and a PNG by their first bytes, and nothing else', () => {
    expect(sniffImage(jpeg(10, 10))).toBe('image/jpeg');
    expect(sniffImage(png(10, 10))).toBe('image/png');
    expect(sniffImage(new TextEncoder().encode('RIFF....WEBP'))).toBeNull();
  });

  it('reads the size from the header', () => {
    expect(imageSize(png(1080, 1350))).toEqual({ width: 1080, height: 1350 });
    expect(imageSize(jpeg(1200, 700))).toEqual({ width: 1200, height: 700 });
  });

  it('gives up on a header it can’t read', () => {
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('WebP covers', () => {
  /** A real WebP, half transparent, as Mirlo serves some covers. */
  async function webp(width: number, height: number): Promise<Uint8Array> {
    const bytes = await sharp({ create: { width, height, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } }).webp().toBuffer();
    return new Uint8Array(bytes);
  }

  it('knows a WebP by its header', async () => {
    expect(isWebp(await webp(8, 8))).toBe(true);
    expect(isWebp(jpeg(8, 8))).toBe(false);
    expect(isWebp(png(8, 8))).toBe(false);
    expect(isWebp(new TextEncoder().encode('RIFF'))).toBe(false);
  });

  it('converts a WebP to a JPEG of the same size', async () => {
    const converted = await jpegIfWebp(await webp(600, 600));
    expect(sniffImage(converted)).toBe('image/jpeg');
    expect(imageSize(converted)).toEqual({ width: 600, height: 600 });
  });

  it('lays transparency on white rather than black', async () => {
    const converted = await jpegIfWebp(await webp(16, 16));
    const { data } = await sharp(converted).raw().toBuffer({ resolveWithObject: true });
    // Half-transparent red on white comes out light, around (228, 148, 148); on black it would be dark.
    expect(data[1]).toBeGreaterThan(100);
  });

  it('leaves a JPEG or PNG exactly as it came', async () => {
    const j = jpeg(1200, 700);
    const p = png(1080, 1350);
    expect(await jpegIfWebp(j)).toBe(j);
    expect(await jpegIfWebp(p)).toBe(p);
  });
});

describe('fitsInstagram', () => {
  it('takes 4:5 portrait to 1.91:1 landscape', () => {
    expect(fitsInstagram({ width: 1080, height: 1350 })).toBe(true);
    expect(fitsInstagram({ width: 1000, height: 1000 })).toBe(true);
    expect(fitsInstagram({ width: 1910, height: 1000 })).toBe(true);
    expect(fitsInstagram({ width: 1000, height: 1300 })).toBe(false);
    expect(fitsInstagram({ width: 2000, height: 1000 })).toBe(false);
  });
});

describe('mediaBucketFromEnv', () => {
  const env = {
    SOCIAL_CARDS_BUCKET: 'unstream-social-cards',
    SOCIAL_CARDS_PUBLIC_BASE_URL: 'https://cards.unstream.stream/',
    R2_ACCOUNT_ID: 'acct',
    SOCIAL_CARDS_R2_ACCESS_KEY_ID: 'key',
    SOCIAL_CARDS_R2_SECRET_ACCESS_KEY: 'secret',
  };

  it('reads the social cards’ bucket settings', () => {
    expect(mediaBucketFromEnv(env)).toMatchObject({ name: 'unstream-social-cards', publicBaseUrl: 'https://cards.unstream.stream' });
  });

  it('names every missing setting', () => {
    expect(mediaBucketFromEnv({ ...env, R2_ACCOUNT_ID: '', SOCIAL_CARDS_R2_SECRET_ACCESS_KEY: undefined }))
      .toEqual({ missing: ['R2_ACCOUNT_ID', 'SOCIAL_CARDS_R2_SECRET_ACCESS_KEY'] });
  });
});

describe('storedImageStatus', () => {
  const url = 'https://cards.unstream.stream/promote/artist-1/u.jpg';
  afterEach(() => vi.unstubAllGlobals());

  it('tells a missing object from a present one, and a network error from both', async () => {
    const answer = (status: number) => vi.fn().mockResolvedValue(new Response(null, { status }));
    vi.stubGlobal('fetch', answer(200));
    expect(await storedImageStatus(url)).toBe('ok');
    vi.stubGlobal('fetch', answer(404));
    expect(await storedImageStatus(url)).toBe('missing');
    vi.stubGlobal('fetch', answer(503));
    expect(await storedImageStatus(url)).toBe('unknown');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')));
    expect(await storedImageStatus(url)).toBe('unknown');
  });
});

// Dec 2026: uploads moved out of the cards bucket, whose 30-day expiry was deleting them.
describe('promoteBucketsFromEnv', () => {
  const cards = {
    SOCIAL_CARDS_BUCKET: 'unstream-social-cards',
    SOCIAL_CARDS_PUBLIC_BASE_URL: 'https://cards.unstream.stream',
    R2_ACCOUNT_ID: 'acct',
    SOCIAL_CARDS_R2_ACCESS_KEY_ID: 'key',
    SOCIAL_CARDS_R2_SECRET_ACCESS_KEY: 'secret',
  };
  const own = {
    PROMOTE_ASSETS_BUCKET: 'unstream-promote-assets',
    PROMOTE_ASSETS_PUBLIC_BASE_URL: 'https://assets.unstream.stream/',
    PROMOTE_ASSETS_R2_ACCESS_KEY_ID: 'pkey',
    PROMOTE_ASSETS_R2_SECRET_ACCESS_KEY: 'psecret',
  };

  it('falls back to the cards bucket, as before the split, while the uploads bucket isn’t set', () => {
    const buckets = promoteBucketsFromEnv(cards);
    expect(buckets).toMatchObject({ current: { name: 'unstream-social-cards' }, legacy: null });
    expect(buckets).not.toHaveProperty('incomplete');
  });

  it('uses the uploads bucket once set, with the cards bucket behind it for the switch', () => {
    expect(promoteBucketsFromEnv({ ...cards, ...own })).toEqual({
      current: { name: 'unstream-promote-assets', publicBaseUrl: 'https://assets.unstream.stream', accountId: 'acct', accessKeyId: 'pkey', secretAccessKey: 'psecret' },
      legacy: expect.objectContaining({ name: 'unstream-social-cards', accessKeyId: 'key' }),
    });
  });

  it('works without the cards bucket once the uploads bucket is set', () => {
    expect(promoteBucketsFromEnv({ R2_ACCOUNT_ID: 'acct', ...own })).toMatchObject({ current: { name: 'unstream-promote-assets' }, legacy: null });
  });

  it('has nothing behind it when both settings name the same bucket', () => {
    expect(promoteBucketsFromEnv({ ...cards, ...own, PROMOTE_ASSETS_BUCKET: 'unstream-social-cards' })).toMatchObject({ legacy: null });
  });

  it('keeps uploads working, and names what’s missing, when the uploads bucket is half set up', () => {
    expect(promoteBucketsFromEnv({ ...cards, PROMOTE_ASSETS_BUCKET: 'unstream-promote-assets' })).toEqual({
      current: expect.objectContaining({ name: 'unstream-social-cards' }),
      legacy: null,
      incomplete: ['PROMOTE_ASSETS_PUBLIC_BASE_URL', 'PROMOTE_ASSETS_R2_ACCESS_KEY_ID', 'PROMOTE_ASSETS_R2_SECRET_ACCESS_KEY'],
    });
  });

  it('names the missing settings when there’s no bucket at all', () => {
    expect(promoteBucketsFromEnv({})).toEqual({ missing: expect.arrayContaining(['SOCIAL_CARDS_BUCKET']) });
    expect(promoteBucketsFromEnv({ PROMOTE_ASSETS_BUCKET: 'x' })).toEqual({ missing: expect.arrayContaining(['PROMOTE_ASSETS_PUBLIC_BASE_URL', 'R2_ACCOUNT_ID']) });
  });
});

// UNSTREAM-WEB-2T/2V: Sentry's secret scrubbing turned `extra: { missing }` — the bucket
// env-var names, which read like secret names — into [Filtered], and the warning said nothing
// about what to set. These stand-ins must dodge all its patterns.
describe('scrubSafeSettingNames', () => {
  const scrubTokens = /secret|passwd|pass|token|auth|csrf|session|creden|\bkey\b|api[-_]key|url/i;

  it('maps every bucket setting name to one without a scrub match, keeping the two prefixes apart', () => {
    const names = [
      'SOCIAL_CARDS_BUCKET', 'SOCIAL_CARDS_PUBLIC_BASE_URL',
      'SOCIAL_CARDS_R2_ACCESS_KEY_ID', 'SOCIAL_CARDS_R2_SECRET_ACCESS_KEY',
      'PROMOTE_ASSETS_BUCKET', 'PROMOTE_ASSETS_PUBLIC_BASE_URL',
      'PROMOTE_ASSETS_R2_ACCESS_KEY_ID', 'PROMOTE_ASSETS_R2_SECRET_ACCESS_KEY',
    ];
    const safe = scrubSafeSettingNames(names);
    expect(safe).toHaveLength(names.length);
    expect(new Set(safe).size).toBe(names.length); // distinct, so the list still says which
    for (const s of safe) expect(s).not.toMatch(scrubTokens);
  });

  it('strikes the sensitive words out of a name the table doesn’t know, rather than losing it', () => {
    expect(scrubSafeSettingNames(['R2_ACCOUNT_ID'])).toEqual(['R2_ACCOUNT_ID']);
    const [masked] = scrubSafeSettingNames(['SOMETHING_R2_SECRET_ACCESS_KEY']);
    expect(masked).not.toMatch(/SECRET|KEY/);
  });
});

describe('finding an upload during the switch', () => {
  const bucket = (name: string, host: string) => ({ name, publicBaseUrl: `https://${host}`, accountId: 'acct', accessKeyId: 'k', secretAccessKey: 's' });
  const buckets: PromoteBuckets = {
    current: bucket('unstream-promote-assets', 'assets.unstream.stream'),
    legacy: bucket('unstream-social-cards', 'cards.unstream.stream'),
  };
  const upload = { url: 'https://cards.unstream.stream/promote/a/h.jpg', storageKey: 'promote/a/h.jpg' };
  const moved = 'https://assets.unstream.stream/promote/a/h.jpg';
  const urlOf = (input: unknown) => (input instanceof Request ? input.url : String(input));
  afterEach(() => vi.unstubAllGlobals());

  it('tries the row’s address, then each bucket, once each', () => {
    expect(uploadUrlCandidates(buckets, upload)).toEqual([upload.url, moved]);
    expect(uploadUrlCandidates(buckets, { ...upload, url: moved })).toEqual([moved, upload.url]);
    expect(uploadUrlCandidates({ current: buckets.legacy!, legacy: null }, upload)).toEqual([upload.url]);
  });

  it('answers with the first address that has it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => new Response(null, { status: urlOf(input) === moved ? 200 : 404 })));
    expect(await findStoredUpload(buckets, upload)).toEqual({ status: 'ok', url: moved });
  });

  it('says missing only when every address says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await findStoredUpload(buckets, upload)).toEqual({ status: 'missing' });
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => new Response(null, { status: urlOf(input) === moved ? 503 : 404 })));
    expect(await findStoredUpload(buckets, upload)).toEqual({ status: 'unknown', url: upload.url });
  });

  it('deletes an upload from both buckets, and only an upload', async () => {
    const fetchMock = vi.fn(async (_input: unknown) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await deleteUpload(buckets, 'promote/a/h.jpg');
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).toEqual([
      'https://acct.r2.cloudflarestorage.com/unstream-promote-assets/promote/a/h.jpg',
      'https://acct.r2.cloudflarestorage.com/unstream-social-cards/promote/a/h.jpg',
    ]);
    await expect(deleteUpload(buckets, 'autopost/h.jpg')).rejects.toThrow('not an upload');
  });

  it('reads an object’s bytes through the S3 API, or null when it’s gone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
    expect(await readStoredObject(buckets.legacy!, 'promote/a/h.jpg')).toEqual(new Uint8Array([1, 2, 3]));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await readStoredObject(buckets.legacy!, 'promote/a/h.jpg')).toBeNull();
  });

  describe('moving an upload into its own bucket', () => {
    const bytes = png(1080, 1080);
    const key = `promote/a/${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.png`;
    const target = `https://assets.unstream.stream/${key}`;

    /** R2 as it stands: `cards` holds the object or not; the uploads bucket fills on a PUT. */
    function stubR2(cards: Uint8Array | null, inUploads = false) {
      const calls: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
        const method = input instanceof Request ? input.method : init?.method ?? 'GET';
        const url = urlOf(input);
        calls.push(`${method} ${url}`);
        if (method === 'HEAD' && url.startsWith('https://assets.unstream.stream/')) {
          return inUploads ? new Response(null, { status: 200, headers: { 'content-type': 'image/png' } }) : new Response(null, { status: 404 });
        }
        if (method === 'GET' && url.includes('/unstream-social-cards/')) return cards ? new Response(cards, { status: 200 }) : new Response(null, { status: 404 });
        if (method === 'PUT' && url.includes('/unstream-promote-assets/')) {
          inUploads = true;
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 500 });
      }));
      return calls;
    }

    it('copies it under the same key and answers with its new address', async () => {
      const calls = stubR2(bytes);
      expect(await moveUploadToCurrent(buckets, key)).toEqual({ status: 'moved', url: target });
      expect(calls).toContain(`PUT https://acct.r2.cloudflarestorage.com/unstream-promote-assets/${key}`);
    });

    it('copies nothing when the uploads bucket already has it', async () => {
      const calls = stubR2(null, true);
      expect(await moveUploadToCurrent(buckets, key)).toEqual({ status: 'moved', url: target });
      expect(calls).toEqual([`HEAD ${target}`]);
    });

    it('says lost when the cards bucket already deleted it', async () => {
      stubR2(null);
      expect(await moveUploadToCurrent(buckets, key)).toEqual({ status: 'lost' });
    });

    it('refuses bytes that don’t match the key', async () => {
      stubR2(png(1200, 1200));
      await expect(moveUploadToCurrent(buckets, key)).rejects.toThrow(`moved ${key} as`);
    });
  });
});
