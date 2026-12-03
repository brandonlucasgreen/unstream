// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Sign-in links moved to PKCE on 2026-12-03. A link used to carry the session's tokens in the
// address, and the app signed in with whatever tokens it was handed, so a link carrying a
// stranger's tokens signed a visitor into the stranger's account. Now a link carries a one-time
// code, exchanged only with the secret the requesting browser stored. These pin how the app
// treats what a link leaves in the address.

const exchangeCodeForSession = vi.fn();
const captureMessage = vi.fn();
const createClient = vi.fn<(url: string, key: string, options: unknown) => unknown>(() => ({ auth: { exchangeCodeForSession } }));

vi.mock('@sentry/react', () => ({ captureMessage: (...args: unknown[]) => captureMessage(...args) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (url: string, key: string, options: unknown) => createClient(url, key, options),
}));

vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');

const SESSION = { access_token: 'a', refresh_token: 'r', user: { id: 'u1' } };

async function load() {
  return import('../../src/services/auth');
}

function visit(path: string) {
  window.history.replaceState(null, '', path);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  exchangeCodeForSession.mockResolvedValue({ data: { session: SESSION }, error: null });
});

describe('the Supabase client', () => {
  it('uses PKCE and never reads a session out of the address itself', async () => {
    const { getSupabaseClient } = await load();
    getSupabaseClient();
    expect(createClient).toHaveBeenCalledWith('https://example.supabase.co', 'anon-key', {
      auth: { flowType: 'pkce', detectSessionInUrl: false },
    });
  });
});

describe('handleSignInLink', () => {
  it('exchanges a link\'s code and takes it out of the address, keeping the rest', async () => {
    visit('/login?next=%2Ftip%2Fthanks&code=abc123#top');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('signed-in');
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc123');
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/login?next=%2Ftip%2Fthanks#top');
  });

  it('never signs in with tokens handed over in the address', async () => {
    // The attack: a link carrying someone else's session.
    visit('/login#access_token=theirs&refresh_token=theirs&expires_in=3600&token_type=bearer');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('failed');
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('reports a link opened in another browser as failed, quietly', async () => {
    exchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: { name: 'AuthPKCECodeVerifierMissingError', message: 'verifier missing' },
    });
    visit('/claim/kid-lightbulbs?code=abc123');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('failed');
    expect(window.location.search).toBe('');
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('reports any other failed exchange to Sentry', async () => {
    exchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: { name: 'AuthApiError', message: 'invalid flow state', status: 404 },
    });
    visit('/login?code=abc123');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('failed');
    expect(captureMessage).toHaveBeenCalledWith('Auth failed: linkExchange', expect.anything());
  });

  it('treats an expired link the auth server sent back as failed', async () => {
    visit('/login?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('failed');
    expect(window.location.search).toBe('');
  });

  it('leaves a code the extension asked for alone: trying it here would spend it', async () => {
    visit('/login?extension_sign_in=1&code=extcode');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('extension');
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  it('does nothing on an ordinary page', async () => {
    visit('/settings#two-step');
    const { handleSignInLink } = await load();

    expect(await handleSignInLink()).toBe('none');
    expect(window.location.hash).toBe('#two-step');
  });
});
