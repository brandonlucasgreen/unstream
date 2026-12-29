// Deleting an account, once its owner has confirmed by email (docs/specs/account-deletion-spec.md).
// The endpoints are me-account.ts (ask, cancel) and me-account-confirm.ts (do it).
//
// **The auth user goes last.** Everything before it is safe to repeat, so a run that stops halfway
// leaves an account that can still sign in and a link that still works, and trying again carries on
// from where it was. Deleting the user first would strand whatever hadn't been done yet, a paid
// plan included, with nobody able to reach it.
//
// Most tables follow from the user by foreign key: rows are deleted, or, for tips, kept without the
// person. The ones that don't are handled here and in release-artist.ts.
// account-deletion-schema.test.ts fails when a new table is covered by neither.

import type { SupabaseClient } from '@supabase/supabase-js';
import { sendTransactionalEmail } from '../lib/resend';
import { Sentry } from '../lib/sentry';
import { isArtistPlanActiveStatus } from '../shared/artist-plan';
import type { ArtistPlanRow } from './artist-plan-db';
import { deletedAccountIds, recordDeletedAccount } from './deleted-accounts';
import { purgeCacheTags } from './purge-cache';
import { clearClaims, disconnectServices, ReleaseError, type ClaimedArtist, type ReleaseStep } from './release-artist';
import { isLiveMode } from './stripe';

export const SUPPORT_ADDRESS = 'support@unstream.stream';

/** How long after an email change the account can't be deleted. */
const EMAIL_CHANGE_HOLD_DAYS = 7;

/**
 * Until when this account can't be deleted because its email address just changed, or null.
 *
 * The emailed link only proves something about the mailbox, and someone with a stolen session can
 * move the account to a mailbox of their own first. The old address is told when that happens; the
 * hold gives its owner time to answer. Someone in a hurry can write to support. Throws on a failed
 * read: not knowing must never let a deletion through.
 */
export async function emailChangeHold(client: SupabaseClient, userId: string): Promise<Date | null> {
  const { data, error } = await client
    .from('account_email_changes').select('changed_at').eq('user_id', userId).maybeSingle();
  if (error) throw new Error(`account_email_changes read failed: ${error.message}`);
  if (!data) return null;
  const until = new Date(new Date((data as { changed_at: string }).changed_at).getTime() + EMAIL_CHANGE_HOLD_DAYS * 86_400_000);
  return until > new Date() ? until : null;
}

export const EMAIL_CHANGE_REFUSED =
  `This account's email address changed in the last ${EMAIL_CHANGE_HOLD_DAYS} days, so it can't be deleted yet. ` +
  `This protects you if someone else got into your account. If you can't wait, email ${SUPPORT_ADDRESS}.`;

export type DeletionStep = ReleaseStep | 'read' | 'records' | 'user';

/** Which step stopped the deletion. The message is for Sentry; never holds an email address. */
export class DeletionError extends Error {
  readonly step: DeletionStep;
  constructor(step: DeletionStep, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DeletionError';
    this.step = step;
  }
}

/** Every artist this account has claimed, verified or still waiting. Throws on a failed read. */
export async function claimedArtists(client: SupabaseClient, userId: string): Promise<ClaimedArtist[]> {
  const { data: profiles, error } = await client.from('artist_profiles').select('artist_id').eq('user_id', userId);
  if (error) throw new Error(`artist_profiles read failed: ${error.message}`);
  return artistsById(client, (profiles as { artist_id: string }[]).map(p => p.artist_id));
}

async function artistsById(client: SupabaseClient, ids: string[]): Promise<ClaimedArtist[]> {
  if (ids.length === 0) return [];
  const { data, error } = await client.from('artists').select('id, name, slug').in('id', ids).order('name');
  if (error) throw new Error(`artists read failed: ${error.message}`);
  return data as ClaimedArtist[];
}

/** What the Settings page says a deletion will take with it. */
export interface DeletionSummary {
  artists: { name: string; slug: string }[];
  /** The artists whose paid plan would be cancelled. */
  plans: string[];
}

export async function deletionSummary(client: SupabaseClient, userId: string): Promise<DeletionSummary> {
  const artists = await claimedArtists(client, userId);
  const plans = async (column: string, values: string[]) => {
    if (values.length === 0) return [];
    const { data, error } = await client
      .from('artist_plan_subscriptions').select('artist_id, status').eq('livemode', isLiveMode()).in(column, values);
    if (error) throw new Error(`artist_plan_subscriptions read failed: ${error.message}`);
    return data as Pick<ArtistPlanRow, 'artist_id' | 'status'>[];
  };
  // By person as well as by artist, like the deletion itself (rowsFor in release-artist.ts).
  const rows = [...await plans('artist_id', artists.map(a => a.id)), ...await plans('user_id', [userId])];
  const paid = [...new Set(rows.filter(r => isArtistPlanActiveStatus(r.status)).map(r => r.artist_id))];
  return {
    artists: artists.map(({ name, slug }) => ({ name, slug })),
    plans: (await artistsById(client, paid)).map(a => a.name),
  };
}

/**
 * Delete the account. Throws a DeletionError naming the step that failed, with the account kept.
 * `again` is for one a restored backup brought back: its owner was told the first time.
 */
