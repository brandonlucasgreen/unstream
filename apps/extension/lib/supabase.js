// Supabase auth client for the Unstream browser extension.
// Implements the auth REST API directly (no SDK dependency) because
// the extension has no build step and can't import @supabase/supabase-js.
// Tokens are persisted to chrome.storage.local so users stay signed in
// across browser restarts and service worker cold starts.

const SUPABASE_URL = 'https://bwogclqzpsbvqbyhhqbz.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJ3b2djbHF6cHNidnFieWhocWJ6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMzMTMyODcsImV4cCI6MjA4ODg4OTI4N30.AUcgWjqcsIbcTm-RkjaY2jtVMYmAHaPVE52oGeOsblM';

const AUTH_URL = `${SUPABASE_URL}/auth/v1`;

function authHeaders(accessToken) {
  const headers = {
    'apikey': SUPABASE_ANON_KEY,
    'Content-Type': 'application/json',
  };
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;
  return headers;
}

// ---- Session persistence ----

const SESSION_KEY = 'unstream_auth_session';

export async function getStoredSession() {
  const result = await chrome.storage.local.get(SESSION_KEY);
  const session = result[SESSION_KEY];
  if (!session || !session.access_token) return null;
  // Check expiry (refresh 60s before it actually expires)
  if (session.expires_at && session.expires_at * 1000 < Date.now() + 60000) {
    // Token expired — try refresh
    const refreshed = await refreshSession(session);
    if (refreshed.session) return refreshed.session;
    // Only Supabase saying no ends the session. Clearing on any failure signed people out for
    // good whenever the browser opened offline or a laptop woke before Wi-Fi did; an unreachable
    // server keeps the stored session, and the next call tries the refresh again.
    if (refreshed.rejected) {
      await clearSession();
      return null;
    }
    return session;
  }
  return session;
}

// Whether a failed refresh response means the session is over (Supabase rejected the refresh
// token), as opposed to the server being unavailable for now. 429 is rate limiting, not a no.
export function refreshRejectsSession(status) {
  return status >= 400 && status < 500 && status !== 429;
}

async function storeSession(session) {
  if (session) {
    await chrome.storage.local.set({ [SESSION_KEY]: session });
  } else {
    await chrome.storage.local.remove(SESSION_KEY);
  }
}

async function clearSession() {
  await chrome.storage.local.remove(SESSION_KEY);
}

// ---- Auth API ----

// Sign in with email + password
export async function signInWithPassword(email, password) {
  const response = await fetch(`${AUTH_URL}/token?grant_type=password`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password }),
  });

  const data = await response.json();

  if (!response.ok) {
    return { error: data.error_description || data.msg || data.message || 'Sign in failed' };
  }

  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
    user: data.user,
  };

  await storeSession(session);
  return { session };
}

// ---- Sign-in links (PKCE) ----
//
// A sign-in link carries a one-time code, which the auth server swaps for a session only
// together with a secret (the "verifier") that this extension made when it asked for the link
// and never sent anywhere. Until 2026-12-03 links carried the session's tokens themselves, and
// the extension stored whatever tokens a page on unstream.stream/login showed it: a link with a
// stranger's tokens signed the extension into the stranger's account, and every artist saved from
// then on went to them. Now a link only works if this extension asked for it, for that address.

// Where a sign-in link sends the browser. content/auth-bridge.js runs on this page and passes the
// code here; the marker tells the website the code is the extension's, so it doesn't try (and
// spend) it itself (apps/web/src/services/auth.ts, handleSignInLink). It goes in the query string,
// where the auth server reads it: sent in the body, as it was before, it was ignored, and links
// landed on the home page where nothing passed them to the extension.
export const SIGN_IN_REDIRECT = 'https://unstream.stream/login?extension_sign_in=1';

const PENDING_SIGN_IN_KEY = 'unstream_pending_sign_in';

// A link is good for an hour; one the extension asked for longer ago than that can't be finished.
const PENDING_SIGN_IN_TTL_MS = 60 * 60 * 1000;

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A fresh verifier and its S256 challenge (RFC 7636). */
export async function createPkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

