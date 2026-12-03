// What a claimed artist may rename themselves to, and which address they may move to.
//
// A claim is proof of one artist: the one whose website carried the link-back. The profile
// editor lets that artist change their name and their page's address, and until the 2026-12-03
// audit it let them change either to anything not already in use as a slug. So one cheap claim
// (a new Bandcamp account is enough) could be renamed to another artist's name, and a claimed
// row is shown first for an exact-name search (stored-artists.ts) with whatever payment links
// its owner typed. The claim proved who they were; the rename let them stop being that.
//
// The rules here:
//   - A name another artist on Unstream already has is refused, as is an address that is, or
//     used to be, another artist's.
//   - Any other real change of name or address waits for an admin (Brandon, 2026-12-03): it is
//     filed as an `artist_rename_requests` row, the admin is pushed, and nothing changes until
//     they approve at /admin/verify. Bands do rename, so this is a review, not a refusal.
//   - Fixing how the same name is written ("kidlightbulbs" to "Kid Lightbulbs", an accent,
//     punctuation) is not a rename and is nobody's business: it applies at once.
//
// Approval runs every check again (a name or address can be taken while a request waits) and
// moves the address with reslugArtist, the duplicate-merge tool's re-slug, so the old address
// becomes an alias: fans' links and saved lists keep working.
//
// Not an endpoint: artist-profile.ts and admin-renames.ts call these.

import type { SupabaseClient } from '@supabase/supabase-js';
import { reslugArtist } from './artist-merge';

/** Letters and digits only, lower-cased, accents folded. */
function nameKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Whether two spellings are the same name written differently. */
export function isSameName(a: string, b: string): boolean {
  const keyA = nameKey(a);
  // A name with no letters or digits at all ("!!!") has no key to compare; only identical text counts.
  if (!keyA) return a.trim() === b.trim();
  return keyA === nameKey(b);
}

export const NAME_TAKEN_ERROR =
  'Another artist on Unstream already uses that name. If it\'s yours too, email support@unstream.stream and we\'ll sort it out.';

/**
 * Does another artist already have this name? Compared the way an exact-name search finds a
 * claimed artist (findClaimedArtistSlugsByExactName): equal ignoring case.
 *
 * Throws when the database can't answer: "couldn't check" must not read as "free".
 */
