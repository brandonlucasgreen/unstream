// Faircamp names its image files after the build, and a rebuild deletes the old ones (#831):
// "If I Was Alone EP" kept `faircamp.lorenzosmusic.com/if-i-was-alone-ep/cover_800.jpg?QXaXmu06AAM`
// after the site moved to Faircamp 2.0, and the release page showed a broken image. The
// re-catalogue had the new URL in hand every week and threw it away, because artwork was only
// ever filled, never replaced. These pin the narrow exception: the same Faircamp site may
// replace its own older artwork URL, and nothing else changes.

import { describe, it, expect, beforeEach, vi } from 'vitest';

interface Row { [k: string]: unknown }

const tables: Record<string, Row[]> = {};
const writes: { table: string; op: 'update' | 'insert'; patch: Row }[] = [];

function makeClient() {
  return {
    from(table: string) {
      const eqs: [string, unknown][] = [];
      const rowsOf = () => (tables[table] ??= []);
      const matched = () => rowsOf().filter(r => eqs.every(([c, v]) => r[c] === v));

      const builder: Record<string, unknown> = {
        select() { return builder; },
        eq(c: string, v: unknown) { eqs.push([c, v]); return builder; },
        in() { return builder; },
        update(patch: Row) {
          writes.push({ table, op: 'update', patch });
          return {
            eq: (_c: string, id: unknown) => {
              const row = rowsOf().find(r => r.id === id);
              if (row) Object.assign(row, patch);
              return {
                select: () => ({ single: () => Promise.resolve({ data: row ?? null, error: null }) }),
                then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
                  Promise.resolve({ error: null }).then(resolve, reject),
              };
            },
          };
        },
        insert(patch: Row) {
          writes.push({ table, op: 'insert', patch });
          const row = { id: `${table}-new-${rowsOf().length + 1}`, detail_checked_at: null, ...patch };
          rowsOf().push(row);
          return { select: () => ({ single: () => Promise.resolve({ data: row, error: null }) }) };
        },
        maybeSingle() { return Promise.resolve({ data: matched()[0] ?? null, error: null }); },
        single() { return Promise.resolve({ data: matched()[0] ?? null, error: null }); },
        then(res: (v: unknown) => unknown) {
          return Promise.resolve({ data: matched(), error: null }).then(res);
        },
      };
      return builder;
    },
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => makeClient() }));
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'k';

const { persistFaircampReleases } = await import('../db');

const ARTIST = 'a1';
const RELEASE_URL = 'https://faircamp.lorenzosmusic.com/if-i-was-alone-ep/';
const OLD_ART = 'https://faircamp.lorenzosmusic.com/if-i-was-alone-ep/cover_800.jpg?QXaXmu06AAM';
const NEW_ART = 'https://faircamp.lorenzosmusic.com/if-i-was-alone-ep/release_tSnsIt4qY1s_480.jpg';

function seed(artworkUrl: string | null, curatedFields: string[] | null = null) {
  tables.releases = [{
    id: 'r1',
    artist_id: ARTIST,
    slug: 'if-i-was-alone-ep',
    title: 'If I Was Alone EP',
    match_key: 'ifiwasaloneep',
    release_type: 'ep',
    artwork_url: artworkUrl,
    curated_fields: curatedFields,
  }];
  tables.release_sources = [{
    id: 's1',
    release_id: 'r1',
    platform: 'faircamp',
    url: RELEASE_URL,
    external_id: RELEASE_URL,
    source: 'auto',
    detail_checked_at: null,
  }];
}

function listing(artworkUrl: string | null) {
  return [{
    title: 'If I Was Alone EP',
    slug: 'if-i-was-alone-ep',
    matchKey: 'ifiwasaloneep',
    releaseType: 'ep',
    status: 'released',
    artworkUrl,
    externalUrl: RELEASE_URL,
  }];
}

const storedArtwork = () => tables.releases[0].artwork_url;
const releaseUpdates = () => writes.filter(w => w.table === 'releases' && w.op === 'update');

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key];
  writes.length = 0;
});

describe('persistFaircampReleases artwork', () => {
  it('replaces artwork the same Faircamp site served before a rebuild', async () => {
    seed(OLD_ART);
    await persistFaircampReleases(ARTIST, listing(NEW_ART));
    expect(storedArtwork()).toBe(NEW_ART);
  });

  it('leaves artwork from another source alone', async () => {
    const bandcamp = 'https://f4.bcbits.com/img/a1606602730_2.jpg';
    seed(bandcamp);
    await persistFaircampReleases(ARTIST, listing(NEW_ART));
    expect(storedArtwork()).toBe(bandcamp);
  });

  it('never replaces artwork the artist chose', async () => {
    seed(OLD_ART, ['artwork_url']);
    await persistFaircampReleases(ARTIST, listing(NEW_ART));
    expect(storedArtwork()).toBe(OLD_ART);
  });

  it('never erases artwork when the page gave none', async () => {
    seed(OLD_ART);
    await persistFaircampReleases(ARTIST, listing(null));
    expect(storedArtwork()).toBe(OLD_ART);
  });

  it('writes nothing when the artwork has not changed', async () => {
    seed(NEW_ART);
    await persistFaircampReleases(ARTIST, listing(NEW_ART));
    expect(releaseUpdates()).toHaveLength(0);
  });

  it('still fills artwork on a release that has none', async () => {
    seed(null);
    await persistFaircampReleases(ARTIST, listing(NEW_ART));
    expect(storedArtwork()).toBe(NEW_ART);
  });
});
