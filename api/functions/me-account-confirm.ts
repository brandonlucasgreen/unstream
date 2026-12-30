// API endpoint: POST /api/me/account/confirm — { token, confirm: 'delete' }: delete the signed-in account for good
// (docs/specs/account-deletion-spec.md).
//
// Called by the "Delete my account" button on /settings, which the emailed link opens. Opening the
// link never calls this by itself: mail scanners open links.
//
// The request row holding the token goes with the auth user, the last thing deleted, so a run that
// fails partway can be tried again with the same link until it expires.

import { timingSafeEqual } from 'crypto';
import { Sentry, withSentry } from '../lib/sentry';
import {
  deleteAccount, DeletionError, EMAIL_CHANGE_REFUSED, emailChangeHold, SUPPORT_ADDRESS, type DeletionStep,
} from './account-deletion';
import { isAdminAccount } from './artist-plan-db';
import { getClient } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { ADMIN_REFUSED } from './me-account';
import { hashToken } from './me-email';

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

const START_AGAIN = 'You can ask for a new link in the Delete account section below.';

/** What stopped, in the person's terms. Everything done before it stays done, and is skipped next time. */
const STOPPED_AT: Record<DeletionStep | 'unknown', string> = {
  read: "We couldn't read your account, so nothing was deleted.",
  plan: "We couldn't cancel your Deluxe plan, so we stopped before deleting your account.",
  domain: "We couldn't disconnect your custom domain, so we stopped before deleting your account.",
  uploads: "We couldn't delete your uploaded images, so we stopped before deleting your account.",
  claim: "We couldn't release your artist pages, so we stopped before deleting your account.",
  records: "We couldn't delete all of your records, so we stopped before deleting your account.",
  user: 'Your data was cleared, but the account itself could not be deleted.',
  unknown: 'Something went wrong, so we stopped before deleting your account.',
};

function json(status: number, body: unknown): EndpointResult {
  return { status, body, headers: { 'Cache-Control': 'private, no-store' } };
}

async function handleRequest({ user, body }: SignedInRequest): Promise<EndpointResult> {
  if (isAdminAccount(user.email)) return json(403, { error: ADMIN_REFUSED });

  const token = typeof body.token === 'string' ? body.token.trim().toLowerCase() : '';
  if (!TOKEN_PATTERN.test(token)) return json(400, { error: `That link is incomplete. ${START_AGAIN}` });

  // The word the person types beside the button. Asked for here too, so no other caller can skip it.
  if (typeof body.confirm !== 'string' || body.confirm.trim().toLowerCase() !== 'delete') {
    return json(422, { error: 'Type "delete" to confirm.' });
  }

  const client = getClient();
  if (!client) return json(500, { error: 'Database not configured' });

  const { data, error } = await client
    .from('account_deletion_requests')
    .select('email, token_hash, expires_at')
    .eq('user_id', user.userId)
    .maybeSingle();
  if (error) throw new Error(`account_deletion_requests read failed: ${error.message}`);
  const pending = data as { email: string; token_hash: string; expires_at: string } | null;

  // Cancelled, or a link for another account than the one signed in. One answer for both.
  if (!pending) {
    return json(404, {
      error: `No deletion is waiting for this account. It may have been cancelled, or the link is for a different account. ${START_AGAIN}`,
    });
  }
  if (new Date(pending.expires_at) <= new Date()) {
    return json(410, { error: `That link has expired. ${START_AGAIN}` });
  }
  // The row survives a wrong token: the right link may still be on its way.
  const matches = timingSafeEqual(Buffer.from(hashToken(token), 'hex'), Buffer.from(pending.token_hash, 'hex'));
  // The link went to an address the account has since left.
  if (!matches || pending.email !== user.email.toLowerCase()) {
    return json(403, { error: `That link isn't valid for this account. Use the link in the newest email. ${START_AGAIN}` });
  }

  // Again here, and not only when the link was asked for.
  if (await emailChangeHold(client, user.userId)) return json(403, { error: EMAIL_CHANGE_REFUSED });

  try {
    await deleteAccount(client, user);
  } catch (err) {
    const step = err instanceof DeletionError ? err.step : 'unknown';
    console.error(`[me-account-confirm] deletion stopped at ${step}:`, err instanceof Error ? err.message : err);
    Sentry.captureException(err, { tags: { subsystem: 'account-deletion', step }, extra: { userId: user.userId } });
    return json(500, {
      error: `${STOPPED_AT[step]} Please try again in a few minutes. If it keeps happening, email ${SUPPORT_ADDRESS} and we'll finish it for you.`,
    });
  }
  return json(200, { deleted: true });
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'account security: deletes the account' },
  cors: 'account',
  methods: ['POST'],
  auth: 'bearer',
  rateLimit: 'strict',
  jsonBody: true,
}, handleRequest));
