// An artist's logo through /api/page-style: what is stored, what is refused, and that a replaced or
// removed file is deleted (api/functions/page-logo.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  onPlan: true,
  saveFails: false,
  events: [] as string[],
  buckets: vi.fn(),
  store: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('../db', () => ({
  getClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.row, error: null }) }) }),
      upsert: async (row: Record<string, unknown>) => {
        if (mocks.saveFails) return { error: { message: 'down' } };
        mocks.row = { ...mocks.row, ...row };
        return { error: null };
      },
    }),
  }),
  resolveOwnedArtist: async () => ({ ok: true, status: 200, artistId: 'artist-1', artistName: 'The Band' }),
}));
vi.mock('../artist-plan-db', () => ({ artistPlanOpenTo: async () => true, hasArtistPlan: async () => mocks.onPlan }));
vi.mock('../middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('../middleware')>()),
  authenticateBearer: async () => ({ userId: 'user-1', email: 'artist@example.com' }),
}));
vi.mock('../ratelimit', () => ({ checkRateLimit: async () => ({ limited: false }), getClientIp: () => '127.0.0.1' }));
vi.mock('../purge-cache', () => ({ purgeCacheTags: async () => { mocks.events.push('purge'); } }));
vi.mock('../autopost-media', async importOriginal => ({
  ...(await importOriginal<typeof import('../autopost-media')>()),
  promoteBucketsFromEnv: mocks.buckets,
  storeImageBytes: mocks.store,
  deleteUpload: async (_buckets: unknown, key: string) => { mocks.events.push(`delete ${key}`); },
}));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: mocks.captureException, captureMessage: vi.fn() },
}));

import { handler } from '../page-style';

/** Enough of a PNG for its type and size to be read. */
function png(width: number, height: number): string {
  const bytes = Buffer.alloc(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47]);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString('base64');
}

async function save(change: Record<string, unknown>) {
  const res = await (handler as unknown as (event: unknown) => Promise<{ statusCode: number; body: string }>)({
    httpMethod: 'PUT',
    headers: { authorization: 'Bearer token' },
    queryStringParameters: {},
    body: JSON.stringify({ slug: 'the-band', accentColor: null, ...change }),
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

beforeEach(() => {
  mocks.row = null;
  mocks.onPlan = true;
  mocks.saveFails = false;
  mocks.events = [];
  mocks.captureException.mockClear();
  mocks.buckets.mockReturnValue({ current: { name: 'uploads' }, legacy: null });
  mocks.store.mockReset().mockImplementation(async (_bucket, _bytes, prefix: string) => (
    { key: `${prefix}/new.png`, url: `https://assets.example/${prefix}/new.png`, width: 600, height: 200, contentType: 'image/png' }));
  vi.stubEnv('SOCIAL_CARDS_BUCKET', 'cards');
});

const old = { accent_color: 'teal', logo_url: 'https://assets.example/old.png', logo_key: 'logo/artist-1/old.png', logo_width: 10, logo_height: 10 };

describe('a logo', () => {
  it('is stored and shown', async () => {
    const res = await save({ logo: png(600, 200) });
    expect(res).toEqual({
      status: 200,
      body: { style: { accentColor: null, logo: { url: 'https://assets.example/logo/artist-1/new.png', width: 600, height: 200 } } },
    });
    expect(mocks.row).toMatchObject({ logo_key: 'logo/artist-1/new.png' });
  });

  it('stays when only the color is saved', async () => {
    mocks.row = { ...old };
    expect((await save({ accentColor: 'gold' })).body.style).toEqual({ accentColor: 'gold', logo: { url: old.logo_url, width: 10, height: 10 } });
    expect(mocks.events).toEqual(['purge']);
  });

  it('is deleted once replaced or removed, after the pages showing it are cleared', async () => {
    mocks.row = { ...old };
    await save({ logo: png(600, 200) });
    expect(mocks.events).toEqual(['purge', `delete ${old.logo_key}`]);
    mocks.events = [];
    expect((await save({ logo: null })).body.style.logo).toBeNull();
    expect(mocks.events).toEqual(['purge', 'delete logo/artist-1/new.png']);
  });

  it('is kept when the same file is uploaded again', async () => {
    mocks.row = { ...old, logo_key: 'logo/artist-1/new.png' };
    await save({ logo: png(600, 200) });
    expect(mocks.events).toEqual(['purge']);
  });

  it('is not deleted when saving its replacement fails', async () => {
    mocks.row = { ...old };
    mocks.saveFails = true;
    expect((await save({ logo: png(600, 200) })).status).toBe(500);
    expect(mocks.events).toEqual([]);
  });

  it('is refused when it is not an image we take, or too big', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    expect((await save({ logo: svg })).status).toBe(400);
    expect((await save({ logo: 42 })).status).toBe(400);
    expect((await save({ logo: png(0, 10) })).status).toBe(400);
    expect((await save({ logo: png(5000, 200) })).status).toBe(400);
    expect((await save({ logo: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') })).status).toBe(413);
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it('is refused without the plan, or without a bucket that keeps it', async () => {
    mocks.onPlan = false;
    expect((await save({ logo: png(600, 200) })).status).toBe(402);
    mocks.onPlan = true;
    // The social cards' bucket deletes files after 30 days.
    mocks.buckets.mockReturnValue({ current: { name: 'cards' }, legacy: null });
    expect((await save({ logo: png(600, 200) })).status).toBe(503);
    mocks.buckets.mockReturnValue({ missing: ['X'] });
    expect((await save({ logo: png(600, 200) })).status).toBe(503);
    expect(mocks.store).not.toHaveBeenCalled();
  });
});
