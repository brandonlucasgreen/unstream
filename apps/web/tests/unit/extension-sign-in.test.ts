// The extension's sign-in links (PKCE, 2026-12-03).
//
// Its links used to carry the session's tokens in the address, and the extension stored whatever
// tokens it was shown on unstream.stream/login: a link with a stranger's tokens signed it into
// the stranger's account. They also never reached the extension, because the redirect address was
// sent where the auth server doesn't read it. Now a link carries a code that only this extension's
// stored verifier can exchange, for the address it was sent to, and only the popup may ask for
// the session.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import {
  SIGN_IN_REDIRECT,
  createPkcePair,
  handleMagicLinkCallback,
  signInWithOtp,
} from '../../../../apps/extension/lib/supabase.js';
import { isMessageAllowed } from '../../../../apps/extension/lib/message-senders.js';

const SESSION_KEY = 'unstream_auth_session';
const PENDING_KEY = 'unstream_pending_sign_in';
const LINK = 'https://unstream.stream/login?extension_sign_in=1&code=the-code';

let store: Record<string, unknown>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  store = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key in store ? { [key]: store[key] } : {})),
        set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(store, items); }),
        remove: vi.fn(async (key: string) => { delete store[key]; }),
      },
    },
  });
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const tokenResponse = (email = 'fan@example.com') => new Response(JSON.stringify({
  access_token: 'access',
  refresh_token: 'refresh',
  expires_in: 3600,
  expires_at: 2_000_000_000,
  user: { id: 'u1', email },
}), { status: 200 });

describe('createPkcePair', () => {
  it('makes an S256 challenge of a random verifier', async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect((await createPkcePair()).verifier).not.toBe(verifier);
  });
});

describe('signInWithOtp', () => {
  it('asks for a PKCE link to the sign-in page, with the address in the query string', async () => {
    await signInWithOtp(' Fan@Example.com ');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://bwogclqzpsbvqbyhhqbz.supabase.co/auth/v1/otp?redirect_to=${encodeURIComponent(SIGN_IN_REDIRECT)}`);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ email: ' Fan@Example.com ', create_user: true, code_challenge_method: 's256' });
    expect(body).not.toHaveProperty('options');

    const pending = store[PENDING_KEY] as { verifier: string; email: string };
    expect(pending.email).toBe('fan@example.com');
    expect(body.code_challenge).toBe(createHash('sha256').update(pending.verifier).digest('base64url'));
    expect(JSON.stringify(body)).not.toContain(pending.verifier);
  });

  it('forgets the verifier when the link could not be sent', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ msg: 'rate limited' }), { status: 429 }));
    expect(await signInWithOtp('fan@example.com')).toEqual({ error: 'rate limited' });
    expect(store[PENDING_KEY]).toBeUndefined();
  });
});

describe('handleMagicLinkCallback', () => {
  const pending = (overrides: Record<string, unknown> = {}) => {
    store[PENDING_KEY] = { verifier: 'the-verifier', email: 'fan@example.com', requestedAt: Date.now(), ...overrides };
  };

  it('exchanges the code with the stored verifier and keeps the session', async () => {
    pending();
    fetchMock.mockResolvedValueOnce(tokenResponse());

    const session = await handleMagicLinkCallback(LINK);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://bwogclqzpsbvqbyhhqbz.supabase.co/auth/v1/token?grant_type=pkce');
    expect(JSON.parse(String(init.body))).toEqual({ auth_code: 'the-code', code_verifier: 'the-verifier' });
    expect(session?.access_token).toBe('access');
    expect(store[SESSION_KEY]).toEqual(session);
    expect(store[PENDING_KEY]).toBeUndefined();
  });

  it('never stores tokens handed over in the address', async () => {
    // The attack: a page showing someone else's session.
    pending();
    const result = await handleMagicLinkCallback('https://unstream.stream/login#access_token=theirs&refresh_token=theirs&expires_in=3600');
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store[SESSION_KEY]).toBeUndefined();
  });

  it('does nothing with a code when the extension asked for no link', async () => {
    expect(await handleMagicLinkCallback(LINK)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing with a link asked for more than an hour ago', async () => {
    pending({ requestedAt: Date.now() - 61 * 60 * 1000 });
    expect(await handleMagicLinkCallback(LINK)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store[PENDING_KEY]).toBeUndefined();
  });

  it('refuses a session for an address other than the one the link was sent to', async () => {
    pending();
    fetchMock.mockResolvedValueOnce(tokenResponse('someone-else@example.com'));
    expect(await handleMagicLinkCallback(LINK)).toBeNull();
    expect(store[SESSION_KEY]).toBeUndefined();
  });

  it('keeps the pending link when the auth server refuses a code, so the real one still works', async () => {
    pending();
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 400 }));
    expect(await handleMagicLinkCallback(LINK)).toBeNull();
    expect(store[PENDING_KEY]).toBeDefined();
  });

  it('ignores a page that is not one of its own links', async () => {
    pending();
    expect(await handleMagicLinkCallback('https://unstream.stream/login?code=the-code')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('isMessageAllowed', () => {
  const ID = 'ext-id';
  const ORIGIN = 'chrome-extension://ext-id/';
  const popup = { id: ID, url: `${ORIGIN}popup/popup.html` };
  const spotify = { id: ID, url: 'https://open.spotify.com/', tab: { id: 1 } };
  const loginPage = { id: ID, url: LINK, tab: { id: 2 } };

  it('lets the popup ask for anything', () => {
    for (const type of ['AUTH_GET_SESSION', 'AUTH_GET_TOKEN', 'AUTH_SIGN_OUT', 'CLEAR_PLAY_COUNTS', 'GET_RESULTS']) {
      expect(isMessageAllowed({ type }, popup, ID, ORIGIN)).toBe(true);
    }
  });

  it('gives a website\'s content script only what a content script needs', () => {
    expect(isMessageAllowed({ type: 'MUSIC_DETECTED' }, spotify, ID, ORIGIN)).toBe(true);
    expect(isMessageAllowed({ type: 'MUSIC_STOPPED' }, spotify, ID, ORIGIN)).toBe(true);
    for (const type of ['AUTH_GET_SESSION', 'AUTH_GET_TOKEN', 'AUTH_SIGN_OUT', 'CLEAR_PLAY_COUNTS', 'DISMISS_RELEASE']) {
      expect(isMessageAllowed({ type }, spotify, ID, ORIGIN)).toBe(false);
    }
  });

  it('takes a sign-in code only from the sign-in page', () => {
    expect(isMessageAllowed({ type: 'AUTH_MAGIC_LINK_CALLBACK' }, loginPage, ID, ORIGIN)).toBe(true);
    expect(isMessageAllowed({ type: 'AUTH_MAGIC_LINK_CALLBACK' }, spotify, ID, ORIGIN)).toBe(false);
    const lookalike = { id: ID, url: 'https://unstream.stream/loginx?code=1', tab: { id: 3 } };
    expect(isMessageAllowed({ type: 'AUTH_MAGIC_LINK_CALLBACK' }, lookalike, ID, ORIGIN)).toBe(false);
  });

  it('refuses another extension outright', () => {
    expect(isMessageAllowed({ type: 'MUSIC_DETECTED' }, { id: 'other', url: 'https://open.spotify.com/' }, ID, ORIGIN)).toBe(false);
    expect(isMessageAllowed({ type: 'AUTH_GET_SESSION' }, { id: 'other', url: 'chrome-extension://other/x.html' }, ID, ORIGIN)).toBe(false);
  });
});
