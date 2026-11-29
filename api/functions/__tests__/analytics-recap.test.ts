// analytics-recap: the artist recap, every four weeks, staggered, nonzero only. What's protected:
//
//  1. Nothing is due before the first cycle (2027-01-04), so merging and deploying send nothing.
//  2. Each profile is in one fixed bucket, one bucket is due per week in turn, so a profile gets
//     one recap every 28 days and a week's sends are about a quarter of the roster.
//  3. A profile with nothing to report gets no email, and the email lists only nonzero numbers.
//  4. Never twice in a cycle, never to someone who turned it off, never past the request's batch.
//  5. A run that can't read what it needs says so instead of sending blind.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { answered } from './answered';

const SECRET = 'test-internal-secret';
const originalEnv = { ...process.env };

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  sendNotificationOnce: vi.fn(),
  filterByPreference: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock('../db', () => ({ getClient: mocks.getClient }));
// The senders are stubbed; the footer helpers are kept real, so the recap's opt-out block is
// asserted against the same code every other notification email uses.
vi.mock('../notifications', async importOriginal => {
  const actual = await importOriginal<typeof import('../notifications')>();
  return {
    ...actual,
    sendNotificationOnce: mocks.sendNotificationOnce,
    filterByPreference: mocks.filterByPreference,
  };
});
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureMessage: mocks.captureMessage, captureException: mocks.captureException },
}));

import {
  handler,
  bucketOf,
  cycleFor,
  mondayOf,
  summarize,
  isEmpty,
  renderRecap,
  NOTIFICATION_TYPE,
  RECAP_BUCKETS,
} from '../analytics-recap';

/** Monday of the first cycle: bucket 0 is due. */
const FIRST_MONDAY = new Date('2027-01-04T15:00:00Z');

function post(query: Record<string, string> = {}, headers: Record<string, string | undefined> = { authorization: `Bearer ${SECRET}` }) {
  return answered(handler({ httpMethod: 'POST', headers, queryStringParameters: query }));
}

/** Artist ids that fall in `bucket`, found by trying names until there are `count` of them. */
function idsInBucket(bucket: number, count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; ids.length < count; i++) {
    const id = `artist-${i}`;
    if (bucketOf(id) === bucket) ids.push(id);
  }
  return ids;
}

function profile(artistId: string, opts: { userId?: string; email?: string | null } = {}) {
  return {
    artist_id: artistId,
    user_id: opts.userId ?? `user-of-${artistId}`,
    email: opts.email === undefined ? `${artistId}@example.com` : opts.email,
    artists: { name: `Name ${artistId}`, slug: artistId },
  };
}

type AnalyticsRow = { metric: string; count: number };

/**
 * artist_profiles: select().not(). email_log: select().eq().in(). artist_analytics:
 * select().eq('artist_id').gte('date').lte('date'), with the window recorded. auth.admin.getUserById.
 */
