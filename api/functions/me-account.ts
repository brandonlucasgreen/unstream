// API endpoint: /api/me/account — deleting your own account (docs/specs/account-deletion-spec.md)
//
//   GET     what a deletion would take, and whether one is waiting to be confirmed
//   POST    { email }: ask for it. Emails a single-use link to the account's current address.
//   DELETE  take the request back; the link stops working
//
// Nothing is deleted here. The link opens /settings with a last button, and that button calls
// me-account-confirm.ts. A signed-in session alone can't delete an account: it takes the mailbox.

import { randomBytes } from 'crypto';
import { withSentry } from '../lib/sentry';
import { sendTransactionalEmail } from '../lib/resend';
import { deletionSummary, EMAIL_CHANGE_REFUSED, emailChangeHold, SUPPORT_ADDRESS } from './account-deletion';
import { isAdminAccount } from './artist-plan-db';
import { getClient } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { hashToken } from './me-email';
import { getRedis, reportRedisFailure } from './redis';

const SITE = 'https://unstream.stream';
const LINK_TTL_MINUTES = 60;

// Each request sends an email out of the same small daily allowance as release alerts.
const MAX_REQUESTS_PER_DAY = 5;
const DAY_SECONDS = 24 * 60 * 60;

export const ADMIN_REFUSED = "The admin account can't be deleted here.";

export function deletionLink(token: string): string {
  return `${SITE}/settings?delete_account=${token}`;
}

const capKey = (userId: string) => `account-deletion:${userId}`;

/** Fails open, like the rate limiter in front of it. */
async function overDailyCap(userId: string): Promise<boolean> {
  const redis = getRedis();
  if (!redis) return false;
  try {
    const key = capKey(userId);
    const count = await redis.incr(key);
    // Every time, not only on the first: if that one call failed, the count would never run out. NX
    // leaves an end that is already set where it is.
    await redis.expire(key, DAY_SECONDS, 'NX');
    return count > MAX_REQUESTS_PER_DAY;
  } catch (error) {
    reportRedisFailure('me-account daily cap', error);
    return false;
  }
}

/** A request whose email never went out doesn't count, or an outage would use up someone's day. */
async function giveBackRequest(userId: string): Promise<void> {
  try {
    await getRedis()?.decr(capKey(userId));
  } catch (error) {
    reportRedisFailure('me-account daily cap', error);
  }
}

function json(status: number, body: unknown): EndpointResult {
  return { status, body, headers: { 'Cache-Control': 'private, no-store' } };
}

async function handleRequest({ method, user, body }: SignedInRequest): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return json(500, { error: 'Database not configured' });
  const requests = () => client.from('account_deletion_requests');

  if (method === 'GET') {
    const [summary, pending, heldUntil] = await Promise.all([
      deletionSummary(client, user.userId),
      requests().select('expires_at').eq('user_id', user.userId).maybeSingle(),
      emailChangeHold(client, user.userId),
    ]);
    if (pending.error) throw new Error(`account_deletion_requests read failed: ${pending.error.message}`);
    const expiresAt = (pending.data as { expires_at: string } | null)?.expires_at;
    return json(200, {
      ...summary,
      pending: !!expiresAt && new Date(expiresAt) > new Date(),
      // Set while a recent email change rules a deletion out.
      heldUntil: heldUntil?.toISOString() ?? null,
    });
  }

  if (method === 'DELETE') {
    const { error } = await requests().delete().eq('user_id', user.userId);
    if (error) throw new Error(`account_deletion_requests delete failed: ${error.message}`);
    return json(200, { cancelled: true });
  }

  if (isAdminAccount(user.email)) return json(403, { error: ADMIN_REFUSED });

  const typed = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!user.email || typed !== user.email.toLowerCase()) {
    return json(400, { error: "That isn't this account's email address. Check it and try again." });
  }

  if (await emailChangeHold(client, user.userId)) return json(403, { error: EMAIL_CHANGE_REFUSED });

  if (await overDailyCap(user.userId)) {
    return json(429, { error: "You've asked for this several times today. Use the newest email, or try again tomorrow." });
  }

  // The token is in the email and nowhere else; the table keeps its hash.
  const token = randomBytes(32).toString('hex');
  const { error: saveError } = await requests().upsert({
    user_id: user.userId,
    email: typed,
    token_hash: hashToken(token),
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + LINK_TTL_MINUTES * 60 * 1000).toISOString(),
  }, { onConflict: 'user_id' });
  if (saveError) {
    await giveBackRequest(user.userId);
    throw new Error(`account_deletion_requests upsert failed: ${saveError.message}`);
  }

  const link = deletionLink(token);
  const sent = await sendTransactionalEmail({
    to: user.email,
    replyTo: SUPPORT_ADDRESS,
    subject: 'Confirm deleting your Unstream account',
    html:
      `<p>Hi there,</p>` +
      `<p>Someone, hopefully you, asked to delete the Unstream account that uses this address. ` +
      `<strong>Nothing has been deleted yet.</strong></p>` +
      `<p><a href="${link}">Review and delete my account</a></p>` +
      `<p>The link opens your settings, where one last button deletes the account. It works once, for an hour, ` +
      `while you're signed in. There's no undo after that.</p>` +
      `<p>If this wasn't you, don't open the link. Someone may be signed in to your account: ` +
      `reply to this email and we'll help you secure it.</p>` +
      `<p>Unstream · <a href="${SITE}">unstream.stream</a></p>`,
    text:
      `Someone, hopefully you, asked to delete the Unstream account that uses this address. ` +
      `Nothing has been deleted yet.\n\n` +
      `Review and delete my account: ${link}\n\n` +
      `The link opens your settings, where one last button deletes the account. It works once, for an hour, ` +
      `while you're signed in. There's no undo after that.\n\n` +
      `If this wasn't you, don't open the link. Someone may be signed in to your account: ` +
      `reply to this email and we'll help you secure it.\n\nUnstream · ${SITE}`,
  });

  // No email, no pending request: otherwise Settings would say to check an inbox nothing went to.
  if (!sent.ok) {
    await requests().delete().eq('user_id', user.userId);
    await giveBackRequest(user.userId);
    return json(502, { error: "We couldn't send the confirmation email. Please try again in a moment." });
  }
  return json(202, { pending: true });
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'account security: deletes the account' },
  cors: 'account',
  methods: ['GET', 'POST', 'DELETE'],
  // Checked against Supabase every time, and refuses a session that owes its second step.
  auth: 'bearer',
  // GET only reads, on every visit to Settings.
  rateLimit: (method) => (method === 'GET' ? 'account' : 'strict'),
  jsonBody: true,
}, handleRequest));
