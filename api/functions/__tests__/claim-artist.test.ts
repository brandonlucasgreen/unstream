import { describe, it, expect, vi, beforeEach } from 'vitest';

// The claim flow end to end against an in-memory database. The case this pins: a link-back on a
// website we don't already hold for the artist must not verify the claim or touch their links;
// it files a manual-review request instead. Before, any page naming the artist and linking
// back verified instantly and replaced the artist's Bandcamp/Patreon/Ko-fi links. Every request
// filed for review also pushes to the admin's phone, once, so it doesn't wait to be noticed.

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  safeFetch: vi.fn(),
  sendNotificationOnce: vi.fn(),
  notifySavedArtistsOfNewLinks: vi.fn(() => Promise.resolve()),
  sendAdminPush: vi.fn(),
  captureMessage: vi.fn(),
  user: { id: 'user-1', email: 'claimant@example.com' } as { id: string; email: string; factors?: { status: string }[] },
}));

/** Just enough of the PostgREST query builder for claim-artist.ts. */
function fakeClient() {
  return {
    from(table: string) {
      const rows = (mocks.tables[table] ??= []);
      const filters: [string, unknown][] = [];
      let op: 'select' | 'update' | 'insert' | 'upsert' = 'select';
      let payload: Row = {};
      let conflictKeys: string[] = [];
      const matching = () => rows.filter(r => filters.every(([k, v]) => r[k] === v));
      const run = () => {
        if (op === 'insert') {
          rows.push({ id: `id-${rows.length + 1}`, ...payload });
        } else if (op === 'update') {
          // The rows are picked before they change: an update guarded on a column it also
          // sets (verified_at IS NULL) would otherwise match nothing once applied.
          const updated = matching();
          for (const r of updated) Object.assign(r, payload);
          return { data: updated, error: null };
        } else if (op === 'upsert') {
          const existing = rows.find(r => conflictKeys.every(k => r[k] === payload[k]));
          if (existing) Object.assign(existing, payload);
          else rows.push({ id: `id-${rows.length + 1}`, ...payload });
        }
        return { data: op === 'select' ? matching() : null, error: null };
      };
      const builder = {
        select: () => builder,
        eq: (k: string, v: unknown) => (filters.push([k, v]), builder),
        is: (k: string, v: unknown) => (filters.push([k, v]), builder),
        update: (p: Row) => ((op = 'update'), (payload = p), builder),
        insert: (p: Row) => ((op = 'insert'), (payload = p), Promise.resolve(run())),
        upsert: (p: Row, opts?: { onConflict?: string }) => {
          op = 'upsert';
          payload = p;
          conflictKeys = (opts?.onConflict ?? 'id').split(',');
          return Promise.resolve(run());
        },
        single: () => {
          const found = matching();
          return Promise.resolve({ data: found[0] ?? null, error: found[0] ? null : { code: 'PGRST116' } });
        },
        maybeSingle: () => Promise.resolve({ data: matching()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return builder;
    },
  };
}

vi.mock('../db', () => ({ getClient: () => fakeClient() }));
vi.mock('../safe-fetch', () => ({ safeFetch: mocks.safeFetch }));
vi.mock('../ratelimit', () => ({
  checkRateLimit: () => Promise.resolve({ limited: false }),
  getClientIp: () => '127.0.0.1',
}));
// The senders are stubbed; claimApprovedEmail stays real, so the approval email is the one sent.
vi.mock('../notifications', async importOriginal => ({
  ...(await importOriginal<typeof import('../notifications')>()),
  sendNotificationOnce: mocks.sendNotificationOnce,
  notifySavedArtistsOfNewLinks: mocks.notifySavedArtistsOfNewLinks,
}));
vi.mock('../admin-push', () => ({ sendAdminPush: mocks.sendAdminPush }));
vi.mock('../../lib/sentry', () => ({ withSentry: (handler: unknown) => handler, Sentry: { captureMessage: mocks.captureMessage, captureException: vi.fn() } }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: { getUser: () => Promise.resolve({ data: { user: mocks.user }, error: null }) },
  }),
}));

