// bandcamp-friday-artist-email: the one-off Bandcamp Friday email. What's protected here:
//
//  1. Nothing sends by accident: the secret is required, a request without mode=send is a dry
//     run, the workflow has no schedule and defaults to a dry run, and sends stop once Bandcamp
//     Friday has begun.
//  2. Only verified claims count. An unfinished claim's page isn't public, so it is never mailed
//     or listed.
//  3. One email per account, listing each of its verified pages, and never a second one.
//  4. The opt-out is New Unstream features and tips, with the List-Unsubscribe header.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SECRET = 'test-internal-secret';
const originalEnv = { ...process.env };

const mocks = vi.hoisted(() => ({
  getClient: vi.fn(),
  sendNotificationOnce: vi.fn(),
  filterByPreference: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
  sendTransactionalEmail: vi.fn(),
}));

vi.mock('../db', () => ({ getClient: mocks.getClient }));
vi.mock('../notifications', async importOriginal => {
  const actual = await importOriginal<typeof import('../notifications')>();
  return {
    ...actual,
    sendNotificationOnce: mocks.sendNotificationOnce,
    filterByPreference: mocks.filterByPreference,
  };
});
vi.mock('../../lib/resend', () => ({ sendTransactionalEmail: mocks.sendTransactionalEmail }));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureMessage: mocks.captureMessage, captureException: mocks.captureException },
}));

const { handler, renderEmail, groupByOwner, NOTIFICATION_TYPE, SUBJECT, TEST_SUBJECT_PREFIX } = await import('../bandcamp-friday-artist-email');
const { SUBSCRIPTION_EMAIL_HEADERS } = await import('../notifications');

const BEFORE_FRIDAY = new Date('2026-11-30T15:00:00Z');

function post(query: Record<string, string> = {}, headers: Record<string, string | undefined> = { authorization: `Bearer ${SECRET}` }) {
  return handler({ httpMethod: 'POST', headers, queryStringParameters: query });
}

function profile(userId: string, name: string, slug: string, email = `${userId}@example.com`) {
  return { user_id: userId, email, artists: { name, slug } };
}

/**
 * artist_profiles: select().not() resolves to the profiles; the not() arguments are recorded.
 * email_log: select().eq() resolves to the logged rows.
 */
function makeClient(opts: {
  profiles: unknown[];
  logged?: { reference_id: string; status: string }[];
  accountEmails?: Record<string, string>;
}) {
  const notCalls: unknown[][] = [];
  const client = {
    from: vi.fn((table: string) => {
      if (table === 'artist_profiles') {
        return {
          select: () => ({
            not: (...args: unknown[]) => {
              notCalls.push(args);
              return Promise.resolve({ data: opts.profiles, error: null });
            },
          }),
        };
      }
      if (table === 'email_log') {
        return { select: () => ({ eq: () => Promise.resolve({ data: opts.logged ?? [], error: null }) }) };
      }
      throw new Error(`unexpected table ${table}`);
    }),
    auth: {
      admin: {
        getUserById: vi.fn((id: string) =>
          Promise.resolve({ data: { user: opts.accountEmails?.[id] ? { email: opts.accountEmails[id] } : null }, error: null }),
        ),
      },
    },
  };
  return { client, notCalls };
}

function body(r: { body: string }) {
  return JSON.parse(r.body);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(BEFORE_FRIDAY);
  process.env.INTERNAL_FUNCTION_SECRET = SECRET;
  mocks.filterByPreference.mockImplementation((_client, userIds) => Promise.resolve(userIds));
  mocks.sendNotificationOnce.mockResolvedValue(undefined);
  mocks.sendTransactionalEmail.mockResolvedValue({ ok: true, messageId: 'm1' });
});

afterEach(() => {
  vi.useRealTimers();
  process.env = { ...originalEnv };
});

