/**
 * Brings production's `acidnation_artists` in line with Acid Nation's artist sitemap. Run weekly by
 * .github/workflows/acidnation-index-refresh.yml; search reads the table (searchAcidNation in
 * api/functions/search-sources.ts) because Acid Nation has no search endpoint.
 *
 *   SUPABASE_DB_URL=postgres://… npx tsx scripts/acidnation-index-refresh.ts [--dry-run]
 *
 * A run reads the sitemap index, then every artist shard (4,095 artists in five shards on
 * 2026-12-12). It opens an artist's page, for the name in its og:title, only when the artist is new
 * or the sitemap's <lastmod> moved, so the first run reads ~4.1k pages and later runs a handful.
 * Pages are read one at a time with a pause between them. robots.txt allows all of this
 * (`User-agent: *`, `Allow: /`, Content-Signal `search=yes`).
 *
 * Never cache uncertainty, applied to a catalogue:
 * - A sitemap shard that fails aborts the run before anything is written: a partial sitemap
 *   would read as artists who left.
 * - A sitemap that shrank to under half the table aborts too: that is a broken sitemap, not an
 *   exodus.
 * - An artist page that 404s is an artist who left; one that fails any other way is retried once,
 *   then left as it was (a known artist keeps its row, a new one waits a week), and the run
 *   exits non-zero after writing everything it did learn, so the workflow opens an issue.
 * - Artists no longer in the sitemap are deleted.
 *
 * --dry-run reads the sitemap and up to 20 pages and prints what it would write, without a
 * database (SUPABASE_DB_URL is not needed).
 */
import pg from 'pg';
import {
  acidNationArtistSlug,
  parseAcidNationArtistName,
  parseSitemapEntries,
} from '../api/functions/search-parsers';
import { normalizeForComparison } from '../api/functions/search-utils';

const SITEMAP_INDEX = 'https://www.acidnation.com/sitemap';
const USER_AGENT = 'UnstreamBot/1.0 (+https://unstream.stream; catalogue of artist pages for search)';
const PAGE_PAUSE_MS = 400;
const FETCH_TIMEOUT_MS = 15_000;
const DRY_RUN_PAGE_LIMIT = 20;

const dryRun = process.argv.includes('--dry-run');
const connectionString = process.env.SUPABASE_DB_URL;
if (!dryRun && !connectionString) {
  console.error('usage: SUPABASE_DB_URL=… scripts/acidnation-index-refresh.ts [--dry-run]');
  process.exit(1);
}

const startedAt = Date.now();
const log = (msg: string) => console.log(`${((Date.now() - startedAt) / 1000).toFixed(1)}s  ${msg}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface SitemapArtist {
  slug: string;
  lastmod: string | null;
}

interface StoredArtist {
  slug: string;
  lastmod: string | null;
}

type PageOutcome =
  | { kind: 'found'; name: string }
  | { kind: 'gone' }
  | { kind: 'failed'; reason: string };

async function fetchText(url: string): Promise<Response> {
  return fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

/** Only Acid Nation's own sitemap shards are followed, whatever the index lists. */
function isArtistShardUrl(loc: string): boolean {
  try {
    const url = new URL(loc);
    return (url.hostname === 'acidnation.com' || url.hostname === 'www.acidnation.com')
      && /^\/sitemap\/artists\/\d+$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** Every artist in the sitemap. Throws on any failure: a partial list must never be written. */
async function readSitemap(): Promise<SitemapArtist[]> {
  const indexResponse = await fetchText(SITEMAP_INDEX);
  if (!indexResponse.ok) throw new Error(`sitemap index answered HTTP ${indexResponse.status}`);
  const shards = parseSitemapEntries(await indexResponse.text())
    .map((entry) => entry.loc)
    .filter(isArtistShardUrl)
    // The bare host answers with a redirect to www; ask www straight away.
    .map((loc) => loc.replace('://acidnation.com/', '://www.acidnation.com/'));
  if (shards.length === 0) throw new Error('sitemap index lists no artist shards');

  const artists = new Map<string, SitemapArtist>();
  for (const shard of shards) {
    const response = await fetchText(shard);
    if (!response.ok) throw new Error(`${new URL(shard).pathname} answered HTTP ${response.status}`);
    const entries = parseSitemapEntries(await response.text());
    if (entries.length === 0) throw new Error(`${new URL(shard).pathname} parsed to no entries`);
    for (const entry of entries) {
      const slug = acidNationArtistSlug(entry.loc);
      if (slug) artists.set(slug, { slug, lastmod: entry.lastmod });
    }
    log(`${new URL(shard).pathname}: ${entries.length} entries`);
    await sleep(PAGE_PAUSE_MS);
  }
  return [...artists.values()];
}

async function readArtistPage(slug: string): Promise<PageOutcome> {
  try {
    const response = await fetchText(`https://www.acidnation.com/artist/${encodeURIComponent(slug)}`);
    if (response.status === 404 || response.status === 410) return { kind: 'gone' };
    if (!response.ok) return { kind: 'failed', reason: `HTTP ${response.status}` };
    const name = parseAcidNationArtistName(await response.text());
    // A 200 without a name is a page we can't read (a challenge, a redesign), not a nameless artist.
    if (!name) return { kind: 'failed', reason: 'no og:title or title on the page' };
    return { kind: 'found', name };
  } catch (error) {
    return { kind: 'failed', reason: (error as Error).message };
  }
}

