import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendTransactionalEmail: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock('../../lib/resend', () => ({
  sendTransactionalEmail: mocks.sendTransactionalEmail,
}));
vi.mock('../../lib/sentry', () => ({
  Sentry: { captureException: mocks.captureException, captureMessage: mocks.captureMessage },
}));

import { sendNotificationOnce, notifySavedArtistsOfNewRelease, notifySavedArtistsOfNewLinks, filterByPreference, sendTipsApprovedEmail, claimApprovedEmail } from '../notifications';

/**
 * A minimal stand-in for the two chains sendNotificationOnce actually uses:
 *   .from('email_log').insert({...}).select('id').single()
 *   .from('email_log').update({...}).eq('id', id)
 */
function fakeClient(opts: {
  insertResult: { data: { id: string } | null; error: { code?: string } | null };
  updateResult?: { error: unknown };
}) {
  const updateMock = vi.fn(() => ({
    eq: vi.fn(() => Promise.resolve(opts.updateResult || { error: null })),
  }));
  const insertMock = vi.fn(() => ({
    select: vi.fn(() => ({
      single: vi.fn(() => Promise.resolve(opts.insertResult)),
    })),
  }));
  const from = vi.fn(() => ({ insert: insertMock, update: updateMock }));
  return { from, insertMock, updateMock } as unknown as { from: typeof from; insertMock: typeof insertMock; updateMock: typeof updateMock };
}

const baseParams = {
  notificationType: 'claim_approved_auto',
  referenceId: 'artist-1',
  recipientEmail: 'artist@example.com',
  subject: 'Subject',
  html: '<p>Body</p>',
  text: 'Body',
};

describe('sendNotificationOnce', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('sends the email and records the outcome once the log row is claimed', async () => {
    const client = fakeClient({ insertResult: { data: { id: 'log-1' }, error: null } });
    mocks.sendTransactionalEmail.mockResolvedValue({ ok: true, messageId: 'msg_123' });

    await sendNotificationOnce({ client: client as never, ...baseParams });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledWith({
      to: baseParams.recipientEmail,
      subject: baseParams.subject,
      html: baseParams.html,
      text: baseParams.text,
    });
    expect(client.updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'sent', resend_message_id: 'msg_123' }),
    );
  });

  it('skips sending when the same notification was already logged (duplicate key)', async () => {
    const client = fakeClient({ insertResult: { data: null, error: { code: '23505' } } });

    await sendNotificationOnce({ client: client as never, ...baseParams });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('reports an unexpected insert error without sending', async () => {
    const client = fakeClient({ insertResult: { data: null, error: { code: 'other' } } });

    await sendNotificationOnce({ client: client as never, ...baseParams });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('logs the failure when Resend rejects the send', async () => {
    const client = fakeClient({ insertResult: { data: { id: 'log-1' }, error: null } });
    mocks.sendTransactionalEmail.mockResolvedValue({ ok: false, error: 'bad address' });

    await sendNotificationOnce({ client: client as never, ...baseParams });

    expect(client.updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', error: 'bad address' }),
    );
    expect(mocks.captureMessage).toHaveBeenCalled();
  });
});

interface ReleaseRow {
  id: string;
  title: string;
  slug: string;
  release_date: string | null;
  date_precision: string | null;
  status: string;
  created_at: string;
}

/**
 * A fuller fake client for the fanout functions, which call sendNotificationOnce and
 * filterByPreference for real (only sendTransactionalEmail is mocked), so it needs to answer
 * `saved_artists`, `artists`, `releases`, `release_sources`, `email_log`,
 * `notification_preferences`, and `auth.admin.getUserById` all in one client.
 *
 * `releases` is modelled as the real two-step claim: a select of everything still unclaimed,
 * then an update over the ids the caller chose, which marks exactly those and reports back which
 * it won. A second call sees what the next catalog run would see, so anything the caller declines
 * to claim — an undated release — stays pending exactly as it does in the database.
 */
function makeFanoutClient(opts: {
  savedArtists?: { data: { user_id: string }[] | null; error?: unknown };
  artistRow?: { data: { name: string; slug: string } | null; error?: unknown };
  releases?: { data: ReleaseRow[] | null; error?: unknown; claimError?: unknown; stolenIds?: string[] };
  releaseSources?: { data: { release_id: string; platform: string }[] | null; error?: unknown };
  emails?: Record<string, string>;
  optedOut?: Record<string, boolean>;
}) {
  const savedArtistsResult = opts.savedArtists ?? { data: [], error: null };
  const artistRowResult = opts.artistRow ?? { data: null, error: null };
  const releasesResult = opts.releases ?? { data: [], error: null };
  const releaseSourcesResult = opts.releaseSources ?? { data: [], error: null };
  const emails = opts.emails ?? {};
  const optedOut = opts.optedOut ?? {};

  let unclaimed = releasesResult.data;
  const readUnclaimed = vi.fn(() =>
    Promise.resolve({ data: unclaimed, error: releasesResult.error ?? null }),
  );
  const claimByIds = vi.fn((_col: string, ids: string[]) => {
    // `stolenIds` stand in for rows a concurrent catalog run claimed between our read and our
    // write: still asked for, but not won.
    const stolen = opts.releases?.stolenIds ?? [];
    const won = (unclaimed || []).filter(row => ids.includes(row.id) && !stolen.includes(row.id));
    unclaimed = unclaimed ? unclaimed.filter(row => !ids.includes(row.id)) : null;
    const result = { data: won.map(row => ({ id: row.id })), error: releasesResult.claimError ?? null };
    return { is: () => ({ select: () => Promise.resolve(result) }) };
  });

  const from = vi.fn((table: string) => {
    if (table === 'saved_artists') {
      return { select: () => ({ eq: () => ({ eq: () => Promise.resolve(savedArtistsResult) }) }) };
    }
    if (table === 'artists') {
      return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve(artistRowResult) }) }) };
    }
    if (table === 'releases') {
      return {
        select: () => ({ eq: () => ({ eq: () => ({ is: readUnclaimed }) }) }),
        update: () => ({ in: claimByIds }),
      };
    }
    if (table === 'release_sources') {
      return { select: () => ({ in: () => Promise.resolve(releaseSourcesResult) }) };
    }
    if (table === 'notification_preferences') {
      return {
        select: () => ({
          in: (_col: string, userIds: string[]) =>
            Promise.resolve({
              data: userIds
                .filter(id => id in optedOut)
                .map(id => ({ user_id: id, new_release: !optedOut[id], new_platform_link: !optedOut[id], weekly_analytics_recap: !optedOut[id] })),
              error: null,
            }),
        }),
      };
    }
    if (table === 'email_log') {
      return {
        insert: () => ({
          select: () => ({ single: () => Promise.resolve({ data: { id: `log-${Math.random()}` }, error: null }) }),
        }),
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
      };
    }
    throw new Error(`unexpected table ${table}`);
  });

  const getUserById = vi.fn((userId: string) =>
    Promise.resolve(emails[userId] ? { data: { user: { email: emails[userId] } }, error: null } : { data: { user: null }, error: null }),
  );

  return { from, auth: { admin: { getUserById } } } as never;
}

