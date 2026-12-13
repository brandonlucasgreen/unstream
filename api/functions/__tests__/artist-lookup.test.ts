// GET /api/artist — the artist read behind the profile editor (and search's artist links).
//
// What this locks: the editor's read (`fresh=1`) is never stored by the CDN. On 2026-12-13 an
// expired purge token left the 60-second cached copy in place after every save, so the editor
// reloaded the old profile, and saving that form wrote the old values back over the new ones.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getArtistBySlug: vi.fn(),
  resolveArtistSlugAlias: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock('../db', () => ({
  getArtistBySlug: mocks.getArtistBySlug,
  resolveArtistSlugAlias: mocks.resolveArtistSlugAlias,
}));

vi.mock('../ratelimit', () => ({
  checkRateLimit: mocks.checkRateLimit,
  getClientIp: () => '203.0.113.1',
}));

vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: vi.fn(), captureMessage: vi.fn() },
}));

import { handler } from '../artist-lookup';
import { answered } from './answered';

const call = (query: Record<string, string>) =>
  answered(handler({ httpMethod: 'GET', queryStringParameters: query, headers: {} }));

describe('GET /api/artist', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.checkRateLimit.mockResolvedValue({ limited: false });
    mocks.resolveArtistSlugAlias.mockResolvedValue({ canonical: null, failed: false });
    mocks.getArtistBySlug.mockResolvedValue({ name: 'Mono', platforms: [] });
  });

  it('lets the CDN hold the ordinary read, under the tag a save purges', async () => {
    const res = await call({ slug: 'mono' });

    expect(res.statusCode).toBe(200);
    expect(res.headers?.['CDN-Cache-Control']).toContain('s-maxage=60');
    expect(res.headers?.['Cache-Tag']).toBe('artist-mono');
  });

  it('answers the editor read uncached, with nothing for the CDN to store', async () => {
    const res = await call({ slug: 'mono', fresh: '1' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).name).toBe('Mono');
    expect(res.headers?.['Cache-Control']).toBe('no-store');
    expect(res.headers?.['CDN-Cache-Control']).toBeUndefined();
    expect(res.headers?.['Cache-Tag']).toBeUndefined();
  });
});
