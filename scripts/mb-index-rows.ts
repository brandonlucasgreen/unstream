/**
 * Turns MusicBrainz's CC0 core dump (the `mbdump` tables, Postgres COPY text) into one row per
 * artist holding only what Unstream's MusicBrainz enrichment reads — so a search can look an
 * artist up in our own database instead of calling musicbrainz.org (a 1.1s rate-limit gap per
 * request, and about half of requests answered 503 in November 2026).
 *
 * Every artist is kept, links or not: homonym detection, location and the pre-2005 flag all need
 * the ones without links too. Kept links: the types `readArtistRelations` in
 * `api/functions/musicbrainz-enrichment.ts` reads, any relation pointing at a Bandcamp page (its
 * fallback), and the types that can match a link on a search card or in a Bandcamp sidebar, which
 * is what same-name identity checks compare (`sameArtistByEvidence`). Reference databases (VIAF,
 * IMDb, AllMusic, lyrics sites: 1.8M of the dump's 6.7M artist URLs) never match a card and stay out.
 *
 * Licensing: every table read here is in the CC0 core dump. The first release date is computed
 * from release dates rather than taken from `release_group_meta`, which ships in the derived dump
 * under CC BY-NC-SA.
 */
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { mbNameKey } from '../api/shared/mb-name-key';
import type { MusicBrainzArea } from '../api/search/enrichment';

export interface MbIndexLink {
  type: string;
  url: string;
  ended?: true;
}

export interface MbIndexRow {
  mbid: string;
  name: string;
  sort_name: string;
  disambiguation: string | null;
  type: string | null;
  /** mbNameKey(name): the lookup key, also what partial-name (trigram) matching runs on. */
  name_key: string;
  /** mbNameKey of each alias that differs from name_key. */
  alias_keys: string[];
  area: MusicBrainzArea | null;
  begin_area: MusicBrainzArea | null;
  /** ISO 3166-1 code found by walking the area's "part of" chain, as ws/2's top-level `country`. */
  country: string | null;
  first_release_year: number | null;
  links: MbIndexLink[];
  /**
   * Titles of the release groups credited to the artist, at most MAX_RELEASE_TITLES: evidence for
   * same-name identity checks. ws/2's lookup returns 25, so this is already more than live had.
   */
  release_titles: string[];
  /** Decimal string of a bigint; see rowHash. */
  row_hash: string;
}

/**
 * The relation types readArtistRelations acts on, then the ones only evidence uses: patronage
 * (Patreon, Ko-fi) and the profiles a card or a Bandcamp sidebar can carry.
 */
const KEPT_LINK_TYPES = new Set([
  'official homepage', 'discogs', 'wikipedia', 'wikidata', 'bandcamp',
  'streaming', 'purchase for download', 'download for free', 'free streaming',
  'social network', 'youtube',
  'patronage', 'soundcloud', 'myspace', 'youtube music', 'blog', 'purchase for mail-order',
  'video channel', 'online community', 'bandsintown', 'discography page', 'fanpage', 'CD Baby',
]);

const MAX_RELEASE_TITLES = 100;
// release_group_primary_type id → fill pass: Album, then EP, then Single.
const OWN_RELEASE_TIER = new Map([[1, 0], [3, 1], [2, 2]]);

function keepLink(type: string, url: string): boolean {
  // readArtistRelations only uses English Wikipedia.
  if (type === 'wikipedia') return url.includes('en.wikipedia.org');
  if (KEPT_LINK_TYPES.has(type)) return true;
  // Its Bandcamp fallback: any relation that points at a Bandcamp page.
  return /^https?:\/\/[^/]+\.bandcamp\.com(\/|$)/i.test(url);
}

/**
 * Column counts of the dumps this was written against (2026-11-25 and 2026-11-28). The dump carries
 * `edits_pending`, which master's CreateTables.sql no longer has, so positions are pinned to the
 * dump and checked on every row: a schema change must fail loudly, not shift every column.
 */
