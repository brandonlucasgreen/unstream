// The artist's own accent color on the two edge-rendered pages: the release page
// everyone gets and the artist page crawlers get, and their logo on the latter (docs/specs/artist-plan-spec.md, "Step 3").
//
// Loads the real edge functions the way release-page-unavailable.test.ts does: their Deno-only URL
// imports rewritten to local stubs in a temp directory.

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '../../..');
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

type Answer = { data: unknown; error: unknown };
type Handler = (request: Request, context: { next: () => Promise<Response> }) => Promise<Response>;
let releasePage: Handler;
let artistPage: Handler;
let setAnswers: (answers: Record<string, Answer>) => void;
let reads: Array<{ table: string; filters: Record<string, unknown> }>;
const originalProcessEnv = { ...process.env };

beforeAll(async () => {
  const stubDir = mkdtempSync(join(tmpdir(), 'unstream-page-style-'));
  writeFileSync(join(stubDir, 'supabase.ts'), `
let answers: Record<string, any> = {};
export const reads: any[] = [];
export function setAnswers(a: Record<string, any>) { answers = a; reads.length = 0; }
export function createClient() {
  return {
    rpc: (name: string, args: any) => {
      reads.push({ table: name, filters: args });
      return { abortSignal: () => Promise.resolve(answers[name] ?? { data: false, error: null }) };
    },
    from(table: string) {
      const read = { table, filters: {} as Record<string, unknown> };
      reads.push(read);
      const q: any = {
        select: () => q, order: () => q, limit: () => q, ilike: () => q, abortSignal: () => q,
        eq: (column: string, value: unknown) => { read.filters[column] = value; return q; },
        maybeSingle: () => q, single: () => q,
        then: (resolve: any) => resolve(answers[table] ?? { data: null, error: null }),
      };
      return q;
    },
  };
}
`);
  for (const file of ['release-page.ts', 'artist-page-static.ts']) {
    writeFileSync(join(stubDir, file), readFileSync(join(REPO_ROOT, 'api/edge', file), 'utf8')
      .replace('https://esm.sh/@supabase/supabase-js@2', join(stubDir, 'supabase.ts'))
      .replace(/"\.\.\/shared\//g, `"${join(REPO_ROOT, 'api/shared')}/`));
  }
  process.env.SUPABASE_URL = 'https://stub.supabase.co';
  process.env.SUPABASE_SERVICE_KEY = 'stub';
  process.env.STRIPE_SECRET_KEY = 'sk_test_stub';
  process.env.ADMIN_EMAIL = 'admin@example.com';
  ({ setAnswers, reads } = await import(join(stubDir, 'supabase.ts')));
  ({ default: releasePage } = await import(join(stubDir, 'release-page.ts')));
  ({ default: artistPage } = await import(join(stubDir, 'artist-page-static.ts')));
});

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterAll(() => { process.env = originalProcessEnv; });

const row = (data: unknown): Answer => ({ data, error: null });
const look = row({ accent_color: 'teal', logo_url: 'https://assets.example/logo.png?a=1&b=2', logo_key: 'logo/a.png', logo_width: 600, logo_height: 200 });
const base = {
  artists: row({ id: 'artist-1', slug: 'the-band', name: 'The Band', image_url: null, match_confidence: 'claimed' }),
  artist_profiles: row({ verified_at: '2026-06-01T00:00:00Z', user_id: null, bio: null }),
};
const releaseBase = {
  ...base,
  releases: row({
    id: 'release-1', title: 'Record', release_type: 'album', release_date: null, date_precision: 'unknown',
    status: 'released', artwork_url: null, release_sources: [],
  }),
};

const next = () => Promise.resolve(new Response('shell'));
async function release(answers: Record<string, Answer>) {
  setAnswers({ ...releaseBase, ...answers });
  return releasePage(new Request('https://unstream.stream/a/the-band/record'), { next });
}
// A new address each time: finished crawler renders are remembered per path.
let visit = 0;
async function artist(answers: Record<string, Answer>) {
  setAnswers({ ...base, ...answers });
  return artistPage(new Request(`https://unstream.stream/a/the-band-${visit++}`, { headers: { 'User-Agent': GOOGLEBOT } }), { next });
}

describe.each([['release page', release], ['artist page for crawlers', artist]] as const)('the %s', (_name, render) => {
  it("draws the artist's color while they're on the plan", async () => {
    const html = await (await render({ artist_page_style: look, artist_plan_subscriptions: row({ status: 'active' }) })).text();
    expect(html).toContain('.artist-style{--color-accent-primary:#45d1c5');
    // On the artist's part of the page, which starts after Unstream's header.
    expect(html).toContain('<div class="page-content artist-style">');
    expect(html.indexOf('</header>')).toBeLessThan(html.indexOf('page-content artist-style'));
    // Test-mode subscriptions count only under a test key.
    expect(reads.find(r => r.table === 'artist_plan_subscriptions')!.filters).toEqual({ artist_id: 'artist-1', livemode: false });
  });

  it('goes back to the default when the plan ends, with the choice still saved', async () => {
    const html = await (await render({ artist_page_style: look, artist_plan_subscriptions: row({ status: 'canceled' }) })).text();
    expect(html).toContain('The Band');
    expect(html).not.toContain('.artist-style{');
    expect(html).not.toContain('logo.png');
  });

  it("draws it for free on the admin's own artist", async () => {
    const html = await (await render({ artist_page_style: look, artist_owned_by_email: row(true) })).text();
    expect(html).toContain('.artist-style{--color-accent-primary:#45d1c5');
    expect(reads.find(r => r.table === 'artist_owned_by_email')!.filters).toEqual({ p_artist_id: 'artist-1', p_email: 'admin@example.com' });
  });

  it('draws the default, and never checks the plan, for an artist who picked nothing', async () => {
    const html = await (await render({})).text();
    expect(html).not.toContain('.artist-style{');
    expect(reads.some(r => r.table === 'artist_plan_subscriptions')).toBe(false);
  });

  it('still draws the page when the style can\'t be read', async () => {
    const response = await render({ artist_page_style: { data: null, error: { message: 'timeout' } } });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('.artist-style{');
  });
});

it("puts the logo in the crawler page's heading, still named after the artist", async () => {
  const onPlan = { artist_page_style: look, artist_plan_subscriptions: row({ status: 'active' }) };
  const html = await (await artist(onPlan)).text();
  expect(html).toMatch(/<h1[^>]*><img src="https:\/\/assets\.example\/logo\.png\?a=1&amp;b=2" alt="The Band" width="600" height="200"[^>]*><\/h1>/);
  // The release page's heading is the release; the artist stays a link in text.
  expect(await (await release(onPlan)).text()).not.toContain('logo.png');
});

it('a release page whose style read failed is not cached for an hour', async () => {
  expect((await release({ artist_page_style: look, artist_plan_subscriptions: { data: null, error: { message: 'timeout' } } })).headers.get('CDN-Cache-Control')).toBe('no-store');
  expect((await release({})).headers.get('CDN-Cache-Control')).toContain('s-maxage=3600');
});