// Send a sign-in link (OTP) to the user's email
export async function signInWithOtp(email) {
  const { verifier, challenge } = await createPkcePair();
  // Kept before the request, so a link that arrives quickly finds it. A newer request replaces
  // it, as the auth server's newer link replaces the older one.
  await chrome.storage.local.set({
    [PENDING_SIGN_IN_KEY]: { verifier, email: email.trim().toLowerCase(), requestedAt: Date.now() },
  });

  const response = await fetch(`${AUTH_URL}/otp?redirect_to=${encodeURIComponent(SIGN_IN_REDIRECT)}`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      email,
      create_user: true,
      code_challenge: challenge,
      code_challenge_method: 's256',
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    await chrome.storage.local.remove(PENDING_SIGN_IN_KEY);
    return { error: data.error_description || data.msg || data.message || 'Failed to send magic link' };
  }

  return { success: true };
}

// Sign out — revoke the refresh token
export async function signOut() {
  const session = await getStoredSession();
  if (session?.refresh_token) {
    try {
      await fetch(`${AUTH_URL}/logout`, {
        method: 'POST',
        headers: authHeaders(session.access_token),
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
    } catch {
      // Best effort — if the network call fails, we still clear locally
    }
  }
  await clearSession();
}

// Refresh an expired access token. Resolves to { session } on success, { rejected: true } when
// Supabase refused the refresh token, or { unavailable: true } when it couldn't be asked.
async function refreshSession(session) {
  if (!session?.refresh_token) return { rejected: true };

  try {
    const response = await fetch(`${AUTH_URL}/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });

    if (!response.ok) {
      return refreshRejectsSession(response.status) ? { rejected: true } : { unavailable: true };
    }

    const data = await response.json();
    const newSession = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at,
      user: data.user,
    };

    await storeSession(newSession);
    return { session: newSession };
  } catch {
    // Offline, DNS, a dropped connection: nothing was decided about the session.
    return { unavailable: true };
  }
}

// Get a valid access token (refreshing if needed)
export async function getAccessToken() {
  const session = await getStoredSession();
  return session?.access_token || null;
}

// Get current user info from stored session
export async function getCurrentUser() {
  const session = await getStoredSession();
  return session?.user || null;
}

/**
 * Finish a sign-in link: swap its code for a session, with the verifier kept when the link was
 * asked for. `url` is the page the link opened (content/auth-bridge.js). Returns the session, or
 * null when there is nothing to finish: no link asked for, one asked for too long ago, a code the
 * auth server refuses, or a session for an address other than the one the link was sent to.
 * Tokens in the address are never read.
 */
export async function handleMagicLinkCallback(url) {
  try {
    const parsed = new URL(url);
    const code = parsed.searchParams.get('code');
    if (!code || !parsed.searchParams.has('extension_sign_in')) return null;

    const { [PENDING_SIGN_IN_KEY]: pending } = await chrome.storage.local.get(PENDING_SIGN_IN_KEY);
    if (!pending?.verifier) return null;
    if (Date.now() - pending.requestedAt > PENDING_SIGN_IN_TTL_MS) {
      await chrome.storage.local.remove(PENDING_SIGN_IN_KEY);
      return null;
    }

    const response = await fetch(`${AUTH_URL}/token?grant_type=pkce`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ auth_code: code, code_verifier: pending.verifier }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.access_token || !data.user) return null;
    // The account the link was sent to, and no other.
    if ((data.user.email || '').toLowerCase() !== pending.email) return null;

    const expiresAt = data.expires_at
      ?? (data.expires_in ? Math.floor(Date.now() / 1000) + Number(data.expires_in) : null);
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: expiresAt,
      user: data.user,
    };

    await storeSession(session);
    await chrome.storage.local.remove(PENDING_SIGN_IN_KEY);
    return session;
  } catch {
    return null;
  }
}

// ---- Device ID ----

const DEVICE_ID_KEY = 'unstream_device_id';
let deviceIdCache = null;

export async function getDeviceId() {
  if (deviceIdCache) return deviceIdCache;
  const result = await chrome.storage.local.get(DEVICE_ID_KEY);
  if (result[DEVICE_ID_KEY]) {
    deviceIdCache = result[DEVICE_ID_KEY];
    return deviceIdCache;
  }
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ [DEVICE_ID_KEY]: id });
  deviceIdCache = id;
  return id;
}