import { handler } from '../claim-artist';
import { answered } from './answered';

const ARTIST = { id: 'artist-1', name: 'Kid Lightbulbs', slug: 'kid-lightbulbs', image_url: null };

function post(body: Row) {
  return answered(handler({
    httpMethod: 'POST',
    headers: { authorization: 'Bearer token' },
    body: JSON.stringify(body),
  }));
}

/** A page naming the artist, linking back, and offering a Bandcamp link. */
function sitePage(bandcampUrl: string) {
  return new Response(
    `<html><title>Kid Lightbulbs</title><body>
      <a href="https://unstream.stream/a/kid-lightbulbs">Unstream</a>
      <a href="${bandcampUrl}">Bandcamp</a>
    </body></html>`,
    { status: 200 }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  mocks.user = { id: 'user-1', email: 'claimant@example.com' };
  mocks.sendAdminPush.mockResolvedValue(true);
  mocks.tables = {
    artists: [{ ...ARTIST }],
    artist_links: [
      { artist_id: ARTIST.id, platform: 'officialsite', url: 'https://kidlightbulbs.com/', source: 'auto' },
      { artist_id: ARTIST.id, platform: 'bandcamp', url: 'https://kidlightbulbs.bandcamp.com/', source: 'auto' },
    ],
    artist_profiles: [],
    verification_requests: [],
  };
});

describe('claim-artist verify', () => {
  it('verifies instantly on the official site we already hold', async () => {
    mocks.safeFetch.mockResolvedValue(sitePage('https://kidlightbulbs.bandcamp.com/'));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://www.kidlightbulbs.com/' });

    const res = await post({ action: 'verify', slug: ARTIST.slug });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).verified).toBe(true);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeTruthy();
    expect(mocks.tables.verification_requests).toHaveLength(0);
    expect(mocks.sendAdminPush).not.toHaveBeenCalled();
    // The approval email sends the artist to the "put it in your bio" card.
    const approval = mocks.sendNotificationOnce.mock.calls
      .map(([params]) => params as { notificationType: string; text: string })
      .find(params => params.notificationType === 'claim_approved_auto');
    expect(approval?.text).toContain(`https://unstream.stream/a/${ARTIST.slug}?claimed`);
  });

  it('queues a site we hold nothing for, leaving the profile and links untouched', async () => {
    mocks.safeFetch.mockResolvedValue(sitePage('https://impostor.bandcamp.com/'));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kid-lightbulbs.pages.dev/' });

    const res = await post({ action: 'verify', slug: ARTIST.slug });
    const body = JSON.parse(res.body);

    expect(res.statusCode).toBe(200);
    expect(body.verified).toBe(false);
    expect(body.pendingReview).toBe(true);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeNull();
    expect(mocks.tables.artist_links.find(l => l.platform === 'bandcamp')?.url).toBe(
      'https://kidlightbulbs.bandcamp.com/'
    );
    expect(mocks.tables.verification_requests).toHaveLength(1);
    expect(mocks.tables.verification_requests[0]).toMatchObject({
      artist_id: ARTIST.id,
      user_id: 'user-1',
      status: 'pending',
    });
    expect(mocks.sendNotificationOnce).not.toHaveBeenCalled();
    expect(mocks.notifySavedArtistsOfNewLinks).not.toHaveBeenCalled();
    expect(mocks.sendAdminPush).toHaveBeenCalledTimes(1);
    expect(mocks.sendAdminPush.mock.calls[0][0]).toMatchObject({
      title: 'Claim to review: Kid Lightbulbs',
      url: 'https://unstream.stream/admin/verify',
    });
    expect(mocks.sendAdminPush.mock.calls[0][0].message).toContain('kid-lightbulbs.pages.dev');
  });

  it('files one review request however many times verify is pressed', async () => {
    mocks.safeFetch.mockImplementation(async () => sitePage('https://impostor.bandcamp.com/'));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kid-lightbulbs.pages.dev/' });

    await post({ action: 'verify', slug: ARTIST.slug });
    await post({ action: 'verify', slug: ARTIST.slug });

    expect(mocks.tables.verification_requests).toHaveLength(1);
    expect(mocks.sendAdminPush).toHaveBeenCalledTimes(1);
  });
});

