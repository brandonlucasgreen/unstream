// API endpoint: /api/me/email/confirm
// POST — { token: string }: confirm a pending email change. Called by the Settings page
// when it loads with ?confirm_email=<token> (the link in the confirmation email) and the
// visitor is signed in.
//
// On success the auth account's email is swapped to the pending address, the pending row
// is deleted, and the response says so — the client refreshes its own session so the JWT
// picks up the new email claim. The SPA redirects to /settings, which shows the success
// banner. Failures return a message the banner can show; the pending row is only deleted
// when no retry could still succeed.

import { withSentry } from '../lib/sentry';
import { createClient } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'crypto';
import { getClient } from './db';
import { escapeHtml } from '../shared/html';
import { sendTransactionalEmail } from '../lib/resend';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';

// Tokens are minted in me-email as randomBytes(32).toString('hex') — always 64 hex chars.
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

// Shapes Supabase uses when the target address is already on another account. Matched
// narrowly on purpose: `updateError.message` is free-form, and a match deletes the pending
// row for good. A bare /\bexists\b/ catch-all also matched unrelated transient errors
// ("relation ... does not exist") and cancelled a change a retry could still complete.
const DUPLICATE_EMAIL_ERROR =
  /already[\s\S]*?(?:registered|in use|exists)|email address[\s\S]*?already/i;

const SUPPORT_ADDRESS = 'support@unstream.stream';

/**
 * Tell the address the account just left that it has been replaced. The confirmation link only
 * ever reached the NEW address, so until this existed someone holding a signed-in session could
 * move an account to their own address and its owner would hear nothing at all (2026-12-03
 * audit). The change is already made, so a failed send is reported by sendTransactionalEmail
 * and the confirm still succeeds.
 */
async function tellOldAddress(oldEmail: string, newEmail: string): Promise<void> {
  await sendTransactionalEmail({
    to: oldEmail,
    replyTo: SUPPORT_ADDRESS,
    subject: 'Your Unstream email address was changed',
    html:
      `<p>Hi there,</p>` +
      `<p>The email address on your Unstream account was just changed from this one to ` +
      `<strong>${escapeHtml(newEmail)}</strong>. Sign-in links and notifications go there from now on.</p>` +
      `<p>If you made this change, there's nothing to do.</p>` +
      `<p>If you didn't, reply to this email right away and we'll help you get your account back.</p>` +
      `<p>Unstream · <a href="https://unstream.stream">unstream.stream</a></p>`,
    text:
      `The email address on your Unstream account was just changed from this one to ${newEmail}. ` +
      `Sign-in links and notifications go there from now on.\n\n` +
      `If you made this change, there's nothing to do.\n\n` +
      `If you didn't, reply to this email right away and we'll help you get your account back.\n\n` +
      `Unstream · https://unstream.stream`,
  });
}

