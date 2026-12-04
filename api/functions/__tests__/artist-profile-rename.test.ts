import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

// PUT /api/artist-profile with a new name or page address. Since 2026-12-03 a real change of
// either waits for the admin: it files a request and pushes to his phone, and the artist row is
// left as it is. The same name written differently still saves at once, and a name or address
// that is another artist's is still refused outright.

let db: FakeDb;
const mocks = vi.hoisted(() => ({
  sendAdminPush: vi.fn(),
  resolveOwnedArtist: vi.fn(),
}));

vi.mock('../db', () => ({
  getClient: () => db.client,
  resolveOwnedArtist: mocks.resolveOwnedArtist,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: () => Promise.resolve({ data: { user: { id: 'user-1', email: 'artist@example.com' } }, error: null }) },
  }),
}));
vi.mock('../ratelimit', () => ({
  checkRateLimit: () => Promise.resolve({ limited: false }),
  getClientIp: () => '127.0.0.1',
}));
vi.mock('../cache', () => ({ cacheDeleteByArtist: () => Promise.resolve() }));
vi.mock('../purge-cache', () => ({ purgeCacheTags: () => Promise.resolve(), invalidateArtistDirectory: () => Promise.resolve() }));
vi.mock('../admin-push', () => ({ sendAdminPush: mocks.sendAdminPush }));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: vi.fn(), captureMessage: vi.fn() },
}));

import { handler } from '../artist-profile';
import { answered } from './answered';

function call(method: string, body: unknown, query: Record<string, string> | null = null) {
  return answered(handler({
    httpMethod: method,
    headers: { authorization: 'Bearer valid-token' },
    queryStringParameters: query,
    body: body === null ? null : JSON.stringify(body),
  } as Parameters<typeof handler>[0]));
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  db = createFakeDb();
  db.defaults.artist_rename_requests = { status: 'pending', reviewer_notes: null, decided_at: null };
  db.tables.artists = [
    { id: 'artist-1', name: 'My Band', slug: 'my-band' },
    { id: 'artist-2', name: 'Big Thief', slug: 'big-thief' },
  ];
  db.tables.artist_profiles = [{ id: 'profile-1', artist_id: 'artist-1', user_id: 'user-1', verified_at: '2026-01-01' }];
  db.tables.artist_slug_aliases = [];
  mocks.sendAdminPush.mockResolvedValue(true);
  mocks.resolveOwnedArtist.mockResolvedValue({ ok: true, status: 200, artistId: 'artist-1', artistName: 'My Band' });
});

describe('a real rename waits for the admin', () => {
  it('files the request, tells the admin, and leaves the artist as they are', async () => {
    const res = await call('PUT', { slug: 'my-band', newName: 'The Sunday Club', newSlug: 'the-sunday-club' });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.slug).toBe('my-band');
    expect(body.pendingRename).toMatchObject({ toName: 'The Sunday Club', toSlug: 'the-sunday-club' });
    expect(db.tables.artists[0]).toMatchObject({ name: 'My Band', slug: 'my-band' });
    expect(db.tables.artist_rename_requests[0]).toMatchObject({
      artist_id: 'artist-1',
      email: 'artist@example.com',
      from_name: 'My Band',
      from_slug: 'my-band',
      status: 'pending',
    });
    expect(mocks.sendAdminPush).toHaveBeenCalledOnce();
    expect(mocks.sendAdminPush.mock.calls[0][0]).toMatchObject({
      title: 'Rename to approve: My Band',
      url: 'https://unstream.stream/admin/verify',
    });
  });

  it('saves the same name written differently at once, with no request', async () => {
    const res = await call('PUT', { slug: 'my-band', newName: 'MY BAND!' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).pendingRename).toBeNull();
    expect(db.tables.artists[0].name).toBe('MY BAND!');
    expect(db.tables.artist_rename_requests ?? []).toHaveLength(0);
    expect(mocks.sendAdminPush).not.toHaveBeenCalled();
  });

  it('still refuses another artist\'s name or address outright, filing nothing', async () => {
    expect((await call('PUT', { slug: 'my-band', newName: 'big thief' })).statusCode).toBe(409);
    expect((await call('PUT', { slug: 'my-band', newSlug: 'big-thief' })).statusCode).toBe(409);
    expect(db.tables.artist_rename_requests ?? []).toHaveLength(0);
  });
});

describe('the request, from the artist\'s side', () => {
  it('shows what is waiting, and lets them withdraw it', async () => {
    await call('PUT', { slug: 'my-band', newName: 'The Sunday Club' });

    const shown = await call('GET', null, { slug: 'my-band' });
    expect(JSON.parse(shown.body).pendingRename).toMatchObject({ toName: 'The Sunday Club' });

    const withdrawn = await call('POST', { slug: 'my-band', action: 'withdraw-rename' });
    expect(JSON.parse(withdrawn.body)).toEqual({ withdrawn: true });
    expect(JSON.parse((await call('GET', null, { slug: 'my-band' })).body).pendingRename).toBeNull();
  });

  it('answers only the artist\'s owner', async () => {
    mocks.resolveOwnedArtist.mockResolvedValue({ ok: false, status: 403, error: 'You do not own this profile' });
    expect((await call('GET', null, { slug: 'my-band' })).statusCode).toBe(403);
    expect((await call('POST', { slug: 'my-band', action: 'withdraw-rename' })).statusCode).toBe(403);
  });
});
