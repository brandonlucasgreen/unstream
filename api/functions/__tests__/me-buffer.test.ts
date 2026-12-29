// Connecting and disconnecting a Buffer account: /start, the OAuth callback and DELETE. The callback carries no user to
// check, and relies on only ever redeeming a state that the signed-in /start minted.

import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const resolveAccountRequest = vi.fn();
const sessionMissingSecondFactor = vi.fn();
const saveBufferConnection = vi.fn();
const clearBufferConnection = vi.fn();
const pauseAfterDisconnect = vi.fn();
const exchangeCode = vi.fn();
const listOrganizations = vi.fn();
const resumeAfterReconnect = vi.fn();
const redisGet = vi.fn();
const redisSet = vi.fn();
const redisDel = vi.fn();


vi.mock('../ratelimit', () => ({
  resolveAccountRequest: (...a: unknown[]) => resolveAccountRequest(...a),
  checkRateLimit: async () => ({ limited: false }),
  getClientIp: () => '127.0.0.1',
}));

vi.mock('../middleware', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../middleware')>()),
  sessionMissingSecondFactor: (...a: unknown[]) => sessionMissingSecondFactor(...a),
}));

vi.mock('../redis', () => ({
  getRedis: () => ({
    get: (...a: unknown[]) => redisGet(...a),
    set: (...a: unknown[]) => redisSet(...a),
    del: (...a: unknown[]) => redisDel(...a),
    // The callback reads and deletes in one command; the tests answer it through redisGet.
    getdel: (...a: unknown[]) => redisGet(...a),
  }),
}));

vi.mock('../buffer-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../buffer-db')>()),
  saveBufferConnection: (...a: unknown[]) => saveBufferConnection(...a),
  clearBufferConnection: (...a: unknown[]) => clearBufferConnection(...a),
}));

vi.mock('../release-autopost-db', () => ({
  resumeAfterReconnect: (...a: unknown[]) => resumeAfterReconnect(...a),
  pauseAfterDisconnect: (...a: unknown[]) => pauseAfterDisconnect(...a),
}));

vi.mock('../buffer-oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../buffer-oauth')>()),
  exchangeCode: (...a: unknown[]) => exchangeCode(...a),
}));

vi.mock('../buffer-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../buffer-client')>()),
  listOrganizations: (...a: unknown[]) => listOrganizations(...a),
}));

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: vi.fn(), captureMessage: vi.fn() },
  withSentry: (h: unknown) => h,
}));

const { handler: accountHandler } = await import('../me-buffer');
const { handler: callbackHandler } = await import('../me-buffer-callback');
const { Sentry } = await import('../../lib/sentry');

type Res = { statusCode: number; headers: Record<string, string>; body: string };

// Routed as netlify.toml does: the callback is a function of its own, everything else is me-buffer.
// A state shaped like the ones /start mints, the value /start left in the browser's cookie, and
// the flow Redis holds for them.
const STATE = 's'.repeat(43);
const BROWSER_KEY = 'b'.repeat(43);
const FLOW_COOKIE_HEADER = `other=1; unstream_buffer_flow=${BROWSER_KEY}`;
const pendingFlow = (extra: Record<string, unknown> = {}) => ({
  userId: 'u1',
  verifier: 'v',
  browser: createHash('sha256').update(BROWSER_KEY).digest('hex'),
  ...extra,
});

const call = (method: string, path: string, query = '', body?: unknown, cookie: string | null = FLOW_COOKIE_HEADER) =>
  (path === '/callback' ? callbackHandler : accountHandler)({
    httpMethod: method,
    headers: { authorization: 'Bearer t', ...(cookie ? { cookie } : {}) },
    rawUrl: `https://unstream.stream/api/me/buffer${path}${query}`,
    body: body === undefined ? null : JSON.stringify(body),
  } as never) as Promise<Res>;

const asUser = (email: string) =>
  resolveAccountRequest.mockResolvedValue({ key: 'user:u1', user: { userId: 'u1', email } });