async function handleRequest({ user, body }: SignedInRequest): Promise<EndpointResult> {
  const json = (status: number, body: unknown): EndpointResult => ({
    status,
    body,
    headers: { 'Cache-Control': 'private, no-store' },
  });

  const token = typeof body.token === 'string' ? body.token.trim().toLowerCase() : '';
  if (!TOKEN_PATTERN.test(token)) {
    return json(400, { error: 'This confirmation link is incomplete or malformed. Start a new email change from Settings.' });
  }

  const client = getClient();
  if (!client) {
    return json(500, { error: 'Database not configured' });
  }

  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !serviceKey) {
    return json(500, { error: 'Database not configured' });
  }

  const { data: pending, error: pendingError } = await client
    .from('email_change_requests')
    .select('user_id, new_email, token_hash, expires_at')
    .eq('user_id', user.userId)
    .maybeSingle();

  if (pendingError) {
    // 42P01 (table not there) pre-merge: the confirmation link can't be real yet — say so
    // plainly instead of a bare 500 (same preview-goes-live-later situation as me-email.ts).
    if (pendingError.code === '42P01' || /relation .* does not exist|schema cache/i.test(pendingError.message)) {
      console.warn('[me-email-confirm] email_change_requests table not present yet — nothing to confirm');
      return json(503, { error: 'Email changes are not available yet. Try again after the next release.' });
    }
    console.error('[me-email-confirm] Error loading pending change:', pendingError.message);
    return json(500, { error: 'Could not look up the pending change' });
  }

  // A missing row means expired-and-swept, already confirmed, or a link for a different
  // account than the one signed in here. One message for all three — no oracle either way.
  if (!pending) {
    return json(404, {
      error: 'No pending email change for this account. The link may have expired or already been used, or it belongs to a different account. Start a new change from Settings.',
    });
  }

  // Expiry first: a stale link cannot succeed whatever the token is, so short-circuit (410)
  // before any crypto work. Safe to sweep pre-compare because the row is scoped to the
  // signed-in account (no cross-account oracle) and an expired row has no retry left.
  if (new Date(pending.expires_at).getTime() <= Date.now()) {
    const { error: expiredSweepError } = await client
      .from('email_change_requests')
      .delete()
      .eq('user_id', user.userId);
    if (expiredSweepError) {
      // Best-effort sweep (42P01 pre-merge = table not live yet); never gates the 410.
      console.warn('[me-email-confirm] expired-row sweep skipped:', expiredSweepError.message);
    }
    return json(410, { error: 'This confirmation link has expired. Start a new email change from Settings.' });
  }

  // Compare SHA-256 digests, timing-safe. me-email stored sha256(token); hash this token
  // the same way and compare bytes. A mismatch must not delete the row — the real email
  // may still be in transit, or a newer request replaced this link's row.
  const candidate = createHash('sha256').update(token).digest();
  const stored = Buffer.from(pending.token_hash, 'hex');
  const tokenMatches = stored.length === candidate.length && timingSafeEqual(stored, candidate);

  if (!tokenMatches) {
    return json(403, {
      error: 'This confirmation link is not valid. Open the link from the newest confirmation email, or start a new email change from Settings.',
    });
  }

  // --- Confirmed. Apply the change. ---

  // Apply via the admin API with the service client (same pattern as me-password). If the
  // address is already on another account, Supabase rejects the update; that surfaces as a
  // 409 and the dead.pending row is cleaned up — the change can never go through.
  const serviceClient = createClient(url, serviceKey);
  const { error: updateError } = await serviceClient.auth.admin.updateUserById(user.userId, {
    email: pending.new_email,
    // The user just proved the new address is reachable by clicking the link, so marking
    // it confirmed is the honest state — and it stops Supabase from sending its own second
    // "confirm your email" message for an address we already know they receive.
    email_confirm: true,
  });

  if (updateError) {
    if (DUPLICATE_EMAIL_ERROR.test(updateError.message)) {
      // Someone else holds the address now (e.g. they confirmed their own change to it
      // first). The pending row can never succeed; delete it and say so plainly. The
      // delete is best-effort (42P01 pre-merge = table not live yet) — the 409 stands.
      const { error: dupSweepError } = await client
        .from('email_change_requests')
        .delete()
        .eq('user_id', user.userId);
      if (dupSweepError) {
        console.warn('[me-email-confirm] duplicate-conflict row sweep skipped:', dupSweepError.message);
      }
      return json(409, {
        error: 'That email address is already on another Unstream account. The pending change was cancelled — start a new one from Settings with a different address.',
      });
    }
    console.error('[me-email-confirm] Error applying email change:', updateError.message);
    return json(500, { error: 'Could not apply the email change. Try the link again in a moment.' });
  }

  // One-shot: burn the token. Anything failing past this point has already changed the
  // email, so a failed delete is logged, not surfaced — the update is idempotent on a
  // repeat, and a stale row self-heals (either this row is replaced by the next request
  // for the same account, or the next confirm attempt deletes it).
  const { error: cleanupError } = await client
    .from('email_change_requests')
    .delete()
    .eq('user_id', user.userId);
  if (cleanupError) {
    console.error('[me-email-confirm] pending-row cleanup failed', cleanupError.message);
  }

  // The token verified here still carries the address the account had until a moment ago.
  if (user.email && user.email.toLowerCase() !== pending.new_email.toLowerCase()) {
    await tellOldAddress(user.email, pending.new_email);
  }

  // The access token the client holds still carries the old email in its claims until it
  // expires (~1h). The client refreshes its session against the auth server after this
  // response, which re-issues a token with the new address — no re-login needed.
  return json(200, { confirmed: true, email: pending.new_email });
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'account security: changes how someone signs in or who they are' },
  cors: 'account',
  // POST is the whole surface. The 404 the handler answers is not about the method: it means
  // "no pending change for this account", which is a real not-found.
  methods: ['POST'],
  auth: 'account',
  // Any signed-in visitor can carry a token in from a link; the token itself is the
  // authorization, and the session says which account the change applies to. The strict tier,
  // counted against the account, caps guessed-token floods.
  rateLimit: 'strict',
  jsonBody: true,
}, handleRequest));