// A site we hold for the artist is not enough on its own: the link-back on it has to be
// something only the site's owner could have put there. Each of these verified instantly until
// the 2026-12-03 audit, on the artist's real site, with no control over it.
describe('claim-artist verify: a link-back anyone could have planted', () => {
  it('queues a search page that prints the address back as text', async () => {
    mocks.safeFetch.mockResolvedValue(new Response(
      `<html><title>Kid Lightbulbs</title><body>
        <p>No results for "unstream.stream/a/kid-lightbulbs"</p>
      </body></html>`,
      { status: 200 },
    ));
    await post({
      action: 'start',
      slug: ARTIST.slug,
      websiteUrl: 'https://kidlightbulbs.com/?s=unstream.stream/a/kid-lightbulbs',
    });

    const res = await post({ action: 'verify', slug: ARTIST.slug });
    const body = JSON.parse(res.body);

    expect(body.verified).toBe(false);
    expect(body.pendingReview).toBe(true);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeNull();
    expect(mocks.tables.verification_requests).toHaveLength(1);
    expect(mocks.sendAdminPush).toHaveBeenCalledTimes(1);
  });

  it('queues the address as plain text on a page with no query string (a fan review)', async () => {
    mocks.safeFetch.mockResolvedValue(new Response(
      `<html><title>Kid Lightbulbs</title><body>
        <div class="review">great record, see unstream.stream/a/kid-lightbulbs</div>
      </body></html>`,
      { status: 200 },
    ));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kidlightbulbs.bandcamp.com/album/x' });

    const res = await post({ action: 'verify', slug: ARTIST.slug });

    expect(JSON.parse(res.body).pendingReview).toBe(true);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeNull();
  });

  it('queues a real link when the address carries a query string', async () => {
    mocks.safeFetch.mockResolvedValue(sitePage('https://kidlightbulbs.bandcamp.com/'));
    await post({
      action: 'start',
      slug: ARTIST.slug,
      websiteUrl: 'https://kidlightbulbs.com/go?next=https://unstream.stream/a/kid-lightbulbs',
    });

    const res = await post({ action: 'verify', slug: ARTIST.slug });

    expect(JSON.parse(res.body).pendingReview).toBe(true);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeNull();
  });

  it('does not count a link to a look-alike host or to another artist page', async () => {
    mocks.safeFetch.mockResolvedValue(new Response(
      `<html><title>Kid Lightbulbs</title><body>
        <a href="https://unstream.stream.evil.example/a/kid-lightbulbs">x</a>
        <a href="https://unstream.stream/a/kid-lightbulbs-tribute">y</a>
        <a href="https://evil.example/unstream.stream/a/kid-lightbulbsX">z</a>
      </body></html>`,
      { status: 200 },
    ));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kidlightbulbs.com/' });

    const res = await post({ action: 'verify', slug: ARTIST.slug });

    // The third href contains the address as text, so it is a weak link-back, not a missing one.
    expect(JSON.parse(res.body).verified).toBe(false);
    expect(mocks.tables.artist_profiles[0].verified_at).toBeNull();
  });
});