function makeClient(opts: {
  profiles: unknown[];
  profilesError?: { message: string };
  logged?: string[];
  loggedError?: { message: string };
  analytics?: Record<string, AnalyticsRow[]>;
  accountEmails?: Record<string, string>;
}) {
  const windows: Array<{ from: string; to: string }> = [];
  const analyticsReads: string[] = [];
  const client = {
    from: vi.fn((table: string) => {
      if (table === 'artist_profiles') {
        return {
          select: () => ({
            not: () => Promise.resolve({ data: opts.profilesError ? null : opts.profiles, error: opts.profilesError ?? null }),
          }),
        };
      }
      if (table === 'email_log') {
        return {
          select: () => ({
            eq: () => ({
              in: (_col: string, refs: string[]) => Promise.resolve({
                data: opts.loggedError ? null : (opts.logged ?? []).filter(ref => refs.includes(ref)).map(reference_id => ({ reference_id })),
                error: opts.loggedError ?? null,
              }),
            }),
          }),
        };
      }
      if (table === 'artist_analytics') {
        return {
          select: () => ({
            eq: (_col: string, artistId: string) => ({
              gte: (_c: string, from: string) => ({
                lte: (_c2: string, to: string) => {
                  windows.push({ from, to });
                  analyticsReads.push(artistId);
                  return Promise.resolve({ data: opts.analytics?.[artistId] ?? [], error: null });
                },
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    }),
    auth: {
      admin: {
        getUserById: vi.fn((userId: string) => Promise.resolve(
          opts.accountEmails?.[userId]
            ? { data: { user: { email: opts.accountEmails[userId] } }, error: null }
            : { data: { user: null }, error: { message: 'not found' } },
        )),
      },
    },
  };
  return { client, windows, analyticsReads };
}

const SOME_ACTIVITY: AnalyticsRow[] = [
  { metric: 'view', count: 4 },
  { metric: 'click:bandcamp', count: 2 },
];

beforeEach(() => {
  vi.clearAllMocks();
  // Only the clock is faked: the pause between sends is a real (short) setTimeout.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIRST_MONDAY);
  process.env.INTERNAL_FUNCTION_SECRET = SECRET;
  mocks.filterByPreference.mockImplementation((_client, userIds) => Promise.resolve(userIds));
});

afterEach(() => {
  vi.useRealTimers();
  process.env = { ...originalEnv };
});

describe('the cycle', () => {
  it('has nothing due before the first Monday', () => {
    expect(cycleFor(new Date('2027-01-03T23:59:59Z'))).toBeNull();
    expect(cycleFor(new Date('2026-12-01T12:00:00Z'))).toBeNull();
  });

  it('starts with bucket 0 on 2027-01-04, reporting December 7 to January 3', () => {
    expect(cycleFor(FIRST_MONDAY)).toEqual({
      bucket: 0,
      cycleKey: '2027-01-04',
      from: '2026-12-07',
      to: '2027-01-03',
    });
  });

  it('keeps the same bucket and window all week', () => {
    expect(cycleFor(new Date('2027-01-10T23:00:00Z'))).toEqual(cycleFor(FIRST_MONDAY));
  });

  it('moves to the next bucket each week and comes back after four', () => {
    expect(cycleFor(new Date('2027-01-11T09:00:00Z'))?.bucket).toBe(1);
    expect(cycleFor(new Date('2027-01-18T09:00:00Z'))?.bucket).toBe(2);
    expect(cycleFor(new Date('2027-01-25T09:00:00Z'))?.bucket).toBe(3);
    expect(cycleFor(new Date('2027-02-01T09:00:00Z'))).toEqual({
      bucket: 0,
      cycleKey: '2027-02-01',
      from: '2027-01-04',
      to: '2027-01-31',
    });
  });

  it('gives a profile one recap every 28 days, with windows that meet and never overlap', () => {
    const id = 'f3b0c442-98fc-1c14-9afb-f4c8996fb924';
    const due: string[] = [];
    for (let week = 0; week < 12; week++) {
      const cycle = cycleFor(new Date(FIRST_MONDAY.getTime() + week * 7 * 86_400_000))!;
      if (cycle.bucket === bucketOf(id)) due.push(cycle.cycleKey);
    }
    expect(due).toHaveLength(3);
    const gaps = due.slice(1).map((day, i) => (Date.parse(day) - Date.parse(due[i])) / 86_400_000);
    expect(gaps).toEqual([28, 28]);
  });

  it('finds the Monday of a Sunday', () => {
    expect(mondayOf(new Date('2027-01-10T12:00:00Z')).toISOString().slice(0, 10)).toBe('2027-01-04');
  });
});

describe('bucketOf', () => {
  it('always puts the same profile in the same bucket', () => {
    expect(bucketOf('some-artist-id')).toBe(bucketOf('some-artist-id'));
  });

  it('spreads real-looking ids roughly evenly', () => {
    const counts = new Array(RECAP_BUCKETS).fill(0);
    for (let i = 0; i < 400; i++) {
      const id = `${i.toString(16).padStart(8, '0')}-1c14-4afb-9afb-${(i * 7919).toString(16).padStart(12, '0')}`;
      counts[bucketOf(id)]++;
    }
    for (const count of counts) {
      expect(count).toBeGreaterThan(70);
      expect(count).toBeLessThan(130);
    }
  });
});

describe('summarize and renderRecap', () => {
  const cycle = { from: '2026-12-07', to: '2027-01-03' };
  const artist = { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' };

  it('adds streaming into searches, and groups clicks by platform', () => {
    const totals = summarize([
      { metric: 'search', count: 10 },
      { metric: 'streaming', count: 5 },
      { metric: 'view', count: 4 },
      { metric: 'release_view:r1', count: 3 },
      { metric: 'click:patreon', count: 1 },
      { metric: 'click:bandcamp', count: 2 },
      { metric: 'click:bandcamp', count: 1 },
    ]);
    expect(totals).toEqual({
      searches: 15,
      streaming: 5,
      views: 4,
      releaseViews: 3,
      clicks: 4,
      clicksByPlatform: [{ platform: 'bandcamp', count: 3 }, { platform: 'patreon', count: 1 }],
    });
    expect(isEmpty(totals)).toBe(false);
  });

  it('counts nothing at all as empty', () => {
    expect(isEmpty(summarize([]))).toBe(true);
  });

  it('lists only nonzero numbers, and leads the subject with the two that matter most', () => {
    const email = renderRecap(artist, summarize([{ metric: 'view', count: 12 }, { metric: 'search', count: 1 }]), cycle);
    expect(email.subject).toBe('Kid Lightbulbs on Unstream, the last 4 weeks: 12 page views, 1 search appearance');
    expect(email.text).toContain('from December 7 to January 3:');
    expect(email.text).toContain('- 12 views of your artist page');
    expect(email.text).toContain('- 1 appearance in searches');
    expect(email.text).not.toMatch(/\b0 /);
    expect(email.text).not.toContain('through to your links');
    expect(email.text).not.toContain('release pages');
  });

  it('names the platforms fans clicked through to, and the streaming share', () => {
    const email = renderRecap(artist, summarize([
      { metric: 'click:bandcamp', count: 2 },
      { metric: 'click:patreon', count: 1 },
      { metric: 'streaming', count: 3 },
    ]), cycle);
    expect(email.subject).toBe('Kid Lightbulbs on Unstream, the last 4 weeks: 3 link clicks, 3 search appearances');
    expect(email.text).toContain('- 3 clicks through to your links (Bandcamp 2, Patreon 1)');
    expect(email.text).toContain('- 3 appearances in searches, 3 of them while someone was streaming you');
  });

  it('links the analytics page and the artist page, with the opt-out footer', () => {
    const email = renderRecap(artist, summarize(SOME_ACTIVITY), cycle);
    expect(email.html).toContain('href="https://unstream.stream/analytics/kid-lightbulbs"');
    expect(email.html).toContain('href="https://unstream.stream/a/kid-lightbulbs"');
    expect(email.html).toContain('https://unstream.stream/settings#notifications');
    expect(email.text).toContain('https://unstream.stream/settings#notifications');
  });

  it('escapes the artist name in the HTML', () => {
    const email = renderRecap({ name: '<b>Evil</b>', slug: 'evil' }, summarize(SOME_ACTIVITY), cycle);
    expect(email.html).toContain('&lt;b&gt;Evil&lt;/b&gt;');
    expect(email.html).not.toContain('<b>Evil</b>');
  });
});

describe('analytics-recap auth', () => {
  it('rejects a request with no Authorization header', async () => {
    const r = await post({}, {});
    expect(r.statusCode).toBe(401);
    expect(mocks.getClient).not.toHaveBeenCalled();
  });

  it('rejects non-POST', async () => {
    const r = await answered(handler({ httpMethod: 'GET', headers: { authorization: `Bearer ${SECRET}` } }));
    expect(r.statusCode).toBe(405);
  });
});

describe('analytics-recap', () => {
  it('reads nothing and sends nothing before the first cycle', async () => {
    vi.setSystemTime(new Date('2026-12-14T15:00:00Z'));
    const { client } = makeClient({ profiles: [profile(idsInBucket(0, 1)[0])], analytics: {} });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ due: 0, firstCycle: '2027-01-04' });
    expect(client.from).not.toHaveBeenCalled();
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
  });

  it('sends this week\'s bucket only, over the cycle\'s window, keyed on the cycle', async () => {
    const [due] = idsInBucket(0, 1);
    const [notDue] = idsInBucket(1, 1);
    const { client, windows } = makeClient({
      profiles: [profile(due), profile(notDue)],
      analytics: { [due]: SOME_ACTIVITY, [notDue]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(JSON.parse(r.body)).toMatchObject({ mode: 'send', cycle: '2027-01-04', bucket: 0, inBucket: 1, attempted: 1 });
    expect(windows).toEqual([{ from: '2026-12-07', to: '2027-01-03' }]);
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    const call = mocks.sendNotificationOnce.mock.calls[0][0];
    expect(call.notificationType).toBe(NOTIFICATION_TYPE);
    expect(call.referenceId).toBe(`${due}:2027-01-04`);
    expect(call.recipientEmail).toBe(`${due}@example.com`);
    expect(call.headers).toEqual({ 'List-Unsubscribe': '<https://unstream.stream/settings#notifications>' });
  });

  it('sends nothing to a profile with nothing to report, and logs nothing for it', async () => {
    const [quiet, busy] = idsInBucket(0, 2);
    const { client } = makeClient({
      profiles: [profile(quiet), profile(busy)],
      analytics: { [busy]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(JSON.parse(r.body)).toMatchObject({ attempted: 1, empty: 1 });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotificationOnce.mock.calls[0][0].referenceId).toBe(`${busy}:2027-01-04`);
  });

  it('skips who turned the recap off and who already has this cycle\'s recap', async () => {
    const [off, done, due] = idsInBucket(0, 3);
    const { client } = makeClient({
      profiles: [profile(off, { userId: 'u-off' }), profile(done), profile(due)],
      logged: [`${done}:2027-01-04`],
      analytics: { [off]: SOME_ACTIVITY, [done]: SOME_ACTIVITY, [due]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);
    mocks.filterByPreference.mockImplementation((_c, ids: string[]) => Promise.resolve(ids.filter(id => id !== 'u-off')));

    const r = await post({ mode: 'send' });

    expect(mocks.filterByPreference).toHaveBeenCalledWith(expect.anything(), expect.any(Array), 'weekly_analytics_recap');
    expect(JSON.parse(r.body)).toMatchObject({ optedOut: 1, alreadyLogged: 1, remainingBefore: 1, attempted: 1 });
    expect(mocks.sendNotificationOnce.mock.calls.map(c => c[0].referenceId)).toEqual([`${due}:2027-01-04`]);
  });

  it('a previous cycle\'s recap does not count as this one\'s', async () => {
    const [id] = idsInBucket(0, 1);
    vi.setSystemTime(new Date('2027-02-01T15:00:00Z'));
    const { client } = makeClient({
      profiles: [profile(id)],
      logged: [`${id}:2027-01-04`],
      analytics: { [id]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(JSON.parse(r.body)).toMatchObject({ cycle: '2027-02-01', attempted: 1 });
    expect(mocks.sendNotificationOnce.mock.calls[0][0].referenceId).toBe(`${id}:2027-02-01`);
  });

  it('stops at the batch size', async () => {
    const ids = idsInBucket(0, 4);
    const { client } = makeClient({
      profiles: ids.map(id => profile(id)),
      analytics: Object.fromEntries(ids.map(id => [id, SOME_ACTIVITY])),
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send', batch: '2' });

    expect(JSON.parse(r.body)).toMatchObject({ remainingBefore: 4, attempted: 2 });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(2);
  });

  it('uses the account\'s address when the profile has none, and skips a profile with neither', async () => {
    const [fallback, nowhere] = idsInBucket(0, 2);
    const { client } = makeClient({
      profiles: [profile(fallback, { email: null, userId: 'u-fallback' }), profile(nowhere, { email: '', userId: 'u-nowhere' })],
      analytics: { [fallback]: SOME_ACTIVITY, [nowhere]: SOME_ACTIVITY },
      accountEmails: { 'u-fallback': 'account@example.com' },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(JSON.parse(r.body)).toMatchObject({ attempted: 1, noAddress: 1 });
    expect(mocks.sendNotificationOnce.mock.calls[0][0].recipientEmail).toBe('account@example.com');
  });

  it('a dry run counts who would get one and sends nothing', async () => {
    const [quiet, busy] = idsInBucket(0, 2);
    const { client } = makeClient({
      profiles: [profile(quiet), profile(busy)],
      analytics: { [busy]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post();

    expect(JSON.parse(r.body)).toMatchObject({ mode: 'dry-run', wouldSend: 1, empty: 1 });
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
  });

  it('skips a profile without an artist slug rather than send a broken link', async () => {
    const [id] = idsInBucket(0, 1);
    const { client } = makeClient({
      profiles: [{ ...profile(id), artists: null }],
      analytics: { [id]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(JSON.parse(r.body)).toMatchObject({ inBucket: 0, attempted: 0 });
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
  });

  it('reports a profile read failure instead of claiming success', async () => {
    const { client } = makeClient({ profiles: [], profilesError: { message: 'boom' } });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(r.statusCode).toBe(503);
    expect(mocks.captureMessage).toHaveBeenCalled();
  });

  it('sends nothing when email_log cannot be read', async () => {
    const [id] = idsInBucket(0, 1);
    const { client } = makeClient({
      profiles: [profile(id)],
      loggedError: { message: 'down' },
      analytics: { [id]: SOME_ACTIVITY },
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });

    expect(r.statusCode).toBe(502);
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalled();
  });
});