export async function deleteAccount(
  client: SupabaseClient,
  user: { userId: string; email: string },
  { again = false } = {},
): Promise<void> {
  let artists: ClaimedArtist[];
  let handle: string | undefined;
  try {
    artists = await claimedArtists(client, user.userId);
    // Read now, purged at the end: the username goes with the user.
    const { data, error } = await client.from('usernames').select('username').eq('user_id', user.userId).maybeSingle();
    if (error) throw new Error(`usernames read failed: ${error.message}`);
    handle = (data as { username: string } | null)?.username;
  } catch (error) {
    throw new DeletionError('read', error instanceof Error ? error.message : String(error), error);
  }

  try {
    await disconnectServices(client, artists, user.userId);
    await clearClaims(client, artists, user.userId);
  } catch (error) {
    if (error instanceof ReleaseError) throw new DeletionError(error.step, error.message, error);
    throw error;
  }

  await deleteUnlinkedRecords(client, user);

  const { error: userError } = await client.auth.admin.deleteUser(user.userId);
  // Gone already: another tab confirmed at the same moment.
  if (userError && userError.status !== 404 && userError.code !== 'user_not_found') {
    throw new DeletionError('user', `auth.admin.deleteUser failed: ${userError.message}`);
  }

  // After the user, not before: an id on this list is an account to delete.
  if (!again) await recordDeletedAccount(user.userId);

  // Only now that the list behind it is gone, or the next visitor would put the old page back.
  if (handle) await purgeCacheTags([`user-share-${handle}`], 'AccountDeletion');

  if (again) return;
  // The account is gone, so nothing past this point may report a failed deletion.
  try {
    await sendGoodbye(user.email);
  } catch (error) {
    Sentry.captureException(error, { tags: { subsystem: 'account-deletion', step: 'goodbye' } });
  }
}

export interface RestoredAccount {
  userId: string;
  /** Why it couldn't be deleted again. */
  failure?: string;
}

/**
 * After a backup is restored: the deleted accounts it brought back, deleted again when `apply` is
 * set. One that fails doesn't stop the rest. Run by scripts/redelete-accounts.ts. Safe to repeat.
 */
export async function redeleteRestoredAccounts(client: SupabaseClient, { apply }: { apply: boolean }): Promise<RestoredAccount[]> {
  const restored: RestoredAccount[] = [];
  for (const userId of await deletedAccountIds()) {
    const { data, error } = await client.auth.admin.getUserById(userId);
    if (error && (error.status === 404 || error.code === 'user_not_found')) continue;
    if (error || !data.user) throw new Error(`looking up ${userId} failed: ${error?.message ?? 'no user returned'}`);
    let failure: string | undefined;
    if (apply) {
      try {
        await deleteAccount(client, { userId, email: data.user.email ?? '' }, { again: true });
      } catch (caught) {
        failure = caught instanceof Error ? caught.message : String(caught);
      }
    }
    restored.push({ userId, failure });
  }
  return restored;
}

/** Rows that name the account but aren't tied to it by a foreign key. */
async function deleteUnlinkedRecords(client: SupabaseClient, user: { userId: string; email: string }): Promise<void> {
  // The auth server lower-cases addresses; a row written before it did may not be.
  const emails = [...new Set([user.email, user.email.toLowerCase()])];
  const results = await Promise.all([
    client.from('api_keys').delete().in('owner_email', emails),
    client.from('email_log').delete().in('recipient_email', emails),
    // Requests about an artist they no longer hold. The rest went with their claims.
    client.from('artist_rename_requests').delete().eq('user_id', user.userId),
  ]);
  const failed = results.find(r => r.error);
  if (failed) throw new DeletionError('records', `deleting the account's records failed: ${failed.error!.message}`);
}

/**
 * The last email. Sent directly rather than through notifications.ts, which would write the address
 * back to email_log. A failed send is reported by sendTransactionalEmail, and changes nothing.
 */
async function sendGoodbye(email: string): Promise<void> {
  await sendTransactionalEmail({
    to: email,
    replyTo: SUPPORT_ADDRESS,
    subject: 'Your Unstream account is deleted',
    html:
      `<p>Hi there,</p>` +
      `<p>Your Unstream account is deleted, as you asked. You won't get any more account emails from us. ` +
      `Backup copies of your data are erased within 30 days.</p>` +
      `<p>If you joined the Lightbulbs On newsletter or an artist's own email list, those are separate: ` +
      `each of their emails has its own unsubscribe link.</p>` +
      `<p>If you didn't ask for this, reply to this email.</p>` +
      `<p>Thanks for supporting artists.</p>` +
      `<p>Unstream · <a href="https://unstream.stream">unstream.stream</a></p>`,
    text:
      `Your Unstream account is deleted, as you asked. You won't get any more account emails from us. ` +
      `Backup copies of your data are erased within 30 days.\n\n` +
      `If you joined the Lightbulbs On newsletter or an artist's own email list, those are separate: ` +
      `each of their emails has its own unsubscribe link.\n\n` +
      `If you didn't ask for this, reply to this email.\n\n` +
      `Thanks for supporting artists.\n\nUnstream · https://unstream.stream`,
  });
}