const COLUMNS: Record<string, number> = {
  artist: 19, artist_alias: 16, artist_type: 6, area: 14, area_type: 6, iso_3166_1: 2, iso_3166_2: 2,
  l_area_area: 9, link: 11, link_type: 16, l_artist_url: 9, url: 5, artist_credit_name: 5,
  release: 14, release_group: 8, release_country: 5, release_unknown_country: 4,
};

/** Postgres COPY text: \N is NULL, backslash escapes. */
function text(v: string): string | null {
  if (v === '\\N') return null;
  if (!v.includes('\\')) return v;
  return v.replace(/\\(.)/g, (_, c: string) => (c === 't' ? '\t' : c === 'n' ? '\n' : c === 'r' ? '\r' : c));
}
function int(v: string): number | null {
  return v === '\\N' ? null : Number(v);
}

async function eachRow(dumpDir: string, table: string, fn: (cols: string[]) => void): Promise<void> {
  const expected = COLUMNS[table];
  const lines = createInterface({ input: createReadStream(`${dumpDir}/${table}`), crlfDelay: Infinity });
  for await (const line of lines) {
    const cols = line.split('\t');
    if (cols.length !== expected) {
      throw new Error(`${table}: expected ${expected} columns, got ${cols.length} — the dump schema changed`);
    }
    fn(cols);
  }
}

/**
 * Hash of everything but the hash, in a fixed key order, so an unchanged artist hashes the same.
 * The first 8 bytes of a sha256, as a signed bigint in decimal: it only has to tell a changed row
 * from an unchanged one, and as text the full hex digest was 189 MB of the 1.4 GB table.
 */
export function rowHash(row: Omit<MbIndexRow, 'row_hash'>): string {
  return createHash('sha256').update(JSON.stringify([
    row.mbid, row.name, row.sort_name, row.disambiguation, row.type, row.name_key, row.alias_keys, row.area, row.begin_area, row.country, row.first_release_year, row.links, row.release_titles,
  ])).digest().readBigInt64BE(0).toString();
}

/**
 * Every artist in the dump as an index row. Builds the lookup maps first (a few GB of memory:
 * run with --max-old-space-size=16000), then streams the artist table.
 */
