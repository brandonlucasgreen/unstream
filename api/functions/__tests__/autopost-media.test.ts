// Release autopost images: telling what an image is and whether Instagram will take it, from the
// file itself, before Buffer finds out on publish day.

import { describe, it, expect, vi, afterEach } from 'vitest';
import sharp from 'sharp';
import { fitsInstagram, imageSize, isWebp, jpegIfWebp, mediaBucketFromEnv, sniffImage, storedImageStatus } from '../autopost-media';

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
