// Supabase client-side auth for artist claim flow.
// Uses the anon key (safe to expose) — RLS policies control access.

import { createClient, type SupabaseClient, type Session, type AuthError } from '@supabase/supabase-js';
import * as Sentry from '@sentry/react';
import { WELCOME_DISMISSED_KEY } from '../utils/welcome';
import { SECURITY_NUDGE_DISMISSED_KEY } from '../utils/securityNudge';

let client: SupabaseClient | null = null;

/**
 * Report an auth failure that Supabase *returned* rather than threw.
 *
 * Every function here hands back `{ error }`, so callers surface the message in
 * the UI and their try/catch never runs — which meant no failed sign-in has ever
 * reached Sentry. Wrong-password is excluded deliberately: it's the user's typo,
 * it happens constantly, and burying the real failures under it defeats the point.
 * What's left is the set worth waking up to — rate limits, disabled providers,
 * Supabase 5xx, and network failures during sign-in.
 */
function reportAuthFailure(operation: string, error: AuthError): void {
  if (error.message === 'Invalid login credentials') return;

  Sentry.captureMessage(`Auth failed: ${operation}`, {
    level: 'warning',
    tags: { context: 'auth.service', auth_operation: operation, auth_status: String(error.status ?? 'none') },
    extra: { errorMessage: error.message, errorCode: error.code, errorName: error.name },
  });
}

export function getSupabaseClient(): SupabaseClient | null {
  if (client) return client;

  const url = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

  if (!url || !anonKey) return null;

  client = createClient(url, anonKey, {
    auth: {
      // Sign-in links carry a one-time code that only the browser which asked for the link can
      // exchange, because only it holds the matching secret (PKCE). They used to carry the
      // session's tokens themselves, in the address, and the app took any it was handed: a link
      // with somebody else's tokens signed a visitor into that person's account without their
      // noticing, so whatever they saved, connected or paid for afterwards went to the stranger
      // (2026-12-03 audit). The cost: a link only works in the browser it was requested from.
      flowType: 'pkce',
      // AuthContext exchanges the code itself (handleSignInLink), because not every code that
      // lands on this site is ours: the extension's links land on /login too, and the auth server
      // burns a code tried with the wrong secret. Off, the client also never reads a session out
      // of the address, which is the point of the change above.
      detectSessionInUrl: false,
    },
  });
  return client;
}

export async function signInWithMagicLink(email: string, redirectTo: string): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: redirectTo },
  });

  if (error) reportAuthFailure('magicLink', error);
  return { error: error?.message ?? null };
}

export async function getSession(): Promise<Session | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data } = await supabase.auth.getSession();
  return data.session;
}

/** What became of a sign-in link that brought someone to this page. */
export type SignInLinkOutcome =
  /** Nothing in the address came from a sign-in link. */
  | 'none'
  /** The link signed this browser in. */
  | 'signed-in'
  /** A link the browser extension asked for, which the extension finishes itself. */
  | 'extension'
  /**
   * The link didn't sign anyone in: opened in a browser that didn't ask for it, already used,
   * expired, or answered with an error by the auth server.
   */
  | 'failed';

/** The query parameter the browser extension adds to its own sign-in links (apps/extension). */
export const EXTENSION_SIGN_IN_PARAM = 'extension_sign_in';

// What a sign-in link leaves in the address, all of which is removed once it has been read.
const SIGN_IN_LINK_PARAMS = ['code', 'error', 'error_code', 'error_description', 'sb_flow_id', EXTENSION_SIGN_IN_PARAM];

/**
 * Finish a sign-in link that brought someone to this page, then take its traces out of the
 * address. Called once, by AuthContext, before it says whether anyone is signed in.
 *
 * A link's `code` is exchanged only with the secret this browser stored when it asked for the
 * link; with none stored the client refuses without contacting the server, so a code meant for
 * another browser is never spent. A code the extension asked for is left alone entirely: its
 * content script has already passed it to the extension, which holds that secret.
 *
 * Tokens in the address (`#access_token=…`, the old implicit flow) are never read, only removed:
 * accepting them is how a stranger's session used to be planted.
 */
export async function handleSignInLink(): Promise<SignInLinkOutcome> {
  const supabase = getSupabaseClient();
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const code = url.searchParams.get('code');
  const linkError = url.searchParams.get('error') ?? hash.get('error');
  const forExtension = url.searchParams.has(EXTENSION_SIGN_IN_PARAM);
  const hadTokens = hash.has('access_token');

  let outcome: SignInLinkOutcome = 'none';
  if (forExtension) {
    outcome = 'extension';
  } else if (code && supabase) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    outcome = data.session && !error ? 'signed-in' : 'failed';
    // A missing secret is the ordinary "opened in another browser" case, not worth a report.
    if (error && error.name !== 'AuthPKCECodeVerifierMissingError') reportAuthFailure('linkExchange', error);
  } else if (linkError || hadTokens) {
    outcome = 'failed';
  }

  if (outcome !== 'none') {
    for (const param of SIGN_IN_LINK_PARAMS) url.searchParams.delete(param);
    // A hash carrying tokens or a link error goes; any other hash (an anchor) stays.
    if (hadTokens || hash.has('error')) url.hash = '';
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }
  return outcome;
}

export async function signInWithPassword(email: string, password: string): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) reportAuthFailure('passwordLogin', error);
  return { error: error?.message ?? null };
}

export async function resetPasswordForEmail(email: string, redirectTo: string): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) reportAuthFailure('resetPassword', error);
  return { error: error?.message ?? null };
}

export async function updatePassword(newPassword: string): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.updateUser({
    password: newPassword,
    data: { has_password: true },
  });
  return { error: error?.message ?? null };
}

/**
 * Ask Supabase for a fresh session after the server-side admin API changed the account's
 * email (UNS-212). The held access token still carries the old email in its claims until
 * it expires (~1h); a refresh re-issues one with the new address, and the USER_UPDATED
 * event refreshes `user` in AuthContext. No re-login needed.
 */
export async function refreshSessionAfterEmailChange(): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { data, error } = await supabase.auth.refreshSession();
  return { error: error?.message ?? (data.session ? null : 'No session returned') };
}

/**
 * Record on the account that the dashboard welcome was dismissed. `data` is merged into
 * `user_metadata` by Supabase, so this leaves `has_password` alone. The resulting
 * USER_UPDATED event is what refreshes `user` in AuthContext.
 */
export async function dismissWelcome(): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.updateUser({
    data: { [WELCOME_DISMISSED_KEY]: new Date().toISOString() },
  });
  if (error) reportAuthFailure('dismissWelcome', error);
  return { error: error?.message ?? null };
}

/**
 * Record on the account that the two-step-verification nudge was dismissed.
 * Same shape and reasoning as dismissWelcome above.
 */
export async function dismissSecurityNudge(): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Auth not configured' };

  const { error } = await supabase.auth.updateUser({
    data: { [SECURITY_NUDGE_DISMISSED_KEY]: new Date().toISOString() },
  });
  if (error) reportAuthFailure('dismissSecurityNudge', error);
  return { error: error?.message ?? null };
}

export async function signOut(): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  await supabase.auth.signOut();
}
