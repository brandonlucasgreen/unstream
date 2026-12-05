// GET /api/me/buffer/callback — where Buffer sends someone back to after they approve (or
// decline) connecting their account. The rest of the Buffer connection is me-buffer.ts, whose
// header describes the whole flow.
//
// **It carries no Authorization header**: it's a top-level redirect from Buffer, not a fetch
// from our page. It has no user to check a gate against: it redeems a `state` that /start
// minted, and /start is signed-in, past the second step and behind the feature gates. Who the
// connection belongs to is held server-side against that opaque `state`, alongside the PKCE
// verifier, and both are consumed on first use.
//
// What it does check is that this is the browser that pressed Connect: /start left it a cookie,
// and a callback without that cookie is refused before the code is redeemed (me-buffer.ts,
// FLOW_COOKIE, says what that stops).
//
// Every answer is a redirect back into the app with a word about how it went, never JSON: a
// person's browser is what is looking at it.
//
// Routed in netlify.toml ahead of `/api/me/buffer/*`. Its URL is registered with the OAuth
// client, so it has to stay exactly `/api/me/buffer/callback`.

import { timingSafeEqual } from 'node:crypto';
import { getRedis } from './redis';
import { endpoint, type PublicRequest } from './http/endpoint';
import { listOrganizations } from './buffer-client';
import { bufferOAuthConfigured, exchangeCode } from './buffer-oauth';
import { saveBufferConnection } from './buffer-db';
import {
  DEFAULT_RETURN_PATH,
  FLOW_COOKIE,
  FLOW_STATE_PATTERN,
  flowBrowserHash,
  flowCookieHeader,
  flowKey,
  isAllowedReturnPath,
  type PendingFlow,
} from './me-buffer';
import { resumeAfterReconnect } from './release-autopost-db';
import { Sentry, withSentry } from '../lib/sentry';

function siteOrigin(): string {
  return (process.env.URL ?? 'https://unstream.stream').replace(/\/+$/, '');
}

/** Send them back to the page that started it, with a word about how it went. */
function redirectBack(outcome: string, returnTo: string = DEFAULT_RETURN_PATH) {
  const path = isAllowedReturnPath(returnTo) ? returnTo : DEFAULT_RETURN_PATH;
  // The flow is over either way, so its cookie goes too.
  return {
    status: 302,
    raw: '',
    headers: { Location: `${siteOrigin()}${path}?buffer=${outcome}`, 'Set-Cookie': flowCookieHeader('') },
  };
}

/** Whether the request's cookies hold the value this flow was started with. */
function isStartingBrowser(cookieHeader: string | undefined, expectedHash: string | undefined): boolean {
  if (!cookieHeader || !expectedHash) return false;
  const cookie = cookieHeader
    .split(';')
    .map(part => part.trim())
    .find(part => part.startsWith(`${FLOW_COOKIE}=`));
  if (!cookie) return false;
  const presented = Buffer.from(flowBrowserHash(cookie.slice(FLOW_COOKIE.length + 1)));
  const expected = Buffer.from(expectedHash);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

async function handleRequest({ rawUrl, headers }: PublicRequest) {
  if (!bufferOAuthConfigured()) return redirectBack('unavailable');

  const url = (() => { try { return new URL(rawUrl ?? ''); } catch { return null; } })();
  const state = url?.searchParams.get('state') ?? '';
  const code = url?.searchParams.get('code') ?? '';
  const denied = url?.searchParams.get('error');
  // Anything that isn't shaped like a state /start mints is never looked up: this endpoint is
  // public and unlimited, and Redis is billed per command.
  if (!FLOW_STATE_PATTERN.test(state)) return redirectBack('failed');

  const redis = getRedis();
  if (!redis) return redirectBack('failed');

  // Consume the flow: read and delete in one command, so a replayed callback finds nothing.
  // Read even when they declined, to know which page to send them back to.
  const pending = await redis.getdel<PendingFlow>(flowKey(state));
  const returnTo = pending?.returnTo;
  if (denied) return redirectBack(denied === 'access_denied' ? 'cancelled' : 'failed', returnTo);
  if (!code) return redirectBack('failed', returnTo);
  if (!pending?.userId || !pending.verifier) return redirectBack('expired');
  // Before the code is redeemed: an approval given in some other browser is not this account's.
  if (!isStartingBrowser(headers.cookie ?? headers.Cookie, pending.browser)) {
    Sentry.captureMessage('[buffer] callback from a browser that did not start the flow', {
      level: 'warning',
      tags: { buffer: 'oauth-callback-other-browser' },
      extra: { userId: pending.userId },
    });
    return redirectBack('failed', returnTo);
  }

  try {
    const tokens = await exchangeCode(code, pending.verifier);
    // Without a refresh token the connection can't outlive this access token: it ends in an
    // hour, whatever happens meanwhile. Said now, with what Buffer granted, rather than only
    // when it dies.
    if (!tokens.refreshToken) {
      Sentry.captureMessage('[buffer] connected without a refresh token: this connection will end within the hour', {
        level: 'error',
        tags: { buffer: 'connect-without-refresh-token' },
        extra: { userId: pending.userId, scope: tokens.scope },
      });
    }
    // Kept only when there's no choice to make; otherwise the page asks.
    const organizations = await listOrganizations(tokens.accessToken);
    await saveBufferConnection(pending.userId, tokens, organizations.length === 1 ? organizations[0].id : null);
    // Release autopost paused for the lost connection starts again, where it posts from one of
    // this account's organizations. Reported rather than failing the connect: the connection
    // is saved, and the Promote page's Save also resumes.
    try {
      await resumeAfterReconnect(pending.userId, organizations.map(o => o.id));
    } catch (error) {
      Sentry.captureException(error, { tags: { buffer: 'autopost-resume' } });
    }
    return redirectBack('connected', returnTo);
  } catch (error) {
    Sentry.captureException(error, { tags: { buffer: 'oauth-callback' } });
    return redirectBack('failed', returnTo);
  }
}

// Public, with no CORS (nothing fetches it; a browser navigates to it) and no rate limit: a
// guessed `state` finds nothing to redeem, and one that isn't shaped like ours costs nothing.
export const handler = withSentry(endpoint({
  mcp: { exclude: 'public posting: the Buffer OAuth callback, which a browser follows' },
  cors: 'none',
  methods: ['GET'],
  auth: 'none',
  rateLimit: 'none',
  jsonBody: false,
}, handleRequest));
