// The stored Buffer connection, and above all usableAccessToken.
//
// Buffer's access tokens last an hour and its refresh tokens are SINGLE-USE: "Reusing an old
// refresh token revokes all tokens for that grant." So the rules worth locking are that a token is
// never used past its life, that only ONE request ever sends a given refresh token (the refresh
// is claimed in the database first), that everyone else waits for the new one, and that a
// connection is never dropped silently.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { migratedDb, supabaseOver } from './migrated-db';

const from = vi.fn();
const refreshTokens = vi.fn();
const captureMessage = vi.fn();

let databaseConfigured = true;
vi.mock('../db', () => ({ getClient: () => (databaseConfigured ? { from: (...a: unknown[]) => from(...a) } : null) }));

vi.mock('../credential-crypto', () => ({
  isCredentialKeyConfigured: () => true,
  // Reversible stand-ins, so a test can see which token was stored.
  encryptCredential: (plain: string) => `enc(${plain})`,
  decryptCredential: (blob: string) => blob.replace(/^enc\(|\)$/g, ''),
}));

vi.mock('../buffer-oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../buffer-oauth')>()),
  refreshTokens: (...a: unknown[]) => refreshTokens(...a),
}));

vi.mock('../../lib/sentry', () => ({
  Sentry: { captureMessage: (...a: unknown[]) => captureMessage(...a), captureException: vi.fn() },
  withSentry: (h: unknown) => h,
}));

const { BufferNotConnectedError, clearBufferConnection, getBufferConnection, saveBufferConnection, usableAccessToken } = await import('../buffer-db');
const { BufferError } = await import('../buffer-client');

const hour = 3_600_000;

function row(over: Record<string, unknown> = {}) {
  return {
    access_token_encrypted: 'enc(stored-access)',
    refresh_token_encrypted: 'enc(stored-refresh)',
    expires_at: new Date(Date.now() + hour).toISOString(),
    refresh_counter: 3,
    ...over,
  };
}

/** A Supabase query builder stubbed down to the two shapes this module uses. */
function stubSelect(data: unknown) {
  from.mockReturnValue({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }),
  });
}

beforeEach(() => { databaseConfigured = true; from.mockReset(); refreshTokens.mockReset(); captureMessage.mockReset(); });
afterEach(() => { vi.clearAllMocks(); });

describe('getBufferConnection', () => {
  it('decrypts both tokens', async () => {
    stubSelect(row());
    const connection = await getBufferConnection('user-1');
    expect(connection).toMatchObject({
      accessToken: 'stored-access',
      refreshToken: 'stored-refresh',
      refreshCounter: 3,
    });
  });

  it('is null when this user has never connected', async () => {
    stubSelect(null);
    expect(await getBufferConnection('user-1')).toBeNull();
  });

});

describe('clearBufferConnection', () => {
  // Disconnect answers "disconnected" once this returns, so doing nothing has to be an error.
  it('throws rather than skipping the delete when there is no database', async () => {
    databaseConfigured = false;
    await expect(clearBufferConnection('user-1')).rejects.toThrow('Database not configured');
  });
});

