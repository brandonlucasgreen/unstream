// Deleting an account, end to end, against the real schema (migrated-db.ts) with Stripe, Cloudflare,
// the media bucket and email faked. What matters here is what is left in the database and what was
// asked of the outside services, so both are read back rather than asserting on calls to our own code.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { migratedDb, supabaseOver } from './migrated-db';

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  user: { userId: '', email: '' } as { userId: string; email: string } | null,
  purged: [] as string[],
  deletedFiles: [] as string[],
  buckets: vi.fn(),
  sendEmail: vi.fn(),
  captureException: vi.fn(),
  incr: vi.fn(),
  expire: vi.fn(),
  decr: vi.fn(),
  /** The list of deleted accounts, as Redis holds it: key -> seconds to keep it. */
  kept: new Map<string, number>(),
}));

vi.mock('../db', async importOriginal => ({ ...(await importOriginal<typeof import('../db')>()), getClient: () => mocks.client }));
vi.mock('../middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('../middleware')>()),
  authenticateBearer: async () => mocks.user,
}));
vi.mock('../ratelimit', () => ({ checkRateLimit: async () => ({ limited: false }), getClientIp: () => '127.0.0.1' }));
vi.mock('../redis', () => ({
  getRedis: () => ({
    incr: mocks.incr,
    expire: mocks.expire,
    decr: mocks.decr,
    set: async (key: string, _value: string, { ex }: { ex: number }) => { mocks.kept.set(key, ex); },
    // Two pages, as a scan of a busy database comes back.
    scan: async (cursor: string) => (cursor === '0' ? ['7', []] : ['0', [...mocks.kept.keys()]]),
  }),
  reportRedisFailure: vi.fn(),
}));
vi.mock('../cache', () => ({ cacheDeleteByArtist: vi.fn(async () => {}), cacheDelete: vi.fn(async () => true) }));
vi.mock('../purge-cache', () => ({
  purgeCacheTags: vi.fn(async (tags: string[]) => { mocks.purged.push(...tags); }),
  invalidateArtistDirectory: vi.fn(async () => {}),
}));
vi.mock('../autopost-media', () => ({
  promoteBucketsFromEnv: mocks.buckets,
  deleteUpload: vi.fn(async (_buckets: unknown, key: string) => { mocks.deletedFiles.push(key); }),
}));
vi.mock('../../lib/resend', () => ({ sendTransactionalEmail: mocks.sendEmail }));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureException: mocks.captureException, captureMessage: vi.fn() },
}));

import { handler as accountHandler } from '../me-account';
import { handler as confirmHandler } from '../me-account-confirm';
import { redeleteRestoredAccounts } from '../account-deletion';
import { handleEvent } from '../artist-plan-webhook';
import { purgeRemovedAssets } from '../promote-assets-db';
import { answered } from './answered';

const FAN = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const EMAIL = 'fan@example.com';

let db: PGlite;
let ids = 0;
const uuid = () => `10000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

// --- Outside services, as fetch sees them -----------------------------------------------------

const outside = {
  /** subscription id -> its status, per customer. */
  subscriptions: {} as Record<string, Record<string, string>>,
  openCheckouts: {} as Record<string, string[]>,
  hostnames: new Set<string>(),
  calls: [] as string[],
  failOn: null as RegExp | null,
};

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const call = `${init?.method ?? 'GET'} ${url.hostname}${url.pathname}`;
  outside.calls.push(call);
  if (outside.failOn?.test(call)) return reply(503, { error: { message: 'down' }, success: false });
  const id = url.pathname.split('/').at(-1)!;

  if (url.hostname === 'api.cloudflare.com') {
    return outside.hostnames.delete(id) ? reply(200, { success: true, result: { id } }) : reply(404, { success: false });
  }
  const customer = url.searchParams.get('customer') ?? '';
  if (url.pathname === '/v1/checkout/sessions') return reply(200, { data: (outside.openCheckouts[customer] ?? []).map(s => ({ id: s })) });
  if (url.pathname.endsWith('/expire')) {
    for (const list of Object.values(outside.openCheckouts)) list.splice(0, list.length, ...list.filter(s => !url.pathname.includes(s)));
    return reply(200, {});
  }
  if (url.pathname === '/v1/subscriptions') {
    return reply(200, { data: Object.entries(outside.subscriptions[customer] ?? {}).map(([sub, status]) => ({ id: sub, status })) });
  }
  if (url.pathname.startsWith('/v1/subscriptions/')) {
    const owner = Object.entries(outside.subscriptions).find(([, subs]) => id in subs);
    if (!owner || (init?.method === 'DELETE' && owner[1][id] === 'canceled')) {
      return reply(404, { error: { message: 'No such subscription', code: 'resource_missing' } });
    }
    if (init?.method === 'DELETE') owner[1][id] = 'canceled';
    return reply(200, {
      id, customer: owner[0], status: owner[1][id], livemode: false,
      metadata: { unstream_kind: 'artist_plan', unstream_artist_id: planArtist },
      items: { data: [{ price: { id: 'price_month', recurring: { interval: 'month' } } }] },
    });
  }
  throw new Error(`unexpected request: ${call}`);
}

let planArtist = '';

// --- Rows ---------------------------------------------------------------------------------------

const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const count = async (table: string, where = 'true', params: unknown[] = []) =>
  (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params))[0].n;

async function insert(table: string, row: Record<string, unknown>) {
  const { error } = await supabaseOver(db).from(table).insert(row);
  if (error) throw new Error(`${table}: ${error.message}`);
}

async function claimArtist(name: string, { userId = FAN, verified = true } = {}) {
  const id = uuid();
  const slug = name.toLowerCase().replace(/ /g, '-');
  await insert('artists', { id, name, slug, match_confidence: verified ? 'claimed' : 'verified', source: verified ? 'claimed' : 'search' });
  await insert('artist_profiles', { artist_id: id, user_id: userId, email: EMAIL, verified_at: verified ? new Date() : null });
  await insert('artist_links', { artist_id: id, platform: 'bandcamp', url: `https://${slug}.bandcamp.com` });
  return id;
}

