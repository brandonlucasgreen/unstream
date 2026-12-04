import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

const mocks = vi.hoisted(() => ({
  db: null as FakeDb | null,
  onPlan: new Set<string>(),
  send: vi.fn(async (_p: { to: string; html: string; headers?: Record<string, string> }) => ({ ok: true })),
}));

vi.mock('../db', () => ({ getClient: () => mocks.db?.client }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../ratelimit', () => ({ checkRateLimit: async () => ({ limited: false }), getClientIp: () => '203.0.113.7' }));
vi.mock('../artist-plan-db', () => ({ hasArtistPlan: vi.fn(async (_c: unknown, id: string) => mocks.onPlan.has(id)) }));
vi.mock('../../lib/resend', () => ({ sendTransactionalEmail: mocks.send }));

const { handler: signup } = await import('../fan-list-signup');
const { handler: confirm } = await import('../fan-list-confirm');
const { handler: unsubscribe } = await import('../fan-list-unsubscribe');

type Res = { statusCode: number; body: string };
const post = (h: typeof signup, body: unknown) =>
  h({ httpMethod: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } as never) as Promise<Res>;
const member = () => mocks.db!.tables.fan_list_members[0];

/** The tokens in the newest confirmation email, which is the only place they exist. */
function tokensFromLastEmail() {
  const { html } = mocks.send.mock.calls.at(-1)![0];
  const confirmToken = /fan-list\/confirm\?token=([A-Za-z0-9_-]{43})/.exec(html)?.[1];
  const leaveToken = /fan-list\/leave\?token=([A-Za-z0-9_-]{43})/.exec(html)?.[1];
  return { confirmToken, leaveToken };
}

beforeEach(() => {
  mocks.db = createFakeDb();
  mocks.db.unique.fan_list_members = [['artist_id', 'email']];
  mocks.db.tables.artists = [{ id: 'artist-1', slug: 'the-band', name: 'The Band' }];
  mocks.onPlan = new Set(['artist-1']);
  mocks.send.mockClear();
});

describe('fan list', () => {
  it('joins, confirms and leaves with the emailed tokens', async () => {
    expect((await post(signup, { slug: 'the-band', email: ' Fan@Example.com ' })).statusCode).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].to).toBe('fan@example.com');
    expect(mocks.send.mock.calls[0][0].headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(member()).toMatchObject({ email: 'fan@example.com', status: 'pending', source: 'artist_page' });

    const { confirmToken, leaveToken } = tokensFromLastEmail();
    expect(confirmToken).toBeDefined();
    // The table keeps hashes, never the tokens themselves.
    expect(JSON.stringify(member())).not.toContain(confirmToken!);
    member().artists = { name: 'The Band', slug: 'the-band' };

    const confirmed = await post(confirm, { token: confirmToken });
    expect(confirmed.statusCode).toBe(200);
    expect(JSON.parse(confirmed.body)).toMatchObject({ artistName: 'The Band', slug: 'the-band' });
    expect(member().status).toBe('confirmed');
    expect((await post(confirm, { token: confirmToken })).statusCode).toBe(404);

    const left = await post(unsubscribe, { token: leaveToken });
    expect(left.statusCode).toBe(200);
    expect(member().status).toBe('unsubscribed');
    // Leaving twice answers the same.
    expect((await post(unsubscribe, { token: leaveToken })).statusCode).toBe(200);
  });

  it('answers the same for an address already on the list, and sends it nothing', async () => {
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    member().status = 'confirmed';
    mocks.send.mockClear();
    const res = await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('sends a pending address at most one email per ten minutes', async () => {
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('lets an address that left join again only by confirming again', async () => {
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    Object.assign(member(), { status: 'unsubscribed', confirm_sent_at: null });
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    expect(member().status).toBe('pending');
    expect(mocks.send).toHaveBeenCalledTimes(2);
  });

  it('refuses sign-ups and confirmations once the plan has ended', async () => {
    await post(signup, { slug: 'the-band', email: 'fan@example.com' });
    const { confirmToken } = tokensFromLastEmail();
    member().artists = { name: 'The Band', slug: 'the-band' };
    mocks.onPlan.clear();
    expect((await post(signup, { slug: 'the-band', email: 'other@example.com' })).statusCode).toBe(409);
    expect((await post(confirm, { token: confirmToken })).statusCode).toBe(409);
    expect(member().status).toBe('pending');
  });

  it('rejects a bad address or token', async () => {
    expect((await post(signup, { slug: 'the-band', email: 'nope' })).statusCode).toBe(400);
    expect((await post(confirm, { token: 'short' })).statusCode).toBe(400);
  });
});