export async function* readMbIndexRows(dumpDir: string, log: (msg: string) => void = () => {}): AsyncGenerator<MbIndexRow> {
  const artistType = new Map<number, string>();
  await eachRow(dumpDir, 'artist_type', c => artistType.set(Number(c[0]), c[1]));
  const areaType = new Map<number, string>();
  await eachRow(dumpDir, 'area_type', c => areaType.set(Number(c[0]), c[1]));
  const iso1 = new Map<number, string[]>();
  await eachRow(dumpDir, 'iso_3166_1', c => iso1.set(Number(c[0]), [...(iso1.get(Number(c[0])) ?? []), c[1]]));
  // Subdivision codes ("JP-24"): parseMusicBrainzArea checks a begin-area subdivision against the
  // artist's country with them. Without them Mitski (area United States, begin-area Mie) read
  // "Mie, United States".
  const iso2 = new Map<number, string[]>();
  await eachRow(dumpDir, 'iso_3166_2', c => iso2.set(Number(c[0]), [...(iso2.get(Number(c[0])) ?? []), c[1]]));

  const linkTypeName = new Map<number, string>();
  let partOf = -1;
  await eachRow(dumpDir, 'link_type', c => {
    linkTypeName.set(Number(c[0]), c[6]);
    if (c[4] === 'area' && c[5] === 'area' && c[6] === 'part of') partOf = Number(c[0]);
  });
  if (partOf < 0) throw new Error('link_type: no area "part of" type');

  const linkTypeOf = new Map<number, number>();
  const endedLinks = new Set<number>();
  await eachRow(dumpDir, 'link', c => {
    linkTypeOf.set(Number(c[0]), Number(c[1]));
    if (c[10] === 't') endedLinks.add(Number(c[0]));
  });

  // Areas, and each one's parent by a current "part of" link (entity0 contains entity1).
  const areas = new Map<number, MusicBrainzArea>();
  await eachRow(dumpDir, 'area', c => {
    const id = Number(c[0]);
    const t = int(c[3]);
    const codes = iso1.get(id);
    const subdivisionCodes = iso2.get(id);
    areas.set(id, {
      name: text(c[2]) ?? '',
      type: t === null ? null : areaType.get(t) ?? null,
      ...(codes ? { 'iso-3166-1-codes': codes } : {}),
      ...(subdivisionCodes ? { 'iso-3166-2-codes': subdivisionCodes } : {}),
    });
  });
  const parentArea = new Map<number, number>();
  await eachRow(dumpDir, 'l_area_area', c => {
    const link = Number(c[1]);
    if (linkTypeOf.get(link) === partOf && !endedLinks.has(link)) parentArea.set(Number(c[3]), Number(c[2]));
  });
  const countryOf = (areaId: number | null): string | null => {
    let id = areaId;
    for (let hops = 0; id !== null && hops < 12; hops++) {
      const codes = areas.get(id)?.['iso-3166-1-codes'];
      if (codes?.length) return codes[0];
      id = parentArea.get(id) ?? null;
    }
    return null;
  };
  log(`areas ${areas.size}, links ${linkTypeOf.size}`);

  // First release year: release dates → release group → artist credit → each credited artist.
  const minInto = (m: Map<number, number>, k: number, y: number | null | undefined) => {
    if (y === null || y === undefined || y < 1000) return;
    const cur = m.get(k);
    if (cur === undefined || y < cur) m.set(k, y);
  };
  const releaseYear = new Map<number, number>();
  await eachRow(dumpDir, 'release_country', c => minInto(releaseYear, Number(c[0]), int(c[2])));
  await eachRow(dumpDir, 'release_unknown_country', c => minInto(releaseYear, Number(c[0]), int(c[1])));
  const groupYear = new Map<number, number>();
  await eachRow(dumpDir, 'release', c => minInto(groupYear, Number(c[4]), releaseYear.get(Number(c[0]))));
  releaseYear.clear();
  const creditYear = new Map<number, number>();
  await eachRow(dumpDir, 'release_group', c => minInto(creditYear, Number(c[3]), groupYear.get(Number(c[0]))));
  groupYear.clear();
  const artistYear = new Map<number, number>();
  await eachRow(dumpDir, 'artist_credit_name', c => minInto(artistYear, Number(c[2]), creditYear.get(Number(c[0]))));
  creditYear.clear();
  log(`first release years for ${artistYear.size} artists`);

  // Release-group titles, credit → titles → each credited artist. A big catalogue overflows the
  // cap, so it fills in passes: the artist's own albums (credited to them alone), then their own
  // EPs, then singles, then everything else (collaborations, compilations, broadcasts). Filled in
  // dump order, Marilyn Manson's 100 had no room for Mechanical Animals.
  const creditSize = new Map<number, number>();
  await eachRow(dumpDir, 'artist_credit_name', c => creditSize.set(Number(c[0]), (creditSize.get(Number(c[0])) ?? 0) + 1));
  const tiers = [new Map<number, string[]>(), new Map<number, string[]>(), new Map<number, string[]>(), new Map<number, string[]>()];
  await eachRow(dumpDir, 'release_group', c => {
    const title = text(c[2]);
    if (!title) return;
    const credit = Number(c[3]);
    const ownTier = OWN_RELEASE_TIER.get(int(c[4]) ?? -1);
    const into = tiers[creditSize.get(credit) === 1 && ownTier !== undefined ? ownTier : 3];
    const list = into.get(credit);
    if (list) list.push(title); else into.set(credit, [title]);
  });
  creditSize.clear();
  const artistTitles = new Map<number, Set<string>>();
  for (const tier of tiers) {
    await eachRow(dumpDir, 'artist_credit_name', c => {
      const titles = tier.get(Number(c[0]));
      if (!titles) return;
      const artist = Number(c[2]);
      const set = artistTitles.get(artist) ?? new Set<string>();
      for (const t of titles) {
        if (set.size >= MAX_RELEASE_TITLES) break;
        set.add(t);
      }
      artistTitles.set(artist, set);
    });
    tier.clear();
  }
  log(`release titles for ${artistTitles.size} artists`);

  // URL relations. url holds every entity's URLs (~24M), so note which ids artists use first.
  const relations = new Map<number, { order: number; type: string; urlId: number; ended: boolean }[]>();
  const urls = new Map<number, string>();
  await eachRow(dumpDir, 'l_artist_url', c => {
    const link = Number(c[1]);
    const type = linkTypeName.get(linkTypeOf.get(link) ?? -1);
    if (!type) return;
    const artist = Number(c[2]);
    const urlId = Number(c[3]);
    const list = relations.get(artist) ?? [];
    list.push({ order: Number(c[6]), type, urlId, ended: endedLinks.has(link) });
    relations.set(artist, list);
    urls.set(urlId, '');
  });
  await eachRow(dumpDir, 'url', c => {
    const id = Number(c[0]);
    if (urls.has(id)) urls.set(id, text(c[2]) ?? '');
  });
  log(`relations for ${relations.size} artists`);

  const aliasKeys = new Map<number, Set<string>>();
  await eachRow(dumpDir, 'artist_alias', c => {
    const key = mbNameKey(text(c[2]) ?? '');
    if (!key) return;
    const artist = Number(c[1]);
    const set = aliasKeys.get(artist) ?? new Set<string>();
    set.add(key);
    aliasKeys.set(artist, set);
  });
  log(`aliases for ${aliasKeys.size} artists`);

  const lines = createInterface({ input: createReadStream(`${dumpDir}/artist`), crlfDelay: Infinity });
  for await (const line of lines) {
    const c = line.split('\t');
    if (c.length !== COLUMNS.artist) throw new Error(`artist: expected ${COLUMNS.artist} columns, got ${c.length}`);
    const id = Number(c[0]);
    const name = text(c[2]) ?? '';
    const t = int(c[10]);
    const areaId = int(c[11]);
    const beginAreaId = int(c[17]);
    const key = mbNameKey(name);
    // The enrichment takes the first official site, Discogs page and profile per platform, so
    // order decides which one an artist gets: by type, then current before retired, then URL.
    // ws/2's own order can't be reproduced from the dump. Against it, on 255 searches, current
    // first chose the same link as ws/2 in 7 of 8 conflicts; in the eighth ws/2 served Franz
    // Ferdinand's retired .co.uk site.
    const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
    const kept = (relations.get(id) ?? [])
      .map(rel => ({ rel, url: urls.get(rel.urlId) ?? '' }))
      .filter(({ rel, url }) => url && keepLink(rel.type, url))
      .sort((a, b) => cmp(a.rel.type, b.rel.type) || cmp(Number(a.rel.ended), Number(b.rel.ended)) || cmp(a.rel.order, b.rel.order) || cmp(a.url, b.url));
    const links: MbIndexLink[] = kept.map(({ rel, url }) => ({ type: rel.type, url, ...(rel.ended ? { ended: true as const } : {}) }));
    const row: Omit<MbIndexRow, 'row_hash'> = {
      mbid: c[1],
      name,
      sort_name: text(c[3]) ?? name,
      disambiguation: text(c[13]) || null,
      type: t === null ? null : artistType.get(t) ?? null,
      name_key: key,
      alias_keys: [...(aliasKeys.get(id) ?? [])].filter(a => a !== key).sort(),
      area: areaId === null ? null : areas.get(areaId) ?? null,
      begin_area: beginAreaId === null ? null : areas.get(beginAreaId) ?? null,
      country: countryOf(areaId),
      first_release_year: artistYear.get(id) ?? null,
      links,
      release_titles: [...(artistTitles.get(id) ?? [])].sort(),
    };
    yield { ...row, row_hash: rowHash(row) };
  }
}
