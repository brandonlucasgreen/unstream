/**
 * Brings production's `mb_artist_index` in line with an extracted MusicBrainz core dump, writing
 * only the artists that changed. Run twice a week by .github/workflows/mb-index-refresh.yml, which
 * downloads the dump; the first run loads all ~3M artists, later ones a few thousand.
 *
 *   SUPABASE_DB_URL=postgres://… node --max-old-space-size=12288 --import tsx scripts/mb-index-refresh.ts <mbdump dir>
 *
 * To try a dump without touching production, scripts/mb-index.ts does the same into a local PGlite.
 */
import pg from 'pg';
import { readMbIndexRows } from './mb-index-rows';
import { syncMbIndex, type Queryable } from './mb-index-sync';

const [dumpDir] = process.argv.slice(2);
const connectionString = process.env.SUPABASE_DB_URL;
if (!dumpDir || !connectionString) {
  console.error('usage: SUPABASE_DB_URL=… scripts/mb-index-refresh.ts <mbdump dir>');
  process.exit(1);
}

const startedAt = Date.now();
const log = (msg: string) => console.log(`${((Date.now() - startedAt) / 1000).toFixed(1)}s  ${msg}`);

const client = new pg.Client({ connectionString });
await client.connect();
try {
  // The first load's batches each update four indexes, and the database's default statement
  // timeout (2 minutes) is sized for search, not for this.
  await client.query("SET statement_timeout = '10min'");
  const db: Queryable = {
    query: async <T>(sql: string, params?: unknown[]) => ({ rows: (await client.query(sql, params)).rows as T[] }),
  };

  const stats = await syncMbIndex(db, readMbIndexRows(dumpDir, log), log);
  log(`sync done: ${JSON.stringify(stats)}`);

  // Marks the pages all-visible, which is what lets the next refresh read every row's hash from
  // the primary key's index alone, and refreshes the planner's statistics. After the first load
  // this only visits the pages the refresh just wrote.
  await client.query('VACUUM (ANALYZE) mb_artist_index');
  const { rows } = await client.query<{ total: string; rows: string }>(`
    SELECT pg_size_pretty(pg_total_relation_size('mb_artist_index')) AS total,
           (SELECT count(*) FROM mb_artist_index)::text AS rows`);
  log(`table now: ${rows[0].rows} artists, ${rows[0].total}`);
} finally {
  await client.end();
}