beforeEach(() => {
  vi.stubEnv('ADMIN_EMAIL', 'admin@example.com');
  vi.stubEnv('BUFFER_CLIENT_ID', 'client');
  vi.stubEnv('BUFFER_CLIENT_SECRET', 'secret');
  sessionMissingSecondFactor.mockResolvedValue(false);
  listOrganizations.mockResolvedValue([{ id: 'org_mine', name: 'Cult of Lightbulbs' }, { id: 'org_work', name: 'Buffer' }]);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('the gate', () => {
  it('refuses a session that has not completed the account’s second factor', async () => {
    sessionMissingSecondFactor.mockResolvedValue(true);
    asUser('Admin@Example.com');
    expect((await call('POST', '/start')).statusCode).toBe(403);
    expect(redisSet).not.toHaveBeenCalled();
  });

  it('lets any signed-in account connect', async () => {
    asUser('artist@example.com');
    const start = JSON.parse((await call('POST', '/start')).body);
    expect(start.authorizeUrl).toMatch(/^https:\/\/auth\.buffer\.com\//);
    expect(redisSet).toHaveBeenCalledOnce();
  });

  // The round trip through Buffer has to land, or connecting could never be tested.
  it('redeems a state /start minted', async () => {
    redisGet.mockResolvedValue(pendingFlow());
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    listOrganizations.mockResolvedValue([{ id: 'org_1', name: 'Mine' }]);

    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.statusCode).toBe(302);
    expect(res.headers.Location).toMatch(/\/my-artists\?buffer=connected$/);
    expect(saveBufferConnection).toHaveBeenCalledWith('u1', expect.objectContaining({ accessToken: 'a' }));
  });

  // A connection without a refresh token ends when its first access token does, an hour later.
  it('connects, but reports at once when Buffer granted no refresh token, with the scopes it did grant', async () => {
    redisGet.mockResolvedValue(pendingFlow());
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: null, expiresAt: new Date(), scope: 'posts:write account:read' });
    listOrganizations.mockResolvedValue([{ id: 'org_1', name: 'Mine' }]);

    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toMatch(/buffer=connected$/);
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      expect.stringContaining('without a refresh token'),
      expect.objectContaining({ extra: { userId: 'u1', scope: 'posts:write account:read' } }),
    );
  });

  // Release autopost pauses when the connection is lost; reconnecting is all it should take.
  it('starts paused release autopost again on reconnect, and still connects if that fails', async () => {
    redisGet.mockResolvedValue(pendingFlow());
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    listOrganizations.mockResolvedValue([{ id: 'org_1', name: 'Mine' }]);

    await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(resumeAfterReconnect).toHaveBeenCalledWith('u1', ['org_1']);

    resumeAfterReconnect.mockRejectedValueOnce(new Error('database down'));
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toMatch(/buffer=connected$/);
  });

  it('returns to the Promote page that started the flow', async () => {
    asUser('admin@example.com');
    await call('POST', '/start', '', { returnTo: '/promote/kid-lightbulbs' });
    expect(redisSet.mock.calls[0][1]).toMatchObject({ returnTo: '/promote/kid-lightbulbs' });

    redisGet.mockResolvedValue(pendingFlow({ returnTo: '/promote/kid-lightbulbs' }));
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toBe('https://unstream.stream/promote/kid-lightbulbs?buffer=connected');
  });

  it('treats an explicit default return path the same as none', async () => {
    asUser('admin@example.com');
    const start = await call('POST', '/start', '', { returnTo: '/my-artists' });
    expect(start.statusCode).toBe(200);
    expect(redisSet.mock.calls[0][1]).toMatchObject({ returnTo: '/my-artists' });

    redisGet.mockResolvedValue(pendingFlow({ returnTo: '/my-artists' }));
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toBe('https://unstream.stream/my-artists?buffer=connected');
  });

  it('sends a declined connection back to the page that started it too', async () => {
    redisGet.mockResolvedValue(pendingFlow({ returnTo: '/promote/kid-lightbulbs' }));
    const res = await call('GET', '/callback', `?state=${STATE}&error=access_denied`);
    expect(res.headers.Location).toBe('https://unstream.stream/promote/kid-lightbulbs?buffer=cancelled');
  });

  it('returns to the Campaigns tab when that is where the artist connected', async () => {
    asUser('admin@example.com');
    await call('POST', '/start', '', { returnTo: '/promote/kid-lightbulbs/campaigns' });
    expect(redisSet.mock.calls[0][1]).toMatchObject({ returnTo: '/promote/kid-lightbulbs/campaigns' });

    redisGet.mockResolvedValue(pendingFlow({ returnTo: '/promote/kid-lightbulbs/campaigns' }));
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toBe('https://unstream.stream/promote/kid-lightbulbs/campaigns?buffer=connected');
  });

  it('refuses to return anywhere but the pages that connect Buffer', async () => {
    asUser('admin@example.com');
    for (const returnTo of ['https://evil.example', '//evil.example', '/settings', '/promote/x/../../admin', '/artist-edit/x/promote', '/promote/x/assets', '/promote/x/campaigns/edit']) {
      expect((await call('POST', '/start', '', { returnTo })).statusCode).toBe(400);
    }
    expect(redisSet).not.toHaveBeenCalled();
  });

  // The callback carries no sign-in, so the cookie /start set is all that says the person who
  // approved at Buffer is the person who pressed Connect. Without it, a signed-in attacker could
  // send their own flow's Buffer address to someone else and receive that person's Buffer account.
  it('hands the starting browser a cookie, and keeps only its hash with the flow', async () => {
    asUser('admin@example.com');
    const res = await call('POST', '/start', '', {});
    const cookie = res.headers['Set-Cookie'];
    expect(cookie).toMatch(/^unstream_buffer_flow=[A-Za-z0-9_-]{43}; Path=\/api\/me\/buffer\/callback; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    const value = cookie.split(';')[0].split('=')[1];
    const stored = redisSet.mock.calls[0][1] as { browser: string };
    expect(stored.browser).toBe(createHash('sha256').update(value).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(value);
  });

  it('refuses a callback from a browser that did not start the flow, before redeeming the code', async () => {
    for (const cookie of [null, 'unstream_buffer_flow=someone-elses-value', 'unrelated=1']) {
      redisGet.mockResolvedValue(pendingFlow({ returnTo: '/promote/kid-lightbulbs' }));
      const res = await call('GET', '/callback', `?state=${STATE}&code=c`, undefined, cookie);
      expect(res.headers.Location).toMatch(/\/promote\/kid-lightbulbs\?buffer=failed$/);
    }
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(saveBufferConnection).not.toHaveBeenCalled();
  });

  it('refuses a flow started before the cookie existed (no browser recorded)', async () => {
    redisGet.mockResolvedValue({ userId: 'u1', verifier: 'v' });
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers.Location).toMatch(/buffer=failed$/);
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('never asks Redis about a state that is not shaped like one of ours', async () => {
    const res = await call('GET', '/callback', '?state=anything&code=c');
    expect(res.headers.Location).toMatch(/buffer=failed$/);
    expect(redisGet).not.toHaveBeenCalled();
  });

  it('clears the cookie once the flow is over', async () => {
    redisGet.mockResolvedValue(pendingFlow());
    exchangeCode.mockResolvedValue({ accessToken: 'a', refreshToken: 'r', expiresAt: new Date() });
    const res = await call('GET', '/callback', `?state=${STATE}&code=c`);
    expect(res.headers['Set-Cookie']).toMatch(/^unstream_buffer_flow=; .*Max-Age=0/);
  });

  it('turns away a callback whose state nobody minted', async () => {
    redisGet.mockResolvedValue(null);
    const res = await call('GET', '/callback', `?state=${'f'.repeat(43)}&code=c`);
    expect(res.headers.Location).toMatch(/buffer=expired$/);
    expect(exchangeCode).not.toHaveBeenCalled();
  });
});

describe('disconnecting', () => {
  it('forgets the connection and pauses that user’s autopost', async () => {
    asUser('artist@example.com');
    const res = await call('DELETE', '');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ connected: false });
    expect(clearBufferConnection).toHaveBeenCalledWith('u1');
    expect(pauseAfterDisconnect).toHaveBeenCalledWith('u1');
  });

  it('refuses a session that has not completed the account’s second factor', async () => {
    sessionMissingSecondFactor.mockResolvedValue(true);
    asUser('artist@example.com');
    expect((await call('DELETE', '')).statusCode).toBe(403);
    expect(clearBufferConnection).not.toHaveBeenCalled();
  });

  it('never says it disconnected when the connection could not be removed', async () => {
    asUser('artist@example.com');
    clearBufferConnection.mockRejectedValueOnce(new Error('database down'));
    const outcome = await call('DELETE', '').then(r => r.statusCode, () => 'threw');
    expect(outcome).not.toBe(200);
    expect(pauseAfterDisconnect).not.toHaveBeenCalled();
  });

  // The sweep pauses anyone without a connection, so the disconnect stands on its own.
  it('stays disconnected, and reports it, when only the pause fails', async () => {
    asUser('artist@example.com');
    pauseAfterDisconnect.mockRejectedValueOnce(new Error('database down'));
    expect((await call('DELETE', '')).statusCode).toBe(200);
    expect(Sentry.captureException).toHaveBeenCalledOnce();
  });
});
