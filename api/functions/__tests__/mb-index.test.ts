import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readMbIndexRows, type MbIndexRow } from '../../../scripts/mb-index-rows';
import { mbNameKey } from '../../shared/mb-name-key';
import { syncMbIndex, type Queryable } from '../../../scripts/mb-index-sync';
import { musicBrainzIndexSource } from '../musicbrainz-index';
import { Sentry } from '../../lib/sentry';

vi.mock('../../lib/sentry', () => ({ Sentry: { captureMessage: vi.fn() } }));
vi.mock('../ratelimit', () => ({ checkSentryDedup: vi.fn(async () => true) }));

// The migrations themselves, executed. REVOKE lines are stripped because PGlite has no anon or
// authenticated roles; migration-function-grants.test.ts checks they are there.
async function indexDb(): Promise<PGlite> {
  const db = await PGlite.create({ extensions: { pg_trgm } });
  await db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm');
  for (const file of ['20261201160000_mb-artist-index.sql', '20261230160000_mb-index-search-partial-match.sql']) {
    const migration = readFileSync(join(__dirname, '../../../supabase/migrations', file), 'utf8');
    await db.exec(migration.replace(/^REVOKE .*$/gm, ''));
  }
  return db;
}

// The MusicBrainz artist index: built from the CC0 core dump (scripts/mb-index-*.ts) so a search
// can look an artist up in our own database instead of calling musicbrainz.org.

describe('mbNameKey', () => {
  it('keeps word boundaries, so differently spaced names stay different artists', () => {
    // MusicBrainz search treats these as different names, and the search keeps Honeycrush
    // (Brooklyn) and Honey Crush (Orlando) apart.
    expect(mbNameKey('Radio-Head')).not.toBe(mbNameKey('Radiohead'));
    expect(mbNameKey('Honey Crush')).not.toBe(mbNameKey('Honeycrush'));
    expect(mbNameKey('Pine Grove')).not.toBe(mbNameKey('Pinegrove'));
  });

  it('folds case, accents and punctuation', () => {
    expect(mbNameKey('Tanerélle')).toBe('tanerelle');
    expect(mbNameKey('Sigur Rós')).toBe('sigur ros');
    expect(mbNameKey('  Boy   Harsher! ')).toBe('boy harsher');
    expect(mbNameKey('Black Belt Eagle Scout')).toBe(mbNameKey('black-belt eagle scout'));
  });

  it('gives non-Latin names a key instead of an empty string', () => {
    expect(mbNameKey('Доктор Сатана')).toBe('доктор сатана');
    expect(mbNameKey('きのこ帝国')).toBe('きのこ帝国');
  });
});

