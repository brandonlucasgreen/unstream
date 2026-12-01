/**
 * Brings `mb_artist_index` in line with a MusicBrainz dump while writing only what changed:
 * reads every stored (mbid, row_hash), upserts the rows whose hash differs, deletes the artists the
 * dump no longer has (merged or removed upstream). Unchanged artists are never written, which is
 * what keeps a twice-weekly refresh inside Supabase's disk IO budget.
 *
 * Written against a bare `query(sql, params)` so the same code runs on PGlite (the prototype) and
 * on a node-postgres client (production).
 */
import type { MbIndexRow } from './mb-index-rows';

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface SyncStats {
  existing: number;
  seen: number;
  inserted: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

const PAGE = 50_000;
const BATCH = 2_000;

// Every column, in one place, so the upsert and its recordset type can't drift apart.
const COLUMNS: [keyof MbIndexRow, string][] = [
  ['mbid', 'uuid'], ['name', 'text'], ['sort_name', 'text'], ['disambiguation', 'text'], ['type', 'text'],
  ['name_key', 'text'], ['alias_keys', 'text[]'], ['area', 'jsonb'],
  ['begin_area', 'jsonb'], ['country', 'text'], ['first_release_year', 'smallint'], ['links', 'jsonb'],
  ['release_titles', 'text[]'], ['row_hash', 'bigint'],
];
const names = COLUMNS.map(([c]) => c).join(', ');
const UPSERT = `
  INSERT INTO mb_artist_index (${names}, updated_at)
  SELECT ${names}, now() FROM jsonb_to_recordset($1::jsonb) AS r(${COLUMNS.map(([c, t]) => `${c} ${t}`).join(', ')})
  ON CONFLICT (mbid) DO UPDATE SET ${COLUMNS.filter(([c]) => c !== 'mbid').map(([c]) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = now()`;

async function storedHashes(db: Queryable): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { rows } = await db.query<{ mbid: string; row_hash: string }>(
      'SELECT mbid::text AS mbid, row_hash::text AS row_hash FROM mb_artist_index WHERE mbid > $1::uuid ORDER BY mbid LIMIT $2',
      [after, PAGE],
    );
    for (const r of rows) hashes.set(r.mbid, r.row_hash);
    if (rows.length < PAGE) return hashes;
    after = rows[rows.length - 1].mbid;
  }
}

export async function syncMbIndex(
  db: Queryable,
  rows: AsyncIterable<MbIndexRow>,
  log: (msg: string) => void = () => {},
): Promise<SyncStats> {
  const stored = await storedHashes(db);
  const stats: SyncStats = { existing: stored.size, seen: 0, inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
  log(`stored rows: ${stored.size}`);

  let batch: MbIndexRow[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await db.query(UPSERT, [JSON.stringify(batch)]);
    batch = [];
  };

  for await (const row of rows) {
    stats.seen++;
    const previous = stored.get(row.mbid);
    stored.delete(row.mbid);
    if (previous === row.row_hash) {
      stats.unchanged++;
      continue;
    }
    if (previous === undefined) stats.inserted++; else stats.updated++;
    batch.push(row);
    if (batch.length >= BATCH) await flush();
    if (stats.seen % 500_000 === 0) log(`${stats.seen} seen, ${stats.inserted} new, ${stats.updated} changed`);
  }
  await flush();

  // A dump that came back nearly empty would otherwise wipe the table.
  if (stats.seen < stats.existing * 0.9) {
    throw new Error(`dump has ${stats.seen} artists against ${stats.existing} stored — refusing to delete ${stored.size}`);
  }
  const gone = [...stored.keys()];
  for (let i = 0; i < gone.length; i += BATCH) {
    await db.query('DELETE FROM mb_artist_index WHERE mbid = ANY($1::uuid[])', [gone.slice(i, i + BATCH)]);
  }
  stats.deleted = gone.length;
  return stats;
}