describe('saveBufferConnection', () => {
  /** The payload of the one upsert this module makes. */
  let upsertPayload: Record<string, unknown> | undefined;

  function stubUpsert() {
    upsertPayload = undefined;
    from.mockReturnValue({
      upsert: async (payload: Record<string, unknown>) => { upsertPayload = payload; return { error: null }; },
    });
  }

  it('stores the encrypted grant', async () => {
    stubUpsert();
    await saveBufferConnection('user-1', { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + hour), scope: 'basic offline_access' });
    expect(upsertPayload).toMatchObject({
      user_id: 'user-1',
      access_token_encrypted: 'enc(a)',
      refresh_token_encrypted: 'enc(r)',
    });
  });

  // Against the real migrated table: a column named here that a migration has dropped fails every
  // connection, and a stubbed upsert would accept it. The schema checks pin what the upsert leans
  // on rather than assume it: the curator-post columns are gone (migratedDb() applies every
  // migration file it finds, so a chain that skips this one fails here), and user_id is unique —
  // the reconnect replaces the row only because of that key.
  it('connects, and reconnects over an existing row, on the schema the migrations leave', async () => {
    const db = await migratedDb();
    try {
      const { rows: users } = await db.query<{ id: string }>(
        'INSERT INTO auth.users (email) VALUES ($1) RETURNING id', ['artist@example.com']);
      from.mockImplementation(supabaseOver(db).from);
      const grant = (accessToken: string) => ({ accessToken, refreshToken: 'r', expiresAt: new Date(Date.now() + hour), scope: null });
      await saveBufferConnection(users[0].id, grant('first'));
      await saveBufferConnection(users[0].id, grant('second'));
      const { rows } = await db.query('SELECT access_token_encrypted FROM buffer_connections');
      expect(rows).toEqual([{ access_token_encrypted: 'enc(second)' }]);
      const { rows: columns } = await db.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'buffer_connections'`);
      expect(columns.map(c => c.column_name)).not.toContain('organization_id');
      expect(columns.map(c => c.column_name)).not.toContain('selected_channel_ids');
      await expect(db.query(
        'INSERT INTO buffer_connections (user_id, access_token_encrypted, expires_at) VALUES ($1, $2, now())',
        [users[0].id, 'enc(duplicate)'],
      )).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});

describe('usableAccessToken', () => {
  // An in-memory buffer_connections row, with just enough of Supabase's query builder: select by
  // user, conditional update (every .eq() must match), delete. Enough to race two requests.
  let table: Record<string, unknown> | null;
  let blockClaims = false;

  function fakeTable(initial: Record<string, unknown> | null) {
    table = initial;
    from.mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table ? { ...table } : null, error: null }) }) }),
      update: (patch: Record<string, unknown>) => {
        const filters: Record<string, unknown> = {};
        const chain = {
          eq: (column: string, value: unknown) => { filters[column] = value; return chain; },
          select: async () => {
            if (!table) return { data: [], error: null };
            if (blockClaims && 'refresh_counter' in patch) return { data: [], error: null };
            const matches = Object.entries(filters).every(([c, v]) => c === 'user_id' || table![c] === v);
            if (!matches) return { data: [], error: null };
            table = { ...table, ...patch };
            return { data: [table], error: null };
          },
        };
        return chain;
      },
      delete: () => ({ eq: async () => { table = null; return { error: null }; } }),
    }));
  }

  const expired = () => row({ expires_at: new Date(Date.now() - 1).toISOString() });
  const fresh = (access = 'new-access', refresh: string | null = 'new-refresh') =>
    ({ accessToken: access, refreshToken: refresh, expiresAt: new Date(Date.now() + hour) });

  afterEach(() => { blockClaims = false; vi.useRealTimers(); });

  it('uses a stored token that is still good, without calling Buffer', async () => {
    fakeTable(row());
    expect(await usableAccessToken('user-1')).toBe('stored-access');
    expect(refreshTokens).not.toHaveBeenCalled();
  });

  it('refuses when the user has no connection', async () => {
    fakeTable(null);
    await expect(usableAccessToken('user-1')).rejects.toBeInstanceOf(BufferNotConnectedError);
  });

  it('claims the refresh, then stores the replacement before returning it', async () => {
    refreshTokens.mockResolvedValue(fresh());
    fakeTable(expired());

    expect(await usableAccessToken('user-1')).toBe('new-access');
    expect(refreshTokens).toHaveBeenCalledWith('stored-refresh');
    // The replacement refresh token is written back; losing it would cost the connection.
    expect(table).toMatchObject({ refresh_token_encrypted: 'enc(new-refresh)', access_token_encrypted: 'enc(new-access)', refresh_counter: 4 });
  });

  // The skew: a token minutes from expiry is refreshed now rather than lapsing mid-call.
  it('refreshes one that is about to expire', async () => {
    refreshTokens.mockResolvedValue(fresh());
    fakeTable(row({ expires_at: new Date(Date.now() + 10_000).toISOString() }));
    await usableAccessToken('user-1');
    expect(refreshTokens).toHaveBeenCalled();
  });

  // The bug behind "reconnect Buffer after every deploy" (2026-10-29): a page loading its data
  // twice at once sent the same refresh token twice, and Buffer revoked the whole grant.
  it('sends a refresh token to Buffer once, however many requests need a token at the same time', async () => {
    refreshTokens.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(fresh()), 50)));
    fakeTable(expired());

    const tokens = await Promise.all([usableAccessToken('user-1'), usableAccessToken('user-1'), usableAccessToken('user-1')]);

    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(tokens).toEqual(['new-access', 'new-access', 'new-access']);
    expect(table).not.toBeNull();
  });

  // The same bug, one step later (2026-10-30): a request that read the row AFTER the first one's
  // claim saw the counter already moved and the token still stale, won a claim of its own, and
  // sent the old refresh token again. A deploy's slow first request widens that window.
  it('makes a request that arrives during someone else’s refresh wait for it, not refresh again', async () => {
    let finish!: (tokens: ReturnType<typeof fresh>) => void;
    refreshTokens.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    fakeTable(expired());

    const first = usableAccessToken('user-1');
    await vi.waitFor(() => expect(refreshTokens).toHaveBeenCalledTimes(1));
    // The first request has claimed and is waiting on Buffer. The second reads the row only now.
    const second = usableAccessToken('user-1');
    await new Promise(resolve => setTimeout(resolve, 20));
    finish(fresh());

    expect(await Promise.all([first, second])).toEqual(['new-access', 'new-access']);
    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(table).toMatchObject({ refresh_token_encrypted: 'enc(new-refresh)', refresh_claimed_at: null });
  });

  // A request that claimed and then died (a function killed mid-refresh) mustn't block the
  // connection for good: once its claim is old, the next request may claim again.
  it('lets a request claim again once an earlier claim is long past', async () => {
    refreshTokens.mockResolvedValue(fresh());
    fakeTable(row({ expires_at: new Date(Date.now() - 1).toISOString(), refresh_claimed_at: new Date(Date.now() - 5 * 60_000).toISOString() }));
    expect(await usableAccessToken('user-1')).toBe('new-access');
    expect(refreshTokens).toHaveBeenCalledTimes(1);
  });

  it('releases its claim when Buffer couldn’t be reached, so the next request can try', async () => {
    refreshTokens.mockRejectedValue(new BufferError(503, 'Service unavailable'));
    fakeTable(expired());
    await expect(usableAccessToken('user-1')).rejects.toMatchObject({ status: 503 });
    expect(table).toMatchObject({ refresh_claimed_at: null });
  });

  it('gives up waiting for someone else’s refresh without touching the connection', async () => {
    vi.useFakeTimers();
    blockClaims = true;
    fakeTable(expired());

    const attempt = usableAccessToken('user-1');
    const settled = attempt.catch(error => error);
    await vi.advanceTimersByTimeAsync(9_000);

    expect(await settled).toMatchObject({ name: 'BufferError', status: 503 });
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(table).not.toBeNull();
  });

  it('clears the connection, says why in Sentry, and asks for a reconnect when Buffer rejects the grant', async () => {
    refreshTokens.mockRejectedValue(new BufferError(400, 'invalid_grant'));
    fakeTable(expired());

    await expect(usableAccessToken('user-1')).rejects.toMatchObject({
      name: 'BufferNotConnectedError',
      message: expect.stringContaining('Reconnect'),
    });
    expect(table).toBeNull();
    expect(captureMessage).toHaveBeenCalledWith(expect.stringContaining('connection dropped'), expect.objectContaining({
      extra: expect.objectContaining({ reason: 'refresh refused (HTTP 400): invalid_grant' }),
    }));
  });

  // Without offline_access there is no refresh token, so nothing can revive this connection.
  it('clears a connection that has no refresh token to use, and says so', async () => {
    fakeTable(row({ expires_at: new Date(Date.now() - 1).toISOString(), refresh_token_encrypted: null }));
    await expect(usableAccessToken('user-1')).rejects.toMatchObject({ name: 'BufferNotConnectedError' });
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(captureMessage).toHaveBeenCalledWith(expect.stringContaining('connection dropped'), expect.anything());
  });

  // A network blip is not a dead grant; clearing the connection would sign the user out for it.
  it('lets a transport failure through rather than disconnecting the user', async () => {
    refreshTokens.mockRejectedValue(new BufferError(503, 'Service unavailable'));
    fakeTable(expired());
    await expect(usableAccessToken('user-1')).rejects.toMatchObject({ name: 'BufferError', status: 503 });
    expect(table).not.toBeNull();
  });

  // Overwriting the stored refresh token with nothing would end the connection at the next expiry,
  // an hour later, for certain. Keeping the one sent at least gives it a chance.
  it('keeps the refresh token it sent when Buffer returns no new one, and reports it', async () => {
    refreshTokens.mockResolvedValue(fresh('new-access', null));
    fakeTable(expired());
    expect(await usableAccessToken('user-1')).toBe('new-access');
    expect(table).toMatchObject({ access_token_encrypted: 'enc(new-access)', refresh_token_encrypted: 'enc(stored-refresh)' });
    expect(captureMessage).toHaveBeenCalledWith(expect.stringContaining('no new refresh token'), expect.anything());
  });
});