describe('nothing sends by accident', () => {
  it('refuses a request without the internal secret', async () => {
    const r = await post({ mode: 'send' }, {});
    expect(r.statusCode).toBe(401);
    expect(mocks.getClient).not.toHaveBeenCalled();
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
  });

  it('is a dry run unless the request says mode=send', async () => {
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha'), profile('u2', 'Beta', 'beta')] });
    mocks.getClient.mockReturnValue(client);

    const r = await post();
    expect(r.statusCode).toBe(200);
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
    expect(body(r)).toMatchObject({ mode: 'dry-run', audience: 2, remainingBefore: 2 });
  });

  it('refuses to send once Bandcamp Friday has started, but still answers a dry run', async () => {
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha')] });
    mocks.getClient.mockReturnValue(client);
    vi.setSystemTime(new Date('2026-12-04T08:00:00Z'));

    expect((await post({ mode: 'send' })).statusCode).toBe(409);
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
    expect((await post()).statusCode).toBe(200);
  });

  it('has a workflow that runs by hand only and defaults to a dry run', () => {
    const workflow = readFileSync(join(__dirname, '../../../.github/workflows/bandcamp-friday-artist-email.yml'), 'utf8');
    expect(workflow).not.toMatch(/^\s*schedule:/m);
    expect(workflow).not.toMatch(/^\s*(push|pull_request):/m);
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).toMatch(/default: dry-run/);
  });
});