export async function nameBelongsToAnotherArtist(
  client: SupabaseClient,
  artistId: string,
  newName: string,
): Promise<boolean> {
  // Escape ILIKE's wildcards so the match is equality, ignoring case.
  const exact = newName.trim().replace(/[\\%_]/g, m => `\\${m}`);
  const { data, error } = await client
    .from('artists')
    .select('id')
    .ilike('name', exact)
    .neq('id', artistId)
    .limit(1);
  if (error) throw new Error(`rename name check failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Is this address one another artist used to have? `artist_slug_aliases` keeps a merged or moved
 * artist reachable at their old address, and a live slug always wins over an alias, so taking
 * one would capture every old link and bookmark to that artist.
 *
 * Throws when the database can't answer.
 */
export async function slugIsAnotherArtistsAlias(
  client: SupabaseClient,
  artistId: string,
  newSlug: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('artist_slug_aliases')
    .select('artist_id')
    .eq('alias', newSlug)
    .maybeSingle();
  if (error) throw new Error(`rename alias check failed: ${error.message}`);
  return !!data && (data as { artist_id: string }).artist_id !== artistId;
}

/** What an artist has asked to become, waiting on the admin. */
export interface PendingRename {
  id: string;
  /** The name asked for, or null when only the address changes. */
  toName: string | null;
  /** The address asked for, or null when only the name changes. */
  toSlug: string | null;
  requestedAt: string;
}

interface RenameRow {
  id: string;
  artist_id: string;
  user_id: string;
  email: string;
  from_name: string;
  from_slug: string;
  to_name: string | null;
  to_slug: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  reviewer_notes: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

const RENAME_COLUMNS =
  'id, artist_id, user_id, email, from_name, from_slug, to_name, to_slug, status, reviewer_notes, created_at, updated_at, decided_at';

function toPending(row: RenameRow): PendingRename {
  return { id: row.id, toName: row.to_name, toSlug: row.to_slug, requestedAt: row.updated_at };
}

/** The request waiting for this artist, or null. Throws when the database can't answer. */
export async function getPendingRename(client: SupabaseClient, artistId: string): Promise<PendingRename | null> {
  const { data, error } = await client
    .from('artist_rename_requests')
    .select(RENAME_COLUMNS)
    .eq('artist_id', artistId)
    .eq('status', 'pending')
    .maybeSingle();
  if (error) throw new Error(`rename request read failed: ${error.message}`);
  return data ? toPending(data as RenameRow) : null;
}

/**
 * File what the artist asked for, or add it to the request already waiting: asking for a new
 * name after asking for a new address keeps both. Returns the request as it now stands.
 */
export async function fileRenameRequest(
  client: SupabaseClient,
  request: {
    artistId: string;
    userId: string;
    email: string;
    fromName: string;
    fromSlug: string;
    toName: string | null;
    toSlug: string | null;
  },
): Promise<PendingRename> {
  const now = new Date().toISOString();
  const { data: existing, error: readError } = await client
    .from('artist_rename_requests')
    .select(RENAME_COLUMNS)
    .eq('artist_id', request.artistId)
    .eq('status', 'pending')
    .maybeSingle();
  if (readError) throw new Error(`rename request read failed: ${readError.message}`);

  if (existing) {
    const row = existing as RenameRow;
    const { data, error } = await client
      .from('artist_rename_requests')
      .update({
        user_id: request.userId,
        email: request.email,
        to_name: request.toName ?? row.to_name,
        to_slug: request.toSlug ?? row.to_slug,
        updated_at: now,
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select(RENAME_COLUMNS)
      .single();
    if (error) throw new Error(`rename request update failed: ${error.message}`);
    return toPending(data as RenameRow);
  }

  const { data, error } = await client
    .from('artist_rename_requests')
    .insert({
      artist_id: request.artistId,
      user_id: request.userId,
      email: request.email,
      from_name: request.fromName,
      from_slug: request.fromSlug,
      to_name: request.toName,
      to_slug: request.toSlug,
      created_at: now,
      updated_at: now,
    })
    .select(RENAME_COLUMNS)
    .single();
  if (error) throw new Error(`rename request insert failed: ${error.message}`);
  return toPending(data as RenameRow);
}

/** The artist takes their request back. True when there was one to withdraw. */
export async function withdrawRename(client: SupabaseClient, artistId: string): Promise<boolean> {
  const { data, error } = await client
    .from('artist_rename_requests')
    .update({ status: 'withdrawn', decided_at: new Date().toISOString() })
    .eq('artist_id', artistId)
    .eq('status', 'pending')
    .select('id');
  if (error) throw new Error(`rename request withdraw failed: ${error.message}`);
  return (data ?? []).length > 0;
}

/** For the admin: every waiting request, then the latest decisions. */
export async function listRenameRequests(client: SupabaseClient): Promise<{ pending: RenameRow[]; decided: RenameRow[] }> {
  const [pending, decided] = await Promise.all([
    client.from('artist_rename_requests').select(RENAME_COLUMNS)
      .eq('status', 'pending').order('created_at', { ascending: true }),
    client.from('artist_rename_requests').select(RENAME_COLUMNS)
      .neq('status', 'pending').order('decided_at', { ascending: false }).limit(20),
  ]);
  if (pending.error) throw new Error(`rename requests read failed: ${pending.error.message}`);
  if (decided.error) throw new Error(`rename requests read failed: ${decided.error.message}`);
  return { pending: (pending.data ?? []) as RenameRow[], decided: (decided.data ?? []) as RenameRow[] };
}

export type RenameDecision =
  | {
    ok: true;
    request: RenameRow;
    /** The artist as they were, and as they are now. */
    before: { name: string; slug: string };
    after: { name: string; slug: string };
  }
  | { ok: false; status: number; error: string };

/**
 * Approve or decline a waiting request. Approval applies it, after checking again that the name
 * and address are still free: either can be taken while a request waits. A refused approval
 * changes nothing and leaves the request waiting, so the admin can decline it with a note.
 */
export async function decideRename(
  client: SupabaseClient,
  requestId: string,
  decision: 'approve' | 'reject',
  reviewerNotes: string | null,
): Promise<RenameDecision> {
  const { data: found, error: readError } = await client
    .from('artist_rename_requests')
    .select(RENAME_COLUMNS)
    .eq('id', requestId)
    .maybeSingle();
  if (readError) throw new Error(`rename request read failed: ${readError.message}`);
  const request = found as RenameRow | null;
  if (!request) return { ok: false, status: 404, error: 'Rename request not found' };
  if (request.status !== 'pending') return { ok: false, status: 409, error: `This request was already ${request.status}` };

  const { data: artistRow, error: artistError } = await client
    .from('artists')
    .select('id, name, slug')
    .eq('id', request.artist_id)
    .single();
  if (artistError || !artistRow) return { ok: false, status: 404, error: 'Artist not found' };
  const artist = artistRow as { id: string; name: string; slug: string };
  const before = { name: artist.name, slug: artist.slug };
  const after = { ...before };

  if (decision === 'approve') {
    if (request.to_name && !isSameName(artist.name, request.to_name)
      && (await nameBelongsToAnotherArtist(client, artist.id, request.to_name))) {
      return { ok: false, status: 409, error: `Another artist now has the name "${request.to_name}". Decline this one with a note.` };
    }
    if (request.to_slug && request.to_slug !== artist.slug) {
      if (await slugIsAnotherArtistsAlias(client, artist.id, request.to_slug)) {
        return { ok: false, status: 409, error: `/a/${request.to_slug} used to be another artist's. Decline this one with a note.` };
      }
      const moved = await reslugArtist(
        client,
        { id: artist.id, name: artist.name, from: artist.slug, to: request.to_slug },
        { dryRun: false },
      );
      if (!moved.ok) return { ok: false, status: 409, error: moved.refused ?? 'Could not move the page' };
      after.slug = request.to_slug;
    }
    if (request.to_name && request.to_name !== artist.name) {
      const { error } = await client
        .from('artists')
        .update({ name: request.to_name, updated_at: new Date().toISOString() })
        .eq('id', artist.id);
      if (error) throw new Error(`artist rename failed: ${error.message}`);
      after.name = request.to_name;
    }
  }

  const { data: decided, error: decideError } = await client
    .from('artist_rename_requests')
    .update({
      status: decision === 'approve' ? 'approved' : 'rejected',
      reviewer_notes: reviewerNotes,
      decided_at: new Date().toISOString(),
    })
    .eq('id', requestId)
    .eq('status', 'pending')
    .select(RENAME_COLUMNS)
    .single();
  if (decideError) throw new Error(`rename request decision failed: ${decideError.message}`);

  return { ok: true, request: decided as RenameRow, before, after };
}