async function givePlan(artistId: string, { userId = FAN, livemode = false, status = 'active', customer = `cus_${artistId}` } = {}) {
  await insert('artist_plan_subscriptions', {
    artist_id: artistId, livemode, user_id: userId, stripe_customer_id: customer,
    stripe_subscription_id: status === 'none' ? null : `sub_${artistId}`, status,
  });
  if (status !== 'none') outside.subscriptions[customer] = { [`sub_${artistId}`]: status };
  return customer;
}

// --- The two requests ---------------------------------------------------------------------------

const event = (httpMethod: string, body?: unknown) =>
  ({ httpMethod, headers: { authorization: 'Bearer t' }, body: body === undefined ? null : JSON.stringify(body) });
const call = async (method: 'GET' | 'POST' | 'DELETE', body?: unknown) => {
  const res = await answered(accountHandler(event(method, body)));
  return { status: res.statusCode, body: JSON.parse(res.body) };
};
const confirm = async (token: string, word: unknown = 'delete') => {
  const res = await answered(confirmHandler(event('POST', { token, confirm: word })));
  return { status: res.statusCode, body: JSON.parse(res.body) };
};
/** Ask for the link and read the token out of the email, as the person does. */
async function requestToken(): Promise<string> {
  mocks.sendEmail.mockClear();
  const asked = await call('POST', { email: mocks.user!.email });
  expect(asked.status).toBe(202);
  return /delete_account=([0-9a-f]{64})/.exec(mocks.sendEmail.mock.calls[0][0].text)![1];
}

beforeAll(async () => {
  db = await migratedDb();
  mocks.client = supabaseOver(db) as unknown as SupabaseClient;
}, 60_000);
afterAll(() => db.close());

beforeEach(async () => {
  await db.exec('TRUNCATE auth.users, public.artists, public.api_keys, public.email_log CASCADE');
  await insertUser(FAN, EMAIL);
  await insertUser(OTHER, 'other@example.com');
  mocks.user = { userId: FAN, email: EMAIL };
  mocks.purged.length = 0;
  mocks.deletedFiles.length = 0;
  mocks.kept.clear();
  mocks.buckets.mockReset().mockReturnValue({ current: {}, legacy: null });
  mocks.sendEmail.mockReset().mockResolvedValue({ ok: true });
  mocks.captureException.mockReset();
  mocks.incr.mockReset().mockResolvedValue(1);
  mocks.decr.mockReset().mockResolvedValue(0);
  mocks.expire.mockReset().mockResolvedValue(1);
  Object.assign(outside, { subscriptions: {}, openCheckouts: {}, hostnames: new Set(), calls: [], failOn: null });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_x');
  vi.stubEnv('STRIPE_ARTIST_PLAN_BASIC_PRICE_MONTHLY', 'price_month');
  vi.stubEnv('STRIPE_ARTIST_PLAN_BASIC_PRICE_YEARLY', 'price_year');
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'cf');
  vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone');
  vi.stubEnv('ADMIN_EMAIL', 'admin@example.com');
});

