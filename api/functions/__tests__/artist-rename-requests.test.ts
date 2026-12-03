// A claimed artist's change of name or page address waits for the admin (2026-12-03). These pin
// the request's life: filed and merged while it waits, applied only on approval after every check
// runs again, and moved so the old address keeps working.

import { describe, it, expect, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFakeDb, type FakeDb } from './fake-supabase';
import { decideRename, fileRenameRequest, getPendingRename, withdrawRename } from '../artist-rename';

let db: FakeDb;
const client = () => db.client as SupabaseClient;

const ARTIST = { id: 'artist-1', name: 'My Band', slug: 'my-band' };

function file(toName: string | null, toSlug: string | null) {
  return fileRenameRequest(client(), {
    artistId: ARTIST.id,
    userId: 'user-1',
    email: 'artist@example.com',
    fromName: ARTIST.name,
    fromSlug: ARTIST.slug,
    toName,
    toSlug,
  });
}

beforeEach(() => {
  db = createFakeDb();
  db.defaults.artist_rename_requests = { status: 'pending', reviewer_notes: null, decided_at: null };
  db.tables.artists = [{ ...ARTIST }];
  db.tables.artist_slug_aliases = [];
  db.tables.saved_artists = [{ id: 's1', user_id: 'fan-1', artist_slug: 'my-band' }];
});

describe('filing', () => {
  it('files a request and changes nothing about the artist', async () => {
    const pending = await file('The New Name', null);

    expect(pending).toMatchObject({ toName: 'The New Name', toSlug: null });
    expect(db.tables.artists[0]).toMatchObject(ARTIST);
    expect(await getPendingRename(client(), ARTIST.id)).toMatchObject({ toName: 'The New Name' });
  });

  it('adds a second change to the request already waiting, rather than replacing it', async () => {
    await file(null, 'the-new-name');
    const pending = await file('The New Name', null);

    expect(pending).toMatchObject({ toName: 'The New Name', toSlug: 'the-new-name' });
    expect(db.tables.artist_rename_requests).toHaveLength(1);
  });

  it('lets the artist withdraw it', async () => {
    await file('The New Name', null);
    expect(await withdrawRename(client(), ARTIST.id)).toBe(true);
    expect(await getPendingRename(client(), ARTIST.id)).toBeNull();
    expect(await withdrawRename(client(), ARTIST.id)).toBe(false);
  });
});

describe('deciding', () => {
  it('applies an approved rename, keeps the old address working and moves fans\' saves', async () => {
    const { id } = await file('The New Name', 'the-new-name');

    const result = await decideRename(client(), id, 'approve', null);

    expect(result).toMatchObject({
      ok: true,
      before: { name: 'My Band', slug: 'my-band' },
      after: { name: 'The New Name', slug: 'the-new-name' },
    });
    expect(db.tables.artists[0]).toMatchObject({ name: 'The New Name', slug: 'the-new-name' });
    expect(db.tables.artist_slug_aliases).toContainEqual(expect.objectContaining({ alias: 'my-band', artist_id: ARTIST.id }));
    expect(db.tables.saved_artists[0].artist_slug).toBe('the-new-name');
    expect(db.tables.artist_rename_requests[0].status).toBe('approved');
  });

  it('changes nothing on a decline, and keeps the note', async () => {
    const { id } = await file('Big Thief', null);

    const result = await decideRename(client(), id, 'reject', 'Not the same band.');

    expect(result.ok).toBe(true);
    expect(db.tables.artists[0]).toMatchObject(ARTIST);
    expect(db.tables.artist_rename_requests[0]).toMatchObject({ status: 'rejected', reviewer_notes: 'Not the same band.' });
  });

  it('refuses to approve a name another artist took while the request waited', async () => {
    const { id } = await file('Taken Later', null);
    db.tables.artists.push({ id: 'artist-2', name: 'Taken Later', slug: 'taken-later' });

    const result = await decideRename(client(), id, 'approve', null);

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(db.tables.artists[0].name).toBe('My Band');
    expect(db.tables.artist_rename_requests[0].status).toBe('pending');
  });

  it('refuses to approve an address another artist took, or used to have', async () => {
    const { id } = await file(null, 'their-old-page');
    db.tables.artist_slug_aliases.push({ alias: 'their-old-page', artist_id: 'artist-2', reason: 'merge' });

    expect(await decideRename(client(), id, 'approve', null)).toMatchObject({ ok: false, status: 409 });
    expect(db.tables.artists[0].slug).toBe('my-band');

    db.tables.artist_slug_aliases = [];
    db.tables.artists.push({ id: 'artist-3', name: 'Someone', slug: 'their-old-page' });
    expect(await decideRename(client(), id, 'approve', null)).toMatchObject({ ok: false, status: 409 });
    expect(db.tables.artists[0].slug).toBe('my-band');
  });

  it('decides a request once', async () => {
    const { id } = await file('The New Name', null);
    await decideRename(client(), id, 'reject', null);

    expect(await decideRename(client(), id, 'approve', null)).toMatchObject({ ok: false, status: 409 });
    expect(db.tables.artists[0].name).toBe('My Band');
  });

  it('answers 404 for a request that does not exist', async () => {
    expect(await decideRename(client(), '00000000-0000-4000-8000-000000000000', 'approve', null))
      .toMatchObject({ ok: false, status: 404 });
  });
});
