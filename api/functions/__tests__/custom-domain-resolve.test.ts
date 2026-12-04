import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './fake-supabase';

const mocks = vi.hoisted(() => ({ db: null as FakeDb | null, onPlan: new Set<string>() }));

vi.mock('../db', () => ({ getClient: () => mocks.db?.client }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../artist-plan-db', () => ({ hasArtistPlan: vi.fn(async (_c: unknown, id: string) => mocks.onPlan.has(id)) }));

const { handler } = await import('../custom-domain-resolve');

type Res = { statusCode: number; body: string; headers?: Record<string, string> };
const resolve = (host: string) => handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { host }, body: null } as never) as Promise<Res>;

beforeEach(() => {
  mocks.db = createFakeDb();
  mocks.onPlan = new Set(['artist-1', 'artist-3']);
  mocks.db.tables.artist_custom_domains = [
    { artist_id: 'artist-1', hostname: 'music.band.com', status: 'active', ssl_status: 'active', hide_branding: false, artists: { slug: 'the-band' } },
    { artist_id: 'artist-3', hostname: 'quiet.band.com', status: 'active', ssl_status: 'active', hide_branding: true, artists: { slug: 'quiet' } },
    { artist_id: 'artist-2', hostname: 'pending.band.com', status: 'pending', ssl_status: 'pending_validation', artists: { slug: 'other' } },
  ];
});

describe('custom-domain-resolve', () => {
  it('answers the slug for a live domain whose artist is on the plan', async () => {
    const res = await resolve('Music.Band.com');
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ slug: 'the-band', branding: true });
    expect(res.headers?.['Cache-Tag']).toBe('custom-domain-music.band.com');
  });

  it('says when the artist turned branding off', async () => {
    expect(JSON.parse((await resolve('quiet.band.com')).body)).toEqual({ slug: 'quiet', branding: false });
  });

  it('404s once the plan is gone', async () => {
    mocks.onPlan.clear();
    expect((await resolve('music.band.com')).statusCode).toBe(404);
  });

  it('404s for a domain that is not live yet', async () => {
    mocks.onPlan.add('artist-2');
    expect((await resolve('pending.band.com')).statusCode).toBe(404);
  });

  it('404s for an unknown domain and 400s for a bad one', async () => {
    expect((await resolve('nobody.com')).statusCode).toBe(404);
    expect((await resolve('unstream.stream')).statusCode).toBe(400);
  });
});