describe('who gets it', () => {
  it('reads verified claims only', async () => {
    const { client, notCalls } = makeClient({ profiles: [] });
    mocks.getClient.mockReturnValue(client);
    await post();
    expect(notCalls).toEqual([['verified_at', 'is', null]]);
  });

  it('leaves out accounts that turned New Unstream features and tips off', async () => {
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha'), profile('u2', 'Beta', 'beta')] });
    mocks.getClient.mockReturnValue(client);
    mocks.filterByPreference.mockResolvedValue(['u2']);

    const r = await post({ mode: 'send' });
    expect(body(r)).toMatchObject({ optedOut: 1, audience: 1, attempted: 1 });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotificationOnce.mock.calls[0][0].referenceId).toBe('u2');
    expect(mocks.filterByPreference.mock.calls[0][2]).toBe('features_and_tips');
  });

  it('sends one email per account, listing each of its pages', async () => {
    const { client } = makeClient({
      profiles: [profile('u1', 'Zeta', 'zeta'), profile('u1', 'Alpha', 'alpha')],
    });
    mocks.getClient.mockReturnValue(client);

    await post({ mode: 'send' });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    const sent = mocks.sendNotificationOnce.mock.calls[0][0];
    expect(sent.text).toContain('Your pages:\nAlpha: https://unstream.stream/a/alpha\nZeta: https://unstream.stream/a/zeta');
  });

  it('skips anyone email_log already lists, whatever the status', async () => {
    const { client } = makeClient({
      profiles: [profile('u1', 'Alpha', 'alpha'), profile('u2', 'Beta', 'beta'), profile('u3', 'Gamma', 'gamma')],
      logged: [{ reference_id: 'u1', status: 'sent' }, { reference_id: 'u2', status: 'failed' }],
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send' });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotificationOnce.mock.calls[0][0].referenceId).toBe('u3');
    expect(body(r)).toMatchObject({ remainingBefore: 1, remainingAfter: 0, alreadyLogged: { sent: 1, failed: 1 } });
  });

  it('uses the account address when the profile holds none', async () => {
    const { client } = makeClient({
      profiles: [profile('u1', 'Alpha', 'alpha', '')],
      accountEmails: { u1: 'account@example.com' },
    });
    mocks.getClient.mockReturnValue(client);

    await post({ mode: 'send' });
    expect(mocks.sendNotificationOnce.mock.calls[0][0].recipientEmail).toBe('account@example.com');
  });

  it('sends no more than the batch asks for', async () => {
    const { client } = makeClient({
      profiles: [profile('u1', 'Alpha', 'alpha'), profile('u2', 'Beta', 'beta'), profile('u3', 'Gamma', 'gamma')],
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'send', batch: '1' });
    expect(mocks.sendNotificationOnce).toHaveBeenCalledTimes(1);
    expect(body(r)).toMatchObject({ attempted: 1, remainingAfter: 2 });
  });
});

describe('the email', () => {
  it('is keyed per account, sent from support@ with the opt-out header', async () => {
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha')] });
    mocks.getClient.mockReturnValue(client);

    await post({ mode: 'send' });
    const sent = mocks.sendNotificationOnce.mock.calls[0][0];
    expect(sent).toMatchObject({
      notificationType: NOTIFICATION_TYPE,
      referenceId: 'u1',
      recipientEmail: 'u1@example.com',
      subject: SUBJECT,
      headers: SUBSCRIPTION_EMAIL_HEADERS,
      replyTo: 'support@unstream.stream',
    });
    expect(sent.from).toContain('support@unstream.stream');
  });

  it('reads as Brandon wrote it, ending with the settings line', () => {
    const { subject, text } = renderEmail([{ name: 'Alpha', slug: 'alpha' }]);
    expect(subject).toBe('One line for your listeners before Bandcamp Friday');
    expect(text).toBe(
      'Hi,\n\n' +
        "Bandcamp Friday is this Friday, December 4, the last one of the year. Bandcamp waives its share that day, so it's a great day to turn a listener into a buyer.\n\n" +
        'Unstream exists to help listeners put more money into the hands of more artists like you. If you post one line this week on your socials or newsletter, and include a link to your Unstream page, your listeners get a one-click route from streaming to buying or supporting, on Bandcamp or otherwise.\n\n' +
        'Your page: https://unstream.stream/a/alpha\n\n' +
        'Cheers, and happy music making!\n\n' +
        'Brandon\n\n' +
        "—\nYou're getting this because New Unstream features and tips is on. Change that in your notification settings: https://unstream.stream/settings#notifications",
    );
  });

  it('escapes artist names in the HTML', () => {
    const { html } = renderEmail([
      { name: '<b>Alpha</b>', slug: 'alpha' },
      { name: 'Beta', slug: 'beta' },
    ]);
    expect(html).toContain('&lt;b&gt;Alpha&lt;/b&gt;');
    expect(html).not.toContain('<b>Alpha</b>');
  });

  it('drops a profile whose artist row has no slug', () => {
    expect(groupByOwner([{ user_id: 'u1', email: 'a@example.com', artists: null }])).toEqual([]);
  });
});

describe('a test send', () => {
  const ADMIN = 'admin@example.com';

  it('sends one copy to ADMIN_EMAIL with its own pages, and logs nothing', async () => {
    process.env.ADMIN_EMAIL = ADMIN;
    const { client } = makeClient({
      profiles: [profile('u1', 'Alpha', 'alpha'), profile('admin', 'Mine', 'mine', 'Admin@Example.com')],
    });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'test' });
    expect(r.statusCode).toBe(200);
    expect(body(r)).toMatchObject({ mode: 'test', sent: true, pages: 1, usedSamplePage: false });
    expect(mocks.sendTransactionalEmail).toHaveBeenCalledTimes(1);
    const sent = mocks.sendTransactionalEmail.mock.calls[0][0];
    expect(sent.to).toBe(ADMIN);
    expect(sent.subject).toBe(TEST_SUBJECT_PREFIX + SUBJECT);
    expect(sent.text).toBe(renderEmail([{ name: 'Mine', slug: 'mine' }]).text);
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
    expect(client.from).not.toHaveBeenCalledWith('email_log');
  });

  it('uses the sample page when the admin account has no verified page', async () => {
    process.env.ADMIN_EMAIL = ADMIN;
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha')] });
    mocks.getClient.mockReturnValue(client);

    const r = await post({ mode: 'test' });
    expect(body(r)).toMatchObject({ usedSamplePage: true });
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].to).toBe(ADMIN);
    expect(mocks.sendTransactionalEmail.mock.calls[0][0].text).toContain('https://unstream.stream/a/kid-lightbulbs');
  });

  it('sends nothing when ADMIN_EMAIL is not set', async () => {
    delete process.env.ADMIN_EMAIL;
    const { client } = makeClient({ profiles: [profile('u1', 'Alpha', 'alpha')] });
    mocks.getClient.mockReturnValue(client);

    expect((await post({ mode: 'test' })).statusCode).toBe(500);
    expect(mocks.sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('is offered by the workflow, which still defaults to a dry run', () => {
    const workflow = readFileSync(join(__dirname, '../../../.github/workflows/bandcamp-friday-artist-email.yml'), 'utf8');
    expect(workflow).toMatch(/- test/);
    expect(workflow).toMatch(/mode=test/);
    expect(workflow).toMatch(/default: dry-run/);
  });
});