describe('claim-artist start: a claim under review', () => {
  it("won't swap the website a reviewer is about to look at", async () => {
    mocks.safeFetch.mockResolvedValue(sitePage('https://impostor.bandcamp.com/'));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kid-lightbulbs.pages.dev/' });
    await post({ action: 'verify', slug: ARTIST.slug });
    expect(mocks.tables.verification_requests).toHaveLength(1);

    const res = await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kidlightbulbs.com/' });

    expect(res.statusCode).toBe(409);
    expect(mocks.tables.artist_profiles[0].website_url).toBe('https://kid-lightbulbs.pages.dev/');
  });

  it('still lets the claimant retry with the same website', async () => {
    mocks.safeFetch.mockResolvedValue(sitePage('https://impostor.bandcamp.com/'));
    await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kid-lightbulbs.pages.dev/' });
    await post({ action: 'verify', slug: ARTIST.slug });

    const res = await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kid-lightbulbs.pages.dev/' });

    expect(res.statusCode).toBe(200);
  });
});

describe('claim-artist request-manual-review', () => {
  it('files the request and pushes it to the admin', async () => {
    const res = await post({ action: 'request-manual-review', slug: ARTIST.slug, message: 'I run this band.' });

    expect(res.statusCode).toBe(200);
    expect(mocks.tables.verification_requests).toHaveLength(1);
    expect(mocks.sendAdminPush).toHaveBeenCalledTimes(1);
    expect(mocks.sendAdminPush.mock.calls[0][0]).toMatchObject({
      title: 'Claim to review: Kid Lightbulbs',
      url: 'https://unstream.stream/admin/verify',
    });
    // The claimant's note and email stay in /admin/verify, not in the push.
    expect(JSON.stringify(mocks.sendAdminPush.mock.calls[0][0])).not.toMatch(/I run this band|claimant@/);
  });

  it('still files the request when the push fails, and reports the failure', async () => {
    mocks.sendAdminPush.mockResolvedValue(false);

    const res = await post({ action: 'request-manual-review', slug: ARTIST.slug, message: 'I run this band.' });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).submitted).toBe(true);
    expect(mocks.tables.verification_requests).toHaveLength(1);
    expect(mocks.captureMessage).toHaveBeenCalledWith('Claim review push failed', expect.anything());
  });
});

describe('claim-artist start', () => {
  it("won't overwrite someone else's recent claim in progress", async () => {
    mocks.tables.artist_profiles.push({
      id: 'p-1',
      artist_id: ARTIST.id,
      user_id: 'someone-else',
      verified_at: null,
      updated_at: new Date().toISOString(),
    });

    const res = await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kidlightbulbs.com/' });

    expect(res.statusCode).toBe(409);
    expect(mocks.tables.artist_profiles[0].user_id).toBe('someone-else');
  });

  it('takes over a claim abandoned for more than a week', async () => {
    mocks.tables.artist_profiles.push({
      id: 'p-1',
      artist_id: ARTIST.id,
      user_id: 'someone-else',
      verified_at: null,
      updated_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const res = await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://kidlightbulbs.com/' });

    expect(res.statusCode).toBe(200);
    expect(mocks.tables.artist_profiles[0].user_id).toBe('user-1');
  });

  it("stores the signed-in account's email, not one from the request body", async () => {
    await post({
      action: 'start',
      slug: ARTIST.slug,
      websiteUrl: 'https://kidlightbulbs.com/',
      email: 'victim@example.com',
    });

    expect(mocks.tables.artist_profiles[0].email).toBe('claimant@example.com');
  });
});

describe('claim-artist and two-step verification', () => {
  // Claiming binds an artist to the account, so it is refused for a session that signed in with a
  // password alone on an account that has an authenticator app, like every other artist endpoint.
  it('refuses a session that still owes its second step', async () => {
    mocks.user = { id: 'user-1', email: 'claimant@example.com', factors: [{ status: 'verified' }] };

    const res = await post({ action: 'start', slug: ARTIST.slug, websiteUrl: 'https://www.kidlightbulbs.com/' });

    expect(res.statusCode).toBe(401);
    expect(mocks.tables.artist_profiles).toHaveLength(0);
  });
});
