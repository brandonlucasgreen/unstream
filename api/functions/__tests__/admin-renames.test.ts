import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

// /api/admin/renames: the admin's half of a claimed artist's rename. Only the admin may list or
// decide, approval clears the old and new pages from the caches, and the artist hears either way.

let db: FakeDb;
const mocks = vi.hoisted(() => ({
  authenticateAdmin: vi.fn(),
  sendNotificationOnce: vi.fn(),
  purgeArtistCaches: vi.fn(),
}));

vi.mock('../db', () => ({ getClient: () => db.client }));
vi.mock('../middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('../middleware')>()),
  authenticateAdmin: mocks.authenticateAdmin,
}));
vi.mock('../notifications', () => ({ sendNotificationOnce: mocks.sendNotificationOnce }));
vi.mock('../artist-profile', () => ({ purgeArtistCaches: mocks.purgeArtistCaches }));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: vi.fn(), captureMessage: vi.fn() },
}));

import { handler } from '../admin-renames';
import { answered } from './answered';

const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

function call(method: string, body: unknown = null) {
  return answered(handler({
    httpMethod: method,
    headers: { authorization: 'Bearer admin-token' },
    body: body === null ? null : JSON.stringify(body),
  } as Parameters<typeof handler>[0]));
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeDb();
  db.tables.artists = [{ id: 'artist-1', name: 'My Band', slug: 'my-band' }];
  db.tables.artist_slug_aliases = [];
  db.tables.saved_artists = [];
  db.tables.artist_rename_requests = [{
    id: REQUEST_ID,
    artist_id: 'artist-1',
    user_id: 'user-1',
    email: 'artist@example.com',
    from_name: 'My Band',
    from_slug: 'my-band',
    to_name: 'The Sunday Club',
    to_slug: 'the-sunday-club',
    status: 'pending',
    reviewer_notes: null,
    created_at: '2026-12-03T10:00:00Z',
    updated_at: '2026-12-03T10:00:00Z',
    decided_at: null,
  }];
  mocks.authenticateAdmin.mockResolvedValue({ userId: 'admin', email: 'admin@example.com' });
  mocks.sendNotificationOnce.mockResolvedValue(undefined);
  mocks.purgeArtistCaches.mockResolvedValue(undefined);
});

it('refuses anyone but the admin', async () => {
  mocks.authenticateAdmin.mockResolvedValue(null);
  expect((await call('GET')).statusCode).toBe(401);
  expect((await call('POST', { action: 'approve', requestId: REQUEST_ID })).statusCode).toBe(401);
  expect(db.tables.artists[0].name).toBe('My Band');
});

it('lists what is waiting', async () => {
  const body = JSON.parse((await call('GET')).body);
  expect(body.pending).toEqual([expect.objectContaining({
    id: REQUEST_ID, fromName: 'My Band', toName: 'The Sunday Club', toSlug: 'the-sunday-club', email: 'artist@example.com',
  })]);
});

describe('deciding', () => {
  it('applies an approval, clears both pages from the caches and tells the artist', async () => {
    const res = await call('POST', { action: 'approve', requestId: REQUEST_ID });

    expect(res.statusCode).toBe(200);
    expect(db.tables.artists[0]).toMatchObject({ name: 'The Sunday Club', slug: 'the-sunday-club' });
    expect(mocks.purgeArtistCaches).toHaveBeenCalledWith('My Band', 'my-band');
    expect(mocks.purgeArtistCaches).toHaveBeenCalledWith('The Sunday Club', 'the-sunday-club');
    expect(mocks.sendNotificationOnce).toHaveBeenCalledWith(expect.objectContaining({
      notificationType: 'rename_approved',
      referenceId: REQUEST_ID,
      recipientEmail: 'artist@example.com',
    }));
    expect(mocks.sendNotificationOnce.mock.calls[0][0].text).toContain('https://unstream.stream/a/the-sunday-club');
  });

  it('declines with the note, escaped in the email', async () => {
    const res = await call('POST', { action: 'reject', requestId: REQUEST_ID, reviewerNotes: 'Not <the> same band' });

    expect(res.statusCode).toBe(200);
    expect(db.tables.artists[0].name).toBe('My Band');
    const mail = mocks.sendNotificationOnce.mock.calls[0][0];
    expect(mail.notificationType).toBe('rename_rejected');
    expect(mail.html).toContain('Not &lt;the&gt; same band');
    expect(mocks.purgeArtistCaches).not.toHaveBeenCalled();
  });

  it('refuses a malformed request before touching anything', async () => {
    expect((await call('POST', { action: 'approve', requestId: 'nope' })).statusCode).toBe(400);
    expect((await call('POST', { action: 'merge', requestId: REQUEST_ID })).statusCode).toBe(400);
    expect(db.tables.artist_rename_requests[0].status).toBe('pending');
  });
});
