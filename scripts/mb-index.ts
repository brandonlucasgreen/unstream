/**
 * Load or refresh the MusicBrainz artist index in a local, on-disk PGlite database from an
 * extracted core dump, and report what it wrote, how long it took and how big it is: a trial of a
 * new dump, or of a change to the row builder, before production's refresh
 * (scripts/mb-index-refresh.ts) meets it. Nothing here touches production.
 *
 *   node --max-old-space-size=16000 --import tsx scripts/mb-index.ts <mbdump dir> <pglite dir>
 *
 * Run it once on an older dump, then again on a newer one: the second run writes only the
 * artists that changed, which is the number each production refresh would cost.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readMbIndexRows } from './mb-index-rows';
import { syncMbIndex, type Queryable } from './mb-index-sync';

const [dumpDir, dataDir] = process.argv.slice(2);
if (!dumpDir || !dataDir) {
  console.error('usage: scripts/mb-index.ts <mbdump dir> <pglite dir>');
  process.exit(1);
}

const startedAt = Date.now();
const log = (msg: string) => console.log(`${((Date.now() - startedAt) / 1000).toFixed(1)}s  ${msg}`);

const db = await PGlite.create(dataDir, { extensions: { pg_trgm } });
await db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm');
// The production migration, less its REVOKEs (PGlite has no anon or authenticated roles).
const migration = readFileSync(new URL('../supabase/migrations/20261201160000_mb-artist-index.sql', import.meta.url), 'utf8');
await db.exec(migration.replace(/^REVOKE .*$/gm, ''));
const queryable: Queryable = { query: (sql, params) => db.query(sql, params) };

const stats = await syncMbIndex(queryable, readMbIndexRows(dumpDir, log), log);
log(`sync done: ${JSON.stringify(stats)}`);

await db.exec('VACUUM ANALYZE mb_artist_index');
const { rows } = await db.query<{ total: string; heap: string; indexes: string; rows: number }>(`
  SELECT pg_size_pretty(pg_total_relation_size('mb_artist_index')) AS total,
         pg_size_pretty(pg_table_size('mb_artist_index')) AS heap,
         pg_size_pretty(pg_indexes_size('mb_artist_index')) AS indexes,
         (SELECT count(*)::int FROM mb_artist_index) AS rows`);
log(`size: ${JSON.stringify(rows[0])}`);
await db.close();