async function readArtistPageWithRetry(slug: string): Promise<PageOutcome> {
  const first = await readArtistPage(slug);
  if (first.kind !== 'failed') return first;
  await sleep(2000);
  return readArtistPage(slug);
}

const sitemap = await readSitemap();
log(`sitemap: ${sitemap.length} artists`);

const client = dryRun ? null : new pg.Client({ connectionString });
await client?.connect();
let failedPages = 0;
try {
  const stored = client
    ? (await client.query<StoredArtist>(
        "SELECT slug, to_char(lastmod, 'YYYY-MM-DD') AS lastmod FROM acidnation_artists",
      )).rows
    : [];
  const storedBySlug = new Map(stored.map((row) => [row.slug, row]));
  log(`table: ${stored.length} artists`);

  if (stored.length > 0 && sitemap.length < stored.length / 2) {
    throw new Error(`sitemap lists ${sitemap.length} artists but the table holds ${stored.length}; refusing to delete half`);
  }

  let toRead = sitemap.filter((artist) => {
    const known = storedBySlug.get(artist.slug);
    return !known || known.lastmod !== artist.lastmod;
  });
  if (dryRun) toRead = toRead.slice(0, DRY_RUN_PAGE_LIMIT);
  log(`pages to read: ${toRead.length}`);

  const found: { slug: string; name: string; lastmod: string | null }[] = [];
  const gone = new Set<string>();
  for (const [i, artist] of toRead.entries()) {
    const outcome = await readArtistPageWithRetry(artist.slug);
    if (outcome.kind === 'found') found.push({ slug: artist.slug, name: outcome.name, lastmod: artist.lastmod });
    else if (outcome.kind === 'gone') gone.add(artist.slug);
    else {
      failedPages++;
      console.warn(`  ${artist.slug}: ${outcome.reason}`);
    }
    if ((i + 1) % 250 === 0) log(`read ${i + 1}/${toRead.length} pages`);
    await sleep(PAGE_PAUSE_MS);
  }
  log(`pages: ${found.length} read, ${gone.size} gone, ${failedPages} failed`);

  if (!client) {
    for (const row of found) console.log(`  ${row.slug} → ${row.name} (${normalizeForComparison(row.name)})`);
  } else {
    await client.query('BEGIN');
    // New and changed artists, in batches of 500 so one statement stays small.
    for (let i = 0; i < found.length; i += 500) {
      const batch = found.slice(i, i + 500);
      await client.query(
        `INSERT INTO acidnation_artists (slug, name, name_norm, lastmod, last_seen)
         SELECT s, n, nn, lm, now()
         FROM unnest($1::text[], $2::text[], $3::text[], $4::date[]) AS t(s, n, nn, lm)
         ON CONFLICT (slug) DO UPDATE
           SET name = EXCLUDED.name, name_norm = EXCLUDED.name_norm,
               lastmod = EXCLUDED.lastmod, last_seen = now()`,
        [
          batch.map((row) => row.slug),
          batch.map((row) => row.name),
          batch.map((row) => normalizeForComparison(row.name)),
          batch.map((row) => row.lastmod),
        ],
      );
    }
    // Still listed, page not re-read: only seen again.
    const present = sitemap.map((artist) => artist.slug).filter((slug) => !gone.has(slug));
    await client.query('UPDATE acidnation_artists SET last_seen = now() WHERE slug = ANY($1::text[])', [present]);
    // Left the sitemap, or listed but their page is gone.
    const deleted = await client.query('DELETE FROM acidnation_artists WHERE NOT (slug = ANY($1::text[]))', [present]);
    await client.query('COMMIT');
    log(`wrote ${found.length}, deleted ${deleted.rowCount ?? 0}`);

    const { rows } = await client.query<{ n: string }>('SELECT count(*)::text AS n FROM acidnation_artists');
    log(`table now: ${rows[0].n} artists`);
  }
} catch (error) {
  await client?.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client?.end();
}

if (failedPages > 0) {
  console.error(`${failedPages} artist pages could not be read; they keep their old rows and are retried next run`);
  process.exit(1);
}