const insertUser = (id: string, email: string) => db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, email]);
const userExists = async (id = FAN) => (await count('auth.users', 'id = $1', [id])) === 1;

describe('asking for a deletion', () => {
  it('emails a link to the current address and deletes nothing', async () => {
    const token = await requestToken();
    const email = mocks.sendEmail.mock.calls[0][0];
    expect(email.to).toBe(EMAIL);
    expect(await userExists()).toBe(true);
    const [row] = await rows<{ token_hash: string; expires_at: Date }>('SELECT * FROM account_deletion_requests');
    expect(row.token_hash).not.toContain(token);
    const minutes = (row.expires_at.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(58);
    expect(minutes).toBeLessThanOrEqual(60);
    expect((await call('GET')).body.pending).toBe(true);
  });

  it('refuses the wrong address, and any address when it is another account\'s', async () => {
    expect((await call('POST', { email: 'other@example.com' })).status).toBe(400);
    expect((await call('POST', {})).status).toBe(400);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect((await call('POST', { email: '  FAN@example.com ' })).status).toBe(202);
  });

  it('refuses the admin account, at both ends', async () => {
    mocks.user = { userId: FAN, email: 'Admin@example.com' };
    expect((await call('POST', { email: 'admin@example.com' })).status).toBe(403);
    expect((await confirm('a'.repeat(64))).status).toBe(403);
  });

  it('stops after five a day', async () => {
    mocks.incr.mockResolvedValue(6);
    expect((await call('POST', { email: EMAIL })).status).toBe(429);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  // Set only on the first request, a failure there would leave a count that never runs out.
  it('gives the count an end on every request, without pushing it back', async () => {
    mocks.incr.mockResolvedValue(6);
    await call('POST', { email: EMAIL });
    expect(mocks.expire).toHaveBeenCalledWith(`account-deletion:${FAN}`, 86_400, 'NX');
  });

  it('leaves nothing waiting when the email could not be sent', async () => {
    mocks.sendEmail.mockResolvedValue({ ok: false });
    expect((await call('POST', { email: EMAIL })).status).toBe(502);
    expect(await count('account_deletion_requests')).toBe(0);
    // Nor does it use up one of the day's requests.
    expect(mocks.decr).toHaveBeenCalledWith(`account-deletion:${FAN}`);
  });

  it('does not count a request the database refused', async () => {
    await db.exec('ALTER TABLE account_deletion_requests RENAME TO unwritable');
    try {
      expect((await call('POST', { email: EMAIL })).status).toBe(500);
    } finally {
      await db.exec('ALTER TABLE unwritable RENAME TO account_deletion_requests');
    }
    expect(mocks.decr).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('names the artists and the paid plans it would take', async () => {
    const paid = await claimArtist('Paid Band');
    await claimArtist('Free Band', { verified: false });
    await givePlan(paid);
    expect((await call('GET')).body).toEqual({
      artists: [{ name: 'Free Band', slug: 'free-band' }, { name: 'Paid Band', slug: 'paid-band' }],
      plans: ['Paid Band'],
      pending: false,
      heldUntil: null,
    });
  });
});

describe('the link', () => {
  it('stops working once cancelled', async () => {
    const token = await requestToken();
    expect((await call('DELETE')).body).toEqual({ cancelled: true });
    expect((await confirm(token)).status).toBe(404);
    expect(await userExists()).toBe(true);
  });

  it('expires', async () => {
    const token = await requestToken();
    await db.exec("UPDATE account_deletion_requests SET expires_at = now() - interval '1 second'");
    expect((await confirm(token)).status).toBe(410);
    expect((await call('GET')).body.pending).toBe(false);
    expect(await userExists()).toBe(true);
  });

  it('is replaced by a newer one', async () => {
    const first = await requestToken();
    const second = await requestToken();
    expect((await confirm(first)).status).toBe(403);
    expect((await confirm(second)).status).toBe(200);
  });

  it("does nothing for someone else's account, whether or not they have a request of their own", async () => {
    const token = await requestToken();
    mocks.user = { userId: OTHER, email: 'other@example.com' };
    expect((await confirm(token)).status).toBe(404);
    await requestToken();
    expect((await confirm(token)).status).toBe(403);
    expect(await userExists(OTHER)).toBe(true);
    expect(await userExists()).toBe(true);
  });

  it('is refused once the account has moved to another address', async () => {
    const token = await requestToken();
    mocks.user = { userId: FAN, email: 'new@example.com' };
    expect((await confirm(token)).status).toBe(403);
  });

  it('is refused when malformed', async () => {
    expect((await confirm('nope')).status).toBe(400);
  });
});

// Someone with a stolen session could move the account to their own mailbox, then confirm from it.
describe('after the email address changes', () => {
  // As the auth server does it, whoever asked: our endpoint, or a session talking to Supabase.
  const changeEmail = (email: string) => db.query('UPDATE auth.users SET email = $1 WHERE id = $2', [email, FAN]);

  it('no link is sent for a week, and Settings says until when', async () => {
    await changeEmail('thief@example.com');
    mocks.user = { userId: FAN, email: 'thief@example.com' };
    const asked = await call('POST', { email: 'thief@example.com' });
    expect(asked.status).toBe(403);
    expect(asked.body.error).toContain('support@unstream.stream');
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    const days = (new Date((await call('GET')).body.heldUntil).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);

    await db.exec("UPDATE account_email_changes SET changed_at = now() - interval '8 days'");
    expect((await call('GET')).body.heldUntil).toBeNull();
    expect((await confirm(await requestToken())).status).toBe(200);
  });

  it('a link already sent stops working, even if the address is changed back', async () => {
    const token = await requestToken();
    await changeEmail('thief@example.com');
    await changeEmail(EMAIL);
    expect((await confirm(token)).status).toBe(403);
    expect(await userExists()).toBe(true);
  });

  it('nothing is deleted when the last change could not be read', async () => {
    const token = await requestToken();
    await db.exec('ALTER TABLE account_email_changes RENAME TO unreadable');
    try {
      expect((await confirm(token)).status).toBe(500);
    } finally {
      await db.exec('ALTER TABLE unreadable RENAME TO account_email_changes');
    }
    expect(await userExists()).toBe(true);
  });

  it('the API keys and email records follow the account, so deleting it takes them too', async () => {
    await db.query("INSERT INTO api_keys (key_hash, key_prefix, owner_email) VALUES ('h', 'p', $1)", [EMAIL]);
    // The new address already has one of the two, and only one row is allowed for each.
    await db.query(
      `INSERT INTO email_log (notification_type, reference_id, recipient_email)
       VALUES ('welcome', 'a', $1), ('alert', 'b', $1), ('welcome', 'a', 'new@example.com'), ('welcome', 'z', 'other@example.com')`,
      [EMAIL],
    );
    await changeEmail('new@example.com');
    mocks.user = { userId: FAN, email: 'new@example.com' };
    await db.exec("UPDATE account_email_changes SET changed_at = now() - interval '8 days'");
    await call('POST', { email: 'new@example.com' });
    const token = /delete_account=([0-9a-f]{64})/.exec(mocks.sendEmail.mock.calls.at(-1)![0].text)![1];
    expect((await confirm(token)).status).toBe(200);
    expect(await count('api_keys')).toBe(0);
    expect((await db.query('SELECT recipient_email FROM email_log')).rows).toEqual([{ recipient_email: 'other@example.com' }]);
  });

  it('other changes to the user start no wait', async () => {
    await db.query('UPDATE auth.users SET last_sign_in_at = now(), email = email WHERE id = $1', [FAN]);
    expect(await count('account_email_changes')).toBe(0);
  });
});

// A backup made before the deletion still holds the account.
describe('after a backup is restored', () => {
  const client = () => mocks.client as SupabaseClient;

  it('a deleted account that came back is deleted again, with its claims, and nobody is emailed', async () => {
    const artist = await claimArtist('Night Bus');
    expect((await confirm(await requestToken())).status).toBe(200);
    expect([...mocks.kept]).toEqual([[`deleted-account:${FAN}`, 35 * 24 * 60 * 60]]);
    mocks.sendEmail.mockClear();

    await insertUser(FAN, EMAIL);
    await insert('artist_profiles', { artist_id: artist, user_id: FAN, email: EMAIL, verified_at: new Date() });
    await db.query("INSERT INTO api_keys (key_hash, key_prefix, owner_email) VALUES ('h', 'p', $1)", [EMAIL]);

    expect(await redeleteRestoredAccounts(client(), { apply: false })).toEqual([{ userId: FAN }]);
    expect(await userExists()).toBe(true);

    expect(await redeleteRestoredAccounts(client(), { apply: true })).toEqual([{ userId: FAN }]);
    expect(await userExists()).toBe(false);
    expect(await count('artist_profiles')).toBe(0);
    expect(await count('api_keys')).toBe(0);
    expect(await count('auth.users', 'id = $1', [OTHER])).toBe(1);
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    expect(await redeleteRestoredAccounts(client(), { apply: true })).toEqual([]);
  });

  it('one that fails is reported, and the rest are still deleted', async () => {
    await givePlan(await claimArtist('Night Bus'));
    mocks.kept.set(`deleted-account:${FAN}`, 1).set(`deleted-account:${OTHER}`, 1);
    outside.failOn = /stripe/;
    const [fan, other] = await redeleteRestoredAccounts(client(), { apply: true });
    expect(fan).toEqual({ userId: FAN, failure: expect.any(String) });
    expect(other).toEqual({ userId: OTHER });
    expect(await userExists()).toBe(true);
    expect(await count('auth.users', 'id = $1', [OTHER])).toBe(0);
  });

  it('one that cannot be looked up is reported, and the rest are still deleted', async () => {
    mocks.kept.set(`deleted-account:${FAN}`, 1).set(`deleted-account:${OTHER}`, 1);
    const admin = client().auth.admin;
    const lookUp = vi.spyOn(admin, 'getUserById')
      .mockResolvedValueOnce({ data: { user: null }, error: { status: 429, message: 'slow down' } } as never);
    try {
      expect(await redeleteRestoredAccounts(client(), { apply: true }))
        .toEqual([{ userId: FAN, failure: 'lookup failed: slow down' }, { userId: OTHER }]);
    } finally {
      lookUp.mockRestore();
    }
    expect(await userExists()).toBe(true);
  });

  it('an account whose deletion stopped is not on the list', async () => {
    await claimArtist('Night Bus').then(id => givePlan(id));
    const token = await requestToken();
    outside.failOn = /stripe/;
    expect((await confirm(token)).status).toBe(500);
    expect(mocks.kept.size).toBe(0);
  });
});

describe('deleting the account', () => {
  it('takes the word "delete" as well as the link', async () => {
    const token = await requestToken();
    for (const word of [undefined, '', 'yes', true]) {
      const res = await answered(confirmHandler(event('POST', { token, confirm: word })));
      expect(res.statusCode).toBe(422);
    }
    expect(await userExists()).toBe(true);
    expect((await confirm(token, ' Delete ')).status).toBe(200);
  });

  it('says it worked even when the goodbye email fails', async () => {
    const token = await requestToken();
    mocks.sendEmail.mockRejectedValue(new Error('connection dropped'));
    expect((await confirm(token)).status).toBe(200);
    expect(await userExists()).toBe(false);
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('works for a fan with no artists, and leaves nothing of theirs', async () => {
    const artist = await claimArtist('Someone Else', { userId: OTHER });
    await insert('usernames', { user_id: FAN, username: 'fan' });
    await insert('saved_artists', { user_id: FAN, artist_id: artist, artist_slug: 'someone-else', artist_name: 'Someone Else' });
    await insert('api_keys', { owner_email: EMAIL, owner_name: 'Fan', key_hash: 'h1', key_prefix: 'usk_1' });
    await insert('api_keys', { owner_email: 'other@example.com', owner_name: 'O', key_hash: 'h2', key_prefix: 'usk_2' });
    await insert('email_log', { recipient_email: EMAIL, notification_type: 'welcome', reference_id: 'a' });
    await insert('verification_requests', { artist_id: artist, user_id: FAN, email: EMAIL, message: 'me' });

    expect(await confirm(await requestToken())).toEqual({ status: 200, body: { deleted: true } });

    expect(await userExists()).toBe(false);
    for (const table of ['usernames', 'saved_artists', 'email_log', 'verification_requests', 'account_deletion_requests']) {
      expect(await count(table), table).toBe(0);
    }
    expect(await rows('SELECT owner_email FROM api_keys')).toEqual([{ owner_email: 'other@example.com' }]);
    // Someone else's claim is untouched.
    expect(await count('artist_profiles', 'user_id = $1', [OTHER])).toBe(1);
    expect(mocks.purged).toContain('user-share-fan');
    expect(outside.calls).toEqual([]);

    // One last email, which isn't written down.
    expect(mocks.sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ to: EMAIL, subject: 'Your Unstream account is deleted' }));
    expect(await count('email_log')).toBe(0);
  });

  it('gives every claimed artist back with nothing for a later claimant to inherit', async () => {
    const band = await claimArtist('Band');
    const solo = await claimArtist('Solo', { verified: false });
    const release = uuid();
    await insert('releases', { id: release, artist_id: band, title: 'LP', slug: 'lp', match_key: 'lp' });
    await insert('artist_rename_requests', { artist_id: band, user_id: FAN, email: EMAIL, from_name: 'Band', from_slug: 'band', to_name: 'Bandd' });
    await insert('fan_list_members', { artist_id: band, email: 'someone@example.com', unsubscribe_token_hash: 'u1' });
    await insert('tracked_links', { artist_id: band, code: 'flyer', label: 'Flyer' });
    await insert('artist_analytics', { artist_id: band, metric: 'link:flyer', count: 3 });
    await insert('artist_analytics', { artist_id: band, metric: 'link_click:flyer', count: 2 });
    await insert('artist_analytics', { artist_id: band, metric: 'page_view', count: 9 });
    await insert('artist_page_style', { artist_id: band });
    await insert('artist_goals', { artist_id: band, title: 'Press the LP', target_cents: 50000, livemode: false });
    await insert('release_autopost_settings', { artist_id: band, user_id: FAN });
    await insert('release_autopost_posts', { artist_id: band, slot_at: new Date(), slot_date: new Date(), kind: 'support' });
    await insert('release_campaigns', { artist_id: band, user_id: FAN, release_id: release, release_date: new Date() });

    expect((await confirm(await requestToken())).status).toBe(200);

    for (const table of [
      'artist_profiles', 'artist_rename_requests', 'fan_list_members', 'tracked_links', 'artist_page_style', 'artist_goals',
      'release_autopost_settings', 'release_autopost_posts', 'release_campaigns',
    ]) expect(await count(table), table).toBe(0);
    expect(await rows('SELECT metric FROM artist_analytics')).toEqual([{ metric: 'page_view' }]);

    // The artists stay, with their links and releases. The unverified claim never changed its row.
    expect(await rows('SELECT id, match_confidence, source FROM artists ORDER BY name')).toEqual([
      { id: band, match_confidence: 'unverified', source: 'auto' },
      { id: solo, match_confidence: 'verified', source: 'search' },
    ]);
    expect(await count('artist_links')).toBe(2);
    expect(await count('releases')).toBe(1);
    expect(mocks.purged).toEqual(expect.arrayContaining(['artist-band', 'artist-page-band', 'artist-releases-band', 'artist-page-solo']));
  });

  it('keeps tips on both sides, without the person', async () => {
    const band = await claimArtist('Band');
    const tipped = await claimArtist('Tipped', { userId: OTHER });
    await insert('artist_tip_accounts', { artist_id: band, user_id: FAN, stripe_account_id: 'acct_1', livemode: false, addendum_accepted_at: new Date(), addendum_version: '1' });
    const tip = { stripe_account_id: 'acct_1', livemode: false, amount_cents: 500, gross_cents: 500, application_fee_cents: 0 };
    const paid = { ...tip, currency: 'usd', status: 'succeeded', channel: 'checkout' };
    const payment = uuid();
    await insert('tip_payments', { ...paid, id: payment, artist_id: tipped, stripe_payment_intent_id: 'pi_1', fan_user_id: FAN });
    await insert('tip_payments', { ...paid, artist_id: band, stripe_payment_intent_id: 'pi_2', fan_user_id: OTHER });
    await insert('support_entries', { artist_id: tipped, user_id: FAN, amount_cents: 500, source: 'checkout', payment_id: payment });
    await insert('tip_checkouts', { ...tip, artist_id: tipped, stripe_session_id: 'cs_1', fan_user_id: FAN });

    expect((await confirm(await requestToken())).status).toBe(200);

    expect(await rows('SELECT stripe_payment_intent_id AS id, fan_user_id AS fan FROM tip_payments ORDER BY 1')).toEqual([
      { id: 'pi_1', fan: null }, { id: 'pi_2', fan: OTHER },
    ]);
    expect(await rows('SELECT user_id FROM support_entries')).toEqual([{ user_id: null }]);
    expect(await rows('SELECT fan_user_id FROM tip_checkouts')).toEqual([{ fan_user_id: null }]);
    expect(await count('artist_tip_accounts')).toBe(0);
    // The artist's own Stripe account is theirs: nothing is asked of Stripe about it.
    expect(outside.calls).toEqual([]);
  });

  it('frees the username and the address for a new account', async () => {
    await insert('usernames', { user_id: FAN, username: 'fan' });
    expect((await confirm(await requestToken())).status).toBe(200);
    const again = uuid();
    await insertUser(again, EMAIL);
    await insert('usernames', { user_id: again, username: 'fan' });
    expect(await count('usernames', 'user_id = $1', [again])).toBe(1);
  });

  it('cannot have its data written back with a token it still holds', async () => {
    expect((await confirm(await requestToken())).status).toBe(200);
    for (const [table, row] of [
      ['saved_artists', { user_id: FAN, artist_slug: 'x', artist_name: 'X' }],
      ['usernames', { user_id: FAN, username: 'back' }],
      ['notification_preferences', { user_id: FAN }],
    ] as const) {
      const { error } = await supabaseOver(db).from(table).insert(row);
      expect(error?.code, table).toBe('23503');
    }
  });
});

describe('a paid plan', () => {
  it('is cancelled in Stripe before the row goes, and an open checkout is closed', async () => {
    const band = await claimArtist('Band');
    const customer = await givePlan(band);
    outside.openCheckouts[customer] = ['cs_open'];

    expect((await confirm(await requestToken())).status).toBe(200);
    expect(outside.subscriptions[customer]).toEqual({ [`sub_${band}`]: 'canceled' });
    expect(outside.openCheckouts[customer]).toEqual([]);
    expect(await count('artist_plan_subscriptions')).toBe(0);
  });

  it('is found in Stripe when the row has not heard about it yet', async () => {
    const band = await claimArtist('Band');
    const customer = await givePlan(band, { status: 'none' });
    outside.subscriptions[customer] = { sub_just_paid: 'active' };
    expect((await confirm(await requestToken())).status).toBe(200);
    expect(outside.subscriptions[customer]).toEqual({ sub_just_paid: 'canceled' });
  });

  it('is cancelled on an artist removed before removing one did that', async () => {
    const band = await claimArtist('Band');
    const customer = await givePlan(band);
    await db.exec('DELETE FROM artist_profiles');
    expect((await call('GET')).body.plans).toEqual(['Band']);
    expect((await confirm(await requestToken())).status).toBe(200);
    expect(outside.subscriptions[customer]).toEqual({ [`sub_${band}`]: 'canceled' });
  });

  it('stops the deletion when a live plan cannot be reached with this key', async () => {
    const band = await claimArtist('Band');
    await givePlan(band, { livemode: true });
    const result = await confirm(await requestToken());
    expect(result.status).toBe(500);
    expect(result.body.error).toContain('Deluxe plan');
    expect(await userExists()).toBe(true);
    expect(await count('artist_plan_subscriptions')).toBe(1);
  });

  it("ignores Stripe's own notice arriving after the row is gone", async () => {
    const band = await claimArtist('Band');
    planArtist = band;
    await givePlan(band);
    expect((await confirm(await requestToken())).status).toBe(200);

    const note = await handleEvent(mocks.client as SupabaseClient, {
      id: 'evt_1', type: 'customer.subscription.deleted', livemode: false, data: { object: { id: `sub_${band}` } },
    });
    expect(note).toBe('no matching customer');
    expect(await count('artist_plan_subscriptions')).toBe(0);
  });
});

describe('a custom domain', () => {
  it('is taken off Cloudflare and purged', async () => {
    const band = await claimArtist('Band');
    outside.hostnames.add('cf_1');
    await insert('artist_custom_domains', { artist_id: band, user_id: FAN, hostname: 'music.band.com', cloudflare_hostname_id: 'cf_1' });
    expect((await confirm(await requestToken())).status).toBe(200);
    expect(outside.hostnames.size).toBe(0);
    expect(await count('artist_custom_domains')).toBe(0);
    expect(mocks.purged).toContain('custom-domain-music.band.com');
  });
});

describe('uploaded images', () => {
  const asset = (artistId: string, id: string, key: string) => insert('promote_assets', {
    id, artist_id: artistId, user_id: FAN, storage_key: key, url: `https://media/${key}`,
    content_type: 'image/png', width: 1, height: 1, byte_size: 1,
  });

  it('are deleted at once, except one a post in Buffer is waiting for, which the sweep deletes later', async () => {
    const band = await claimArtist('Band');
    const [free, queued, release, campaign] = [uuid(), uuid(), uuid(), uuid()];
    await asset(band, free, 'promote/free.png');
    await asset(band, queued, 'promote/queued.png');
    await insert('releases', { id: release, artist_id: band, title: 'LP', slug: 'lp', match_key: 'lp' });
    await insert('release_campaigns', { id: campaign, artist_id: band, user_id: FAN, release_id: release, release_date: new Date() });
    const slot = new Date(Date.now() + 2 * 86_400_000);
    await insert('release_campaign_posts', {
      campaign_id: campaign, artist_id: band, step: 'announce', post_date: slot, text: 'out now',
      image_key: `upload:${queued}`, status: 'pushed', slot_at: slot,
    });

    expect((await confirm(await requestToken())).status).toBe(200);
    expect(mocks.deletedFiles).toEqual(['promote/free.png']);
    const [kept] = await rows<{ user_id: string | null; keep_until: Date }>('SELECT * FROM promote_assets');
    expect(kept.user_id).toBeNull();
    expect(kept.keep_until.getTime()).toBe(slot.getTime() + 86_400_000);

    const buckets = { current: {}, legacy: null } as unknown as Parameters<typeof purgeRemovedAssets>[0];
    expect(await purgeRemovedAssets(buckets, new Date(slot.getTime()))).toBe(0);
    expect(await purgeRemovedAssets(buckets, new Date(slot.getTime() + 86_400_001))).toBe(1);
    expect(mocks.deletedFiles).toEqual(['promote/free.png', 'promote/queued.png']);
    expect(await count('promote_assets')).toBe(0);
  });

  it("that are kept for later don't hold up the sweep of the ones that are due", async () => {
    const band = await claimArtist('Band');
    for (let i = 0; i < 50; i++) await asset(band, uuid(), `promote/later-${i}.png`);
    await db.exec("UPDATE promote_assets SET deleted_at = now(), keep_until = now() + interval '2 days'");
    const due = uuid();
    await asset(band, due, 'promote/due.png');
    await db.query("UPDATE promote_assets SET deleted_at = now(), keep_until = now() - interval '1 day' WHERE id = $1", [due]);

    const buckets = { current: {}, legacy: null } as unknown as Parameters<typeof purgeRemovedAssets>[0];
    expect(await purgeRemovedAssets(buckets, new Date())).toBe(1);
    expect(mocks.deletedFiles).toEqual(['promote/due.png']);
  });

  it('stop the deletion when the bucket is not configured', async () => {
    const band = await claimArtist('Band');
    await asset(band, uuid(), 'promote/a.png');
    mocks.buckets.mockReturnValue({ missing: ['X'] });
    expect((await confirm(await requestToken())).status).toBe(500);
    expect(await userExists()).toBe(true);
  });
});

describe('a failure partway', () => {
  it.each([
    ['Stripe', /api\.stripe\.com/, 'Deluxe plan'],
    ['Cloudflare', /api\.cloudflare\.com/, 'custom domain'],
  ])('at %s keeps the account and the claim, and the same link finishes it', async (_name, failOn, said) => {
    const band = await claimArtist('Band');
    const customer = await givePlan(band);
    outside.hostnames.add('cf_1');
    await insert('artist_custom_domains', { artist_id: band, user_id: FAN, hostname: 'music.band.com', cloudflare_hostname_id: 'cf_1' });
    const token = await requestToken();
    mocks.sendEmail.mockClear();

    outside.failOn = failOn;
    const stopped = await confirm(token);
    expect(stopped.status).toBe(500);
    expect(stopped.body.error).toContain(said);
    expect(stopped.body.error).toContain('support@unstream.stream');
    expect(await userExists()).toBe(true);
    expect(await count('artist_profiles')).toBe(1);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalled();

    outside.failOn = null;
    expect((await confirm(token)).status).toBe(200);
    expect(await userExists()).toBe(false);
    expect(outside.subscriptions[customer]).toEqual({ [`sub_${band}`]: 'canceled' });
    expect(outside.hostnames.size).toBe(0);
  });

  it('at the very last step can be finished with the same link', async () => {
    await claimArtist('Band');
    const token = await requestToken();
    const client = mocks.client as { auth: { admin: { deleteUser: (id: string) => Promise<unknown> } } };
    const original = client.auth.admin.deleteUser;
    client.auth.admin.deleteUser = async () => ({ data: null, error: { status: 500, message: 'auth is down' } });
    expect((await confirm(token)).status).toBe(500);
    client.auth.admin.deleteUser = original;
    expect(await count('artist_profiles')).toBe(0);
    expect((await confirm(token)).status).toBe(200);
    expect(await userExists()).toBe(false);
  });

  it('never puts the address in an error report', async () => {
    await claimArtist('Band').then(id => givePlan(id));
    const token = await requestToken();
    outside.failOn = /stripe/;
    await confirm(token);
    const [error, context] = mocks.captureException.mock.calls[0];
    expect(`${error.message} ${error.cause?.message} ${JSON.stringify(context)}`).not.toContain(EMAIL);
  });
});