// A dump of a few rows per table, column counts as in the 2026-11 dumps.
const N = '\\N';
const line = (...cols: (string | number)[]) => cols.join('\t');
function writeDump(tables: Record<string, string[]>): string {
  const dir = mkdtempSync(join(tmpdir(), 'mbdump-'));
  const all: Record<string, string[]> = {
    artist_type: [line(1, 'Person', N, 1, N, 'g1'), line(2, 'Group', N, 2, N, 'g2')],
    area_type: [line(1, 'Country', N, 1, N, 'g'), line(2, 'Subdivision', N, 2, N, 'g'), line(3, 'City', N, 3, N, 'g')],
    area: [
      line(222, 'a-us', 'United States', 1, 0, 't', N, N, N, N, N, N, 'f', ''),
      line(300, 'a-ca', 'California', 2, 0, 't', N, N, N, N, N, N, 'f', ''),
      line(400, 'a-sac', 'Sacramento', 3, 0, 't', N, N, N, N, N, N, 'f', ''),
    ],
    iso_3166_1: [line(222, 'US')],
    iso_3166_2: [line(300, 'US-CA')],
    link_type: [
      line(356, N, 0, 'lt', 'area', 'area', 'part of', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(310, N, 0, 'lt', 'artist', 'url', 'bandcamp', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(179, N, 0, 'lt', 'artist', 'url', 'wikipedia', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(283, N, 0, 'lt', 'artist', 'url', 'allmusic', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(188, N, 0, 'lt', 'artist', 'url', 'other databases', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(978, N, 0, 'lt', 'artist', 'url', 'streaming', '', '', '', '', 't', 'f', 'f', 0, 0),
      line(291, N, 0, 'lt', 'artist', 'url', 'soundcloud', '', '', '', '', 't', 'f', 'f', 0, 0),
    ],
    link: [
      line(1, 356, N, N, N, N, N, N, 0, 't', 'f'),
      line(2, 310, N, N, N, N, N, N, 0, 't', 'f'),
      line(3, 179, N, N, N, N, N, N, 0, 't', 'f'),
      line(4, 283, N, N, N, N, N, N, 0, 't', 'f'),
      line(5, 188, N, N, N, N, N, N, 0, 't', 'f'),
      line(6, 978, N, N, N, N, N, N, 0, 't', 't'), // ended
      line(7, 291, N, N, N, N, N, N, 0, 't', 'f'),
      line(8, 978, N, N, N, N, N, N, 0, 't', 'f'),
    ],
    // Sacramento is part of California, which is part of the United States.
    l_area_area: [line(1, 1, 222, 300, 0, 't', 0, '', ''), line(2, 1, 300, 400, 0, 't', 0, '', '')],
    url: [
      line(10, 'u', 'https://destroyboys.bandcamp.com/', 0, 't'),
      line(11, 'u', 'https://en.wikipedia.org/wiki/Destroy_Boys', 0, 't'),
      line(12, 'u', 'https://de.wikipedia.org/wiki/Destroy_Boys', 0, 't'),
      line(13, 'u', 'https://www.allmusic.com/artist/x', 0, 't'),
      line(14, 'u', 'https://destroyboys-merch.bandcamp.com/', 0, 't'),
      line(15, 'u', 'https://tidal.com/artist/1', 0, 't'),
      line(16, 'u', 'https://soundcloud.com/destroyboys', 0, 't'),
      line(17, 'u', 'https://www.qobuz.com/us-en/interpreter/destroy-boys/1', 0, 't'),
      line(99, 'u', 'https://example.com/release-only', 0, 't'),
    ],
    l_artist_url: [
      line(1, 2, 1, 10, 0, 't', 0, '', ''),
      line(2, 3, 1, 11, 0, 't', 0, '', ''),
      line(3, 3, 1, 12, 0, 't', 0, '', ''),
      line(4, 4, 1, 13, 0, 't', 0, '', ''),
      line(5, 5, 1, 14, 0, 't', 0, '', ''),
      line(6, 6, 1, 15, 0, 't', 0, '', ''),
      line(7, 7, 1, 16, 0, 't', 0, '', ''),
      line(8, 8, 1, 17, 0, 't', 0, '', ''),
    ],
    artist_alias: [
      line(1, 1, 'Destroy Boys', 'en', 0, 't', 1, 'Destroy Boys', N, N, N, N, N, N, 'f', 'f'),
      line(2, 1, 'Destroy-Boyz', 'en', 0, 't', 1, 'Destroy-Boyz', N, N, N, N, N, N, 'f', 'f'),
    ],
    // Two releases of one group credited to Destroy Boys: 2016 (unknown country) and 2018.
    release: [line(500, 'r', 'Vixen', 7, 70, 1, N, N, N, N, '', 0, -1, 't'), line(501, 'r', 'Vixen', 7, 70, 1, N, N, N, N, '', 0, -1, 't')],
    release_country: [line(501, 222, 2018, 1, 1)],
    release_unknown_country: [line(500, 2016, N, N)],
    release_group: [line(70, 'rg', 'Vixen', 7, 1, '', 0, 't')],
    artist_credit_name: [line(7, 0, 1, 'Destroy Boys', '')],
    artist: [
      line(1, '00000000-0000-0000-0000-000000000001', 'Destroy Boys', 'Destroy Boys', N, N, N, N, N, N, 2, 400, N, '', 0, 't', 'f', 300, N),
      line(2, '00000000-0000-0000-0000-000000000002', 'Доктор Сатана', 'Доктор Сатана', N, N, N, N, N, N, N, N, N, 'Russian rapper', 0, 't', 'f', N, N),
    ],
    ...tables,
  };
  for (const [table, rows] of Object.entries(all)) writeFileSync(join(dir, table), rows.map(r => r + '\n').join(''));
  return dir;
}

async function collect(dumpDir: string): Promise<MbIndexRow[]> {
  const rows: MbIndexRow[] = [];
  for await (const row of readMbIndexRows(dumpDir)) rows.push(row);
  return rows;
}

describe('readMbIndexRows', () => {
  it('builds each artist the way the enrichment reads MusicBrainz', async () => {
    const [destroyBoys, satana] = await collect(writeDump({}));

    expect(destroyBoys).toMatchObject({
      mbid: '00000000-0000-0000-0000-000000000001',
      name: 'Destroy Boys',
      type: 'Group',
      name_key: 'destroy boys',
      alias_keys: ['destroy boyz'], // the alias that only repeats the name is dropped
      area: { name: 'Sacramento', type: 'City' },
      // A subdivision carries its ISO 3166-2 code, which parseMusicBrainzArea checks a begin-area by.
      begin_area: { name: 'California', type: 'Subdivision', 'iso-3166-2-codes': ['US-CA'] },
      // ws/2's top-level country, found by walking Sacramento → California → United States.
      country: 'US',
      first_release_year: 2016,
      release_titles: ['Vixen'],
    });
    // What readArtistRelations reads (Bandcamp, English Wikipedia, any relation pointing at a
    // Bandcamp page, "streaming", ended relations included and flagged) and what identity evidence
    // can match (SoundCloud). Not AllMusic, not German Wikipedia. Ordered by type, then current
    // before retired, then URL.
    expect(destroyBoys.links).toEqual([
      { type: 'bandcamp', url: 'https://destroyboys.bandcamp.com/' },
      { type: 'other databases', url: 'https://destroyboys-merch.bandcamp.com/' },
      { type: 'soundcloud', url: 'https://soundcloud.com/destroyboys' },
      // The current link leads although its URL sorts after the retired one: the enrichment takes
      // the first link of a type.
      { type: 'streaming', url: 'https://www.qobuz.com/us-en/interpreter/destroy-boys/1' },
      { type: 'streaming', url: 'https://tidal.com/artist/1', ended: true },
      { type: 'wikipedia', url: 'https://en.wikipedia.org/wiki/Destroy_Boys' },
    ]);

    // An artist with no links, area or releases is still indexed: homonym detection needs them.
    expect(satana).toMatchObject({ name_key: 'доктор сатана', disambiguation: 'Russian rapper', links: [], country: null, first_release_year: null });
  });

  it('hashes an unchanged artist the same way twice, and a changed one differently', async () => {
    const [a] = await collect(writeDump({}));
    const [b] = await collect(writeDump({}));
    expect(a.row_hash).toBe(b.row_hash);

    // Destroy Boys' area moves from Sacramento to California.
    const edited = writeDump({});
    const artistFile = join(edited, 'artist');
    writeFileSync(artistFile, readFileSync(artistFile, 'utf8').replace('\t400\t', '\t300\t'));
    const [moved] = await collect(edited);
    expect(moved.area?.name).toBe('California');
    expect(moved.row_hash).not.toBe(a.row_hash);
  });

  it('fails loudly when a table gains or loses a column', async () => {
    const dir = writeDump({ link: [line(1, 356, N, N, N, N, N, N, 0, 't')] }); // 10 columns, not 11
    await expect(collect(dir)).rejects.toThrow('link: expected 11 columns, got 10');
  });
});

describe('syncMbIndex', () => {
  let db: PGlite;
  let queryable: Queryable;

  beforeEach(async () => {
    db = await indexDb();
    queryable = { query: (sql, params) => db.query(sql, params) };
  });

  const row = (n: number, name: string): MbIndexRow => ({
    mbid: `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
    name, sort_name: name, disambiguation: null, type: 'Group', name_key: mbNameKey(name), alias_keys: [],
    area: null, begin_area: null, country: null, first_release_year: null, links: [], release_titles: [], row_hash: String(n * 1000 + name.length),
  });
  async function* from(rows: MbIndexRow[]) { yield* rows; }
  const names = async () => (await db.query<{ name: string }>('SELECT name FROM mb_artist_index ORDER BY mbid')).rows.map(r => r.name);

  it('writes only what changed, and removes artists the dump no longer has', async () => {
    const first = Array.from({ length: 20 }, (_, i) => row(i + 1, `Artist ${i + 1}`));
    expect(await syncMbIndex(queryable, from(first))).toMatchObject({ inserted: 20, updated: 0, unchanged: 0, deleted: 0 });

    // Same dump again: nothing is written.
    expect(await syncMbIndex(queryable, from(first))).toMatchObject({ inserted: 0, updated: 0, unchanged: 20, deleted: 0 });

    // One renamed, one gone (merged upstream), one new.
    const second = [...first.slice(0, 19), row(21, 'Newcomer')];
    second[0] = { ...row(1, 'Artist One'), row_hash: '424242' };
    expect(await syncMbIndex(queryable, from(second))).toMatchObject({ inserted: 1, updated: 1, unchanged: 18, deleted: 1 });
    const stored = await names();
    expect(stored).toContain('Artist One');
    expect(stored).toContain('Newcomer');
    expect(stored).not.toContain('Artist 20');
  });

  it('refuses to delete when a dump comes back far smaller than the table', async () => {
    const full = Array.from({ length: 20 }, (_, i) => row(i + 1, `Artist ${i + 1}`));
    await syncMbIndex(queryable, from(full));

    await expect(syncMbIndex(queryable, from(full.slice(0, 5)))).rejects.toThrow('refusing to delete 15');
    expect(await names()).toHaveLength(20);
  });
});

describe('the index as a MusicBrainz source', () => {
  let db: PGlite;

  // supabase-js's rpc(), answered by the migration's functions in PGlite.
  const source = () => musicBrainzIndexSource(() => ({
    rpc: (async (fn: string, args: Record<string, unknown>) => {
      const values = Object.values(args);
      const placeholders = values.map((_, i) => '$' + (i + 1)).join(', ');
      try {
        const { rows } = await db.query('SELECT * FROM ' + fn + '(' + placeholders + ')', values);
        return { data: rows, error: null };
      } catch (error) {
        return { data: null, error: { message: (error as Error).message } };
      }
    }) as never,
  }));

  const idOf = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');

  async function insert(n: number, name: string, extra: Partial<MbIndexRow> = {}) {
    const row: MbIndexRow = {
      mbid: idOf(n), name, sort_name: name, disambiguation: null, type: 'Group', name_key: mbNameKey(name), alias_keys: [],
      area: null, begin_area: null, country: null, first_release_year: null, links: [], release_titles: [], row_hash: String(n),
      ...extra,
    };
    await db.query(
      `INSERT INTO mb_artist_index (mbid, name, sort_name, disambiguation, type, name_key, alias_keys, area, begin_area, country, first_release_year, links, release_titles, row_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [row.mbid, row.name, row.sort_name, row.disambiguation, row.type, row.name_key, row.alias_keys, JSON.stringify(row.area),
        JSON.stringify(row.begin_area), row.country, row.first_release_year, JSON.stringify(row.links), row.release_titles, row.row_hash],
    );
    return row.mbid;
  }

  beforeEach(async () => {
    db = await indexDb();
  });

  it('fails rather than answering "no such artist" while the table is empty', async () => {
    // A null search is a failure, cached for minutes; an empty list would be cached for a day.
    expect(await source().search('Paracosm')).toBeNull();
  });

  it('names the key a failed search was looking for, so the next timeout can be profiled', async () => {
    // UNSTREAM-WEB-2W: two mb_index_search statement timeouts (2026-12) whose key nobody
    // recorded. The report now carries it, so the next one can be run against the index.
    const failing = musicBrainzIndexSource(() => ({
      rpc: (async () => ({ data: null, error: { message: 'canceling statement due to statement timeout' } })) as never,
    }));

    expect(await failing.search('Paracosm')).toBeNull();
    expect(vi.mocked(Sentry.captureMessage)).toHaveBeenCalledWith('MusicBrainz index read failed', expect.objectContaining({
      level: 'error',
      extra: expect.objectContaining({ call: 'mb_index_search', key: 'paracosm' }),
    }));
  });

  it('ranks an exact name first, then performers, then the better-documented, in ws/2 hit shape', async () => {
    await insert(1, 'Paracosm', { type: null });
    await insert(2, 'Paracosm', { links: [{ type: 'bandcamp', url: 'https://xparacosm.bandcamp.com/' }], disambiguation: 'Los Angeles band' });
    await insert(3, 'Paracosm');
    await insert(4, 'Para Cosmos', { alias_keys: ['paracosm'] });
    await insert(5, 'Yung Paracosm');

    const hits = await source().search('paracosm!');
    expect(hits?.map(h => h.id)).toEqual([idOf(2), idOf(3), idOf(1), idOf(4)]);
    expect(hits?.[0]).toEqual({ id: idOf(2), name: 'Paracosm', score: 100, type: 'Group', disambiguation: 'Los Angeles band' });
  });

  it('falls back to names containing the query only when no name matches exactly', async () => {
    await insert(1, 'The Argent Grub');
    await insert(2, 'Somebody Else');

    const hits = await source().search('argent grub');
    expect(hits?.map(h => h.name)).toEqual(['The Argent Grub']);
    expect(hits?.[0].score).toBeGreaterThanOrEqual(70);
  });

  it('matches only names containing the query, not every name sharing a word with it', async () => {
    // "alex je" used to match every Alex, thousands of rows, and time out (UNSTREAM-WEB-31).
    await insert(1, 'Alex Smith');
    await insert(2, 'Alex Jenkins');
    await insert(3, 'DJ Alex Jensen');

    const hits = await source().search('alex je');
    expect(hits?.map(h => h.name).sort()).toEqual(['Alex Jenkins', 'DJ Alex Jensen']);
    expect(hits?.every(h => h.score >= 70)).toBe(true);
    expect(await source().search('alex jx')).toEqual([]);
  });

  it('matches a one- or two-letter query only as a whole word', async () => {
    await insert(1, 'The XQ');
    await insert(2, 'XQ Band');
    await insert(3, 'Big XQ Trio');
    await insert(4, 'Xqueue');

    const hits = await source().search('xq');
    expect(hits?.map(h => h.name).sort()).toEqual(['Big XQ Trio', 'The XQ', 'XQ Band']);
  });

  it('looks an artist up in the shape of a ws/2 lookup', async () => {
    const area = { id: 'a', name: 'Orlando', 'iso-3166-2-codes': ['US-FL'] };
    const mbid = await insert(1, 'Paracosm', {
      area, country: 'US', first_release_year: 2019, release_titles: ['Dream Logic'],
      links: [{ type: 'bandcamp', url: 'https://paracosm.bandcamp.com/' }, { type: 'official homepage', url: 'https://paracosm.band/', ended: true }],
    });

    expect(await source().lookup(mbid)).toEqual({
      relations: [
        { type: 'bandcamp', url: { resource: 'https://paracosm.bandcamp.com/' } },
        { type: 'official homepage', url: { resource: 'https://paracosm.band/' } },
      ],
      country: 'US', area, 'begin-area': undefined, releaseTitles: ['Dream Logic'], firstReleaseYear: 2019,
    });
    // Gone between search and lookup (merged upstream by a refresh): a failed lookup.
    expect(await source().lookup(idOf(999))).toBeNull();
  });
});
