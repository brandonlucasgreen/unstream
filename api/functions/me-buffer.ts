// API endpoint: the user's own Buffer connection, for release autopost and campaigns
// (docs/specs/release-autopost-spec.md).
//
//   POST   /api/me/buffer/start   begin connecting
//   DELETE /api/me/buffer         disconnect
//
// /start returns the URL to send them to. Optional body { returnTo }: the page to come back to.
// Buffer then redirects to /api/me/buffer/callback, which exchanges the code and stores the tokens.
// Which organization and channels to post to is each artist's own setting, chosen on the Promote
// page (artist-promote.ts), not here.
//
// **The callback carries no Authorization header** — it's a top-level redirect from Buffer, not
// a fetch from our page. So who it belongs to is held server-side against the opaque `state`,
// alongside the PKCE verifier, and both are consumed on first use. That makes it a different
// kind of endpoint from this one (public, answers with a redirect), so it is a function of its
// own, me-buffer-callback.ts. What the two share (the pending flow, where a connection may
// return to) is exported from here.

import { getRedis } from './redis';
import { isUrlHostnameAllowed } from './middleware';
import { endpoint, type SignedInRequest } from './http/endpoint';
import {
  buildAuthorizeUrl,
  bufferOAuthConfigured,
  createPkcePair,
} from './buffer-oauth';
import { clearBufferConnection } from './buffer-db';
import { pauseAfterDisconnect } from './release-autopost-db';
import { Sentry, withSentry } from '../lib/sentry';
import { createHash, randomBytes } from 'node:crypto';

/** Long enough to sign in to Buffer and approve, short enough that a leaked state is useless. */
const FLOW_TTL_SECONDS = 600;

/** Where a pending connection is held in Redis, between /start and the callback. */
export const flowKey = (state: string) => `buffer-oauth:${state}`;

/** Where they land after connecting when the page that started it didn't say. */
export const DEFAULT_RETURN_PATH = '/my-artists';

/**
 * The pages that may start a connection and be returned to: the Promote page's Autopost and
 * Campaigns tabs (either may be where an artist connects Buffer), and the default return for a
 * /start that names no page — the same answer either way, so an explicit one can't fail where
 * omitting it succeeds. An allowlist rather than "any path", so a crafted /start can't send
 * someone back to an arbitrary page. Same origin either way, so there is no open redirect.
 */
export function isAllowedReturnPath(path: unknown): path is string {
  return typeof path === 'string'
    && (path === DEFAULT_RETURN_PATH || /^\/promote\/[A-Za-z0-9_-]+(\/campaigns)?$/.test(path));
}

/**
 * What /start keeps for the callback to redeem. `browser` ties the flow to the browser that
 * started it: the SHA-256 of a random value that browser alone holds, in FLOW_COOKIE.
 */
export interface PendingFlow { userId: string; verifier: string; browser: string; returnTo?: string }

// The callback carries no sign-in, so without this nothing said the person approving at Buffer
// was the person who pressed Connect. Anyone signed in could start a flow, send its Buffer
// address to someone else, and have THAT person's Buffer account (their Instagram and Facebook
// channels) saved to their own Unstream account when the other person approved (2026-12-03
// audit). The cookie is set on the response to /start and sent back with the callback, which is
// a top-level navigation from Buffer, so SameSite=Lax lets it through; a browser that never
// called /start has no cookie and its callback is refused.
export const FLOW_COOKIE = 'unstream_buffer_flow';

/** The value stored against the flow: never the cookie itself. */
export function flowBrowserHash(cookieValue: string): string {
  return createHash('sha256').update(cookieValue).digest('hex');
}

/** The shape of a `state` /start mints (32 random bytes, base64url). Nothing else is looked up. */
export const FLOW_STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The Set-Cookie header for the flow cookie. An empty value clears it. Sent only to the callback
 * path, never readable by page script, and Secure everywhere but `npm run dev` on http://localhost.
 */
export function flowCookieHeader(value: string): string {
  const secure = (process.env.URL ?? 'https://unstream.stream').startsWith('https:') ? '; Secure' : '';
  const maxAge = value ? FLOW_TTL_SECONDS : 0;
  return `${FLOW_COOKIE}=${value}; Path=/api/me/buffer/callback; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

/**
 * Forget the connection. It belongs to the user, so this covers every artist they manage.
 *
 * Only our own record goes: revoking Unstream's access is done in Buffer's settings, and posts
 * already in Buffer stay there. The pause makes the Promote page say why posting stopped now,
 * rather than after the next sweep. The sweep pauses anyone it finds without a connection anyway,
 * so a pause that fails is reported and the disconnect still stands.
 */
async function disconnect(userId: string) {
  await clearBufferConnection(userId);
  try {
    await pauseAfterDisconnect(userId);
  } catch (error) {
    Sentry.captureException(error, { tags: { buffer: 'disconnect-pause' } });
  }
  return { status: 200, body: { connected: false } };
}

async function handleRequest({ method, user, body }: SignedInRequest) {
  if (method === 'DELETE') return disconnect(user.userId);

  if (!bufferOAuthConfigured()) return { status: 200, body: { available: false } };

  const redis = getRedis();
  if (!redis) return { status: 503, body: { error: 'Cannot start the connection right now' } };

  if (body.returnTo !== undefined && !isAllowedReturnPath(body.returnTo)) {
    return { status: 400, body: { error: 'That page can’t start a Buffer connection' } };
  }

  const state = randomBytes(32).toString('base64url');
  const { verifier, challenge } = createPkcePair();
  const browserKey = randomBytes(32).toString('base64url');
  const flow: PendingFlow = {
    userId: user.userId,
    verifier,
    browser: flowBrowserHash(browserKey),
    ...(body.returnTo ? { returnTo: body.returnTo as string } : {}),
  };
  await redis.set(flowKey(state), flow, { ex: FLOW_TTL_SECONDS });

  const authorizeUrl = buildAuthorizeUrl(state, challenge);
  if (!isUrlHostnameAllowed(authorizeUrl)) return { status: 500, body: { error: 'Buffer auth host not allowed' } };
  return { status: 200, body: { authorizeUrl }, headers: { 'Set-Cookie': flowCookieHeader(browserKey) } };
}

// Signed in and past the second step: this decides which Buffer account an artist's posts go out
// from. The callback is the one leg that isn't, and it is not this function (see the header).
export const handler = withSentry(endpoint({
  mcp: { exclude: "public posting: sends posts to an artist's social accounts" },
  cors: 'site',
  methods: ['POST', 'DELETE'],
  auth: 'accountWithSecondStep',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