/** Two savers and one release out two days ago — the shape most of these tests need. */
function releaseClient(overrides: Parameters<typeof makeFanoutClient>[0] = {}) {
  return makeFanoutClient({
    savedArtists: { data: [{ user_id: 'u1' }, { user_id: 'u2' }], error: null },
    artistRow: { data: { name: 'Test Artist', slug: 'test-artist' }, error: null },
    releases: { data: [release('r1', 'Fine Motor Control')], error: null },
    emails: { u1: 'fan1@example.com', u2: 'fan2@example.com' },
    ...overrides,
  });
}

/** An ISO date `offsetDays` from today — negative for the past. Relative, so no clock stubbing. */
function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function release(id: string, title: string, overrides: Partial<ReleaseRow> = {}): ReleaseRow {
  return {
    id,
    title,
    slug: title.toLowerCase().replace(/ /g, '-'),
    release_date: isoDate(-2),
    date_precision: 'day',
    status: 'released',
    created_at: '2026-08-12T00:00:00Z',
    ...overrides,
  };
}

describe('notifySavedArtistsOfNewRelease', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.sendTransactionalEmail.mockResolvedValue({ ok: true, messageId: 'msg_1' });
  });

  // Only one test below pins the clock, and it has to hand it back — otherwise every test after
  // it would judge recency against that date instead of today.
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends nothing when no release is unaccounted for', async () => {
    const client = releaseClient({ releases: { data: [], error: null } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('never repeats a release: the run after an alert has nothing left to claim', async () => {
    const client = releaseClient();

    // One email per saver on the first run, and not one more on the second.
    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
  });

  it('says nothing about a release that came out years ago', async () => {
    const client = releaseClient({
      releases: { data: [release('r1', 'Old Album', { release_date: '2019-04-01' })], error: null },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('counts a release from exactly a week ago as news, and one from the day before as not', async () => {
    const onTheEdge = releaseClient({
      releases: { data: [release('r1', 'Just Inside', { release_date: isoDate(-7) })], error: null },
    });
    await notifySavedArtistsOfNewRelease({ client: onTheEdge, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);

    mocks.sendTransactionalEmail.mockClear();

    const justOutside = releaseClient({
      releases: { data: [release('r2', 'Just Outside', { release_date: isoDate(-8) })], error: null },
    });
    await notifySavedArtistsOfNewRelease({ client: justOutside, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('announces a release that has not come out yet', async () => {
    const client = releaseClient({
      releases: { data: [release('r1', 'Next Month', { release_date: isoDate(30), status: 'announced' })], error: null },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].html).toContain('Next Month');
  });

  it('announces a pre-order that reached us without a date', async () => {
    const client = releaseClient({
      releases: {
        data: [release('r1', 'Pre Order', { release_date: null, date_precision: null, status: 'announced' })],
        error: null,
      },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
    // Nothing is invented about when it lands — we say we don't know.
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].html).toContain('Release date not listed');
  });

  it('leaves an undated release pending, and announces it once a date arrives', async () => {
    const pending = release('r1', 'No Date Yet', { release_date: null, date_precision: null });
    const client = releaseClient({ releases: { data: [pending], error: null } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();

    // A later run's detail pass fills the date in. Because the row was never claimed, it is still
    // there to be judged — an unknown date was not cached as a permanent "not news".
    pending.release_date = isoDate(-1);
    pending.date_precision = 'day';

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });
    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
  });

  it('does nothing when nobody saved the artist', async () => {
    const client = releaseClient({ savedArtists: { data: [], error: null } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('emails every saver about the artist by name, linking to their profile', async () => {
    const client = releaseClient();

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
    const recipients = mocks.sendTransactionalEmail.mock.calls.map(([params]) => params.to);
    expect(recipients).toEqual(['fan1@example.com', 'fan2@example.com']);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].html).toContain('unstream.stream/a/test-artist');
  });

  /**
   * The only test here that asserts on a *formatted* date, and so the only one that pins the
   * clock. Deriving the expected string from the same `Date.now()` as the fixture would make the
   * assertion agree with itself even if the formatter broke, which is the one thing this test is
   * for — so the date stays a literal and the clock moves to meet it.
   *
   * It also has to: this test failed on 2026-08-20 because a fixture dated 2026-08-12 had aged
   * out of the seven-day window in `isNewsworthy`, so no email was sent at all and the failure
   * read as a missing-mock TypeError rather than a stale date. Every other test in this file uses
   * `isoDate` for exactly that reason — reach for that first, and only pin the clock when the
   * rendered date itself is the thing under test.
   *
   * `toFake: ['Date']` leaves setTimeout and promise scheduling real, so the awaits below still
   * resolve on their own.
   */
  it('names the release, its date, and the platforms it can be bought on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-13T12:00:00Z'));

    const client = releaseClient({
      releases: { data: [release('r1', 'Fine Motor Control', { release_date: '2026-08-12' })], error: null },
      releaseSources: {
        // Deliberately lowest-payout-first, to prove the artist-paying-first ordering is applied.
        data: [{ release_id: 'r1', platform: 'discogs' }, { release_id: 'r1', platform: 'bandcamp' }],
        error: null,
      },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.subject).toBe('New release from Test Artist: Fine Motor Control');
    expect(sent.html).toContain('12 August 2026');
    expect(sent.html).toContain('Available on Bandcamp, Discogs');
    expect(sent.html).toContain('unstream.stream/a/test-artist/fine-motor-control');
    expect(sent.text).toContain('12 August 2026 · Available on Bandcamp, Discogs');
  });

  it('still names the releases when the platform lookup fails', async () => {
    const client = releaseClient({ releaseSources: { data: null, error: { message: 'boom' } } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].html).toContain('Fine Motor Control');
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('sends nothing when the read fails, so nothing is announced twice later', async () => {
    const client = releaseClient({ releases: { data: null, error: { message: 'boom' } } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('sends nothing when the claim write fails, rather than announcing unclaimed releases', async () => {
    const client = releaseClient({
      releases: { data: [release('r1', 'Fine Motor Control')], claimError: { message: 'boom' } },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalled();
  });

  it('announces only the releases it won, when a concurrent run claims some first', async () => {
    const client = releaseClient({
      releases: {
        data: [release('mine', 'Mine'), release('theirs', 'Theirs')],
        stolenIds: ['theirs'],
        error: null,
      },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.subject).toBe('New release from Test Artist: Mine');
    expect(sent.html).not.toContain('Theirs');
  });

  it('counts and lists only the newsworthy releases, newest first, capped at five', async () => {
    const client = releaseClient({
      releases: {
        data: [
          release('old', 'Old Album', { release_date: '2019-04-01' }),
          release('undated', 'No Date Yet', { release_date: null, date_precision: null }),
          ...Array.from({ length: 6 }, (_, i) =>
            release(`n${i}`, `Recent ${i}`, { release_date: isoDate(-(i + 1)) }),
          ),
        ],
        error: null,
      },
    });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.subject).toBe('6 new releases from Test Artist');
    expect(sent.html.indexOf('Recent 0')).toBeLessThan(sent.html.indexOf('Recent 1'));
    expect(sent.html).not.toContain('Recent 5');
    expect(sent.html).not.toContain('Old Album');
    expect(sent.html).not.toContain('No Date Yet');
    expect(sent.html).toContain('…and 1 more.');
  });

  it('carries the opt-out footer and a List-Unsubscribe header', async () => {
    const client = releaseClient();

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.html).toContain('https://unstream.stream/settings#notifications');
    expect(sent.html).toContain("You're receiving this because you saved Test Artist on Unstream");
    expect(sent.text).toContain('https://unstream.stream/settings#notifications');
    expect(sent.headers).toEqual({ 'List-Unsubscribe': '<https://unstream.stream/settings#notifications>' });
  });

  it('does not email a saver who turned new-release alerts off', async () => {
    const client = releaseClient({ optedOut: { u1: true } });

    await notifySavedArtistsOfNewRelease({ client, artistId: 'artist-1' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].to).toBe('fan2@example.com');
  });
});

describe('notifySavedArtistsOfNewLinks', () => {
  const linkParams = {
    artistId: 'artist-1',
    artistName: 'Test Artist',
    artistSlug: 'test-artist',
    platforms: ['patreon'],
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.sendTransactionalEmail.mockResolvedValue({ ok: true, messageId: 'msg_1' });
  });

  it('does nothing when no platforms were discovered', async () => {
    const client = makeFanoutClient({ savedArtists: { data: [{ user_id: 'u1' }], error: null } });

    await notifySavedArtistsOfNewLinks({ client, ...linkParams, platforms: [] });

    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('emails every saver, naming the platforms as people know them', async () => {
    const client = makeFanoutClient({
      savedArtists: { data: [{ user_id: 'u1' }, { user_id: 'u2' }], error: null },
      emails: { u1: 'fan1@example.com', u2: 'fan2@example.com' },
    });

    await notifySavedArtistsOfNewLinks({ client, ...linkParams });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(2);
    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.to).toBe('fan1@example.com');
    expect(sent.html).toContain('Patreon');
    expect(sent.html).toContain('https://unstream.stream/settings#notifications');
    expect(sent.headers).toEqual({ 'List-Unsubscribe': '<https://unstream.stream/settings#notifications>' });
  });

  it('excludes the claimant from the saver fanout', async () => {
    const client = makeFanoutClient({
      savedArtists: { data: [{ user_id: 'claimer' }, { user_id: 'fan' }], error: null },
      emails: { claimer: 'claimer@example.com', fan: 'fan@example.com' },
    });

    await notifySavedArtistsOfNewLinks({ client, ...linkParams, excludeUserId: 'claimer' });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].to).toBe('fan@example.com');
  });

  it('does not email a saver who turned new-platform-link alerts off', async () => {
    const client = makeFanoutClient({
      savedArtists: { data: [{ user_id: 'u1' }, { user_id: 'u2' }], error: null },
      emails: { u1: 'fan1@example.com', u2: 'fan2@example.com' },
      optedOut: { u2: true },
    });

    await notifySavedArtistsOfNewLinks({ client, ...linkParams });

    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].to).toBe('fan1@example.com');
  });
});

describe('filterByPreference', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('returns everyone unchanged when the list is empty', async () => {
    const client = makeFanoutClient({});
    expect(await filterByPreference(client, [], 'new_release')).toEqual([]);
  });

  it('drops only the user ids with that column explicitly false', async () => {
    const client = makeFanoutClient({ optedOut: { u1: true } });

    const result = await filterByPreference(client, ['u1', 'u2'], 'new_release');

    expect(result).toEqual(['u2']);
  });

  it('fails open (keeps everyone) when the preference lookup errors', async () => {
    const client = {
      from: () => ({ select: () => ({ in: () => Promise.resolve({ data: null, error: { message: 'boom' } }) }) }),
    } as never;

    const result = await filterByPreference(client, ['u1', 'u2'], 'new_release');

    expect(result).toEqual(['u1', 'u2']);
    expect(mocks.captureException).toHaveBeenCalled();
  });
});

describe('sendTipsApprovedEmail', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  const clientWithUser = (getUserById: () => Promise<unknown>) => {
    const base = fakeClient({ insertResult: { data: { id: 'log-1' }, error: null } });
    return Object.assign(base, { auth: { admin: { getUserById: vi.fn(getUserById) } } });
  };
  const params = { userId: 'owner-1', artistName: 'Kid <Lightbulbs>', slug: 'kid-lightbulbs', referenceId: 'acct_1:2026-10-04T00:00:00Z' };

  it('emails the account owner a link to Manage Tips, once per approval', async () => {
    const client = clientWithUser(() => Promise.resolve({ data: { user: { email: 'artist@example.com' } }, error: null }));
    mocks.sendTransactionalEmail.mockResolvedValue({ ok: true, messageId: 'msg_1' });
    await sendTipsApprovedEmail({ client: client as never, ...params });

    expect(client.auth.admin.getUserById).toHaveBeenCalledWith('owner-1');
    expect(client.insertMock).toHaveBeenCalledWith({ notification_type: 'tips_approved', reference_id: params.referenceId, recipient_email: 'artist@example.com' });
    const [[sent]] = mocks.sendTransactionalEmail.mock.calls;
    expect(sent.to).toBe('artist@example.com');
    expect(sent.subject).toBe('Tips are on for Kid <Lightbulbs>');
    expect(sent.html).toContain('https://unstream.stream/tips/kid-lightbulbs');
    expect(sent.html).toContain('Kid &lt;Lightbulbs&gt;');
    expect(sent.text).toContain('https://unstream.stream/tips/kid-lightbulbs');
  });

  it('never throws, and reports a missing address without logging it', async () => {
    const client = clientWithUser(() => Promise.resolve({ data: { user: null }, error: { message: 'not found' } }));
    await expect(sendTipsApprovedEmail({ client: client as never, ...params })).resolves.toBeUndefined();
    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(mocks.captureMessage).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ level: 'warning' }));

    const throwing = clientWithUser(() => Promise.reject(new Error('auth down')));
    await expect(sendTipsApprovedEmail({ client: throwing as never, ...params })).resolves.toBeUndefined();
  });
});

describe('claimApprovedEmail', () => {
  it('links to the page with ?claimed, which opens the "put it in your bio" card', () => {
    const email = claimApprovedEmail('Kid Lightbulbs', 'kid-lightbulbs', 'verified');
    expect(email.subject).toBe('Your claim of Kid Lightbulbs on Unstream is verified');
    expect(email.html).toContain('href="https://unstream.stream/a/kid-lightbulbs?claimed"');
    expect(email.text).toContain('https://unstream.stream/a/kid-lightbulbs?claimed');
    // The plain page address is there too, for an artist who only wants to copy it.
    expect(email.text).toContain('Your page is live at https://unstream.stream/a/kid-lightbulbs.');
    expect(email.text).toMatch(/put your page in your bio/i);
  });

  it('says "approved" for a reviewed claim', () => {
    const email = claimApprovedEmail('Kid Lightbulbs', 'kid-lightbulbs', 'reviewed and approved');
    expect(email.subject).toBe('Your claim of Kid Lightbulbs on Unstream is approved');
    expect(email.text).toMatch(/^Your claim of Kid Lightbulbs on Unstream has been reviewed and approved\./);
  });

  it('escapes the artist name in the HTML', () => {
    const email = claimApprovedEmail('<b>Evil</b> & Co', 'evil-co', 'verified');
    expect(email.html).toContain('&lt;b&gt;Evil&lt;/b&gt; &amp; Co');
    expect(email.html).not.toContain('<b>Evil</b>');
  });

  it('leaves out the page and the bio ask when there is no slug', () => {
    const email = claimApprovedEmail('Kid Lightbulbs', null, 'reviewed and approved');
    expect(email.html).not.toContain('unstream.stream/a/');
    expect(email.text).not.toMatch(/bio \(/);
  });
});
