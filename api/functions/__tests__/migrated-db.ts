// The real schema in a throwaway Postgres (PGlite), and enough of the Supabase client to run
// functions against it. For tests whose subject is the schema itself: what a foreign key deletes,
// what it refuses, what no key covers. Everything else is quicker with fake-supabase.ts.

import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const MIGRATIONS = new URL('../../../supabase/migrations/', import.meta.url);

/** What Supabase provides before the first migration runs: roles, auth, and pg_cron as a no-op. */
const SUPABASE = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA extensions;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text UNIQUE,
    encrypted_password text,
    raw_user_meta_data jsonb,
    raw_app_meta_data jsonb,
    email_confirmed_at timestamptz,
    confirmed_at timestamptz,
    last_sign_in_at timestamptz,
    banned_until timestamptz,
    created_at timestamptz DEFAULT now(),
    updated_at timestamptz DEFAULT now(),
    deleted_at timestamptz
  );
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
  CREATE SCHEMA cron;
  CREATE TABLE cron.job (jobid bigint, jobname text, schedule text, command text);
  CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint';
  CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
`;

/** Every migration, in order. A migration that fails here throws, naming itself. */
export async function migratedDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(SUPABASE);
  for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(new URL(file, MIGRATIONS), 'utf8')
      .replace(/^\s*CREATE EXTENSION[^;]*pg_cron[^;]*;/gim, '');
    try {
      await db.exec(sql);
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return db;
}

type Result = { data: unknown; error: { message: string; code?: string } | null; count: number | null };

/** PostgREST's query builder over a PGlite, for the calls the code under test makes. */
export function supabaseOver(db: PGlite) {
  const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

  const from = (table: string) => {
    const params: unknown[] = [];
    const bind = (value: unknown) => `$${params.push(value)}`;
    const where: string[] = [];
    let columns = '*';
    let verb: (() => string) | null = null;
    let tail = '';
    let returning = false;
    let single = false;

    const condition = (column: string, operator: string, value: unknown) => {
      where.push(`${ident(column)} ${operator} ${bind(value)}`);
      return builder;
    };
    const values = (row: Record<string, unknown>) =>
      `INSERT INTO ${ident(table)} (${Object.keys(row).map(ident).join(', ')}) VALUES (${Object.values(row).map(bind).join(', ')})`;

    const run = async (): Promise<Result> => {
      // The verb binds its own parameters after the filters', which Postgres doesn't mind.
      const filter = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const sql = verb
        ? `${verb()}${filter}${returning ? ` RETURNING ${columns}` : ''}`
        : `SELECT ${columns} FROM ${ident(table)}${filter}${tail}`;
      try {
        const result = await db.query(sql, params);
        const rows = verb && !returning ? null : result.rows;
        return { data: single ? (rows?.[0] ?? null) : rows, error: null, count: result.affectedRows ?? null };
      } catch (error) {
        const { message, code } = error as { message: string; code?: string };
        return { data: null, error: { message, code }, count: null };
      }
    };

    const builder = {
      select(list = '*') { columns = list; returning = true; return builder; },
      insert(row: Record<string, unknown>) { verb = () => values(row); return builder; },
      upsert(row: Record<string, unknown>, { onConflict }: { onConflict: string }) {
        verb = () => `${values(row)} ON CONFLICT (${onConflict}) DO UPDATE SET ${Object.keys(row).map(c => `${ident(c)} = EXCLUDED.${ident(c)}`).join(', ')}`;
        return builder;
      },
      update(patch: Record<string, unknown>) {
        verb = () => `UPDATE ${ident(table)} SET ${Object.entries(patch).map(([c, v]) => `${ident(c)} = ${bind(v)}`).join(', ')}`;
        return builder;
      },
      delete() { verb = () => `DELETE FROM ${ident(table)}`; return builder; },
      eq: (column: string, value: unknown) => condition(column, '=', value),
      gte: (column: string, value: unknown) => condition(column, '>=', value),
      like: (column: string, value: unknown) => condition(column, 'LIKE', value),
      is(column: string, _value: null) { where.push(`${ident(column)} IS NULL`); return builder; },
      not(column: string, _operator: 'is', _value: null) { where.push(`${ident(column)} IS NOT NULL`); return builder; },
      /** `column.is.null` and `column.lte.value` only: what the code under test asks for. */
      or(filters: string) {
        where.push(`(${filters.split(',').map(filter => {
          const [, column, operator, value] = /^(\w+)\.(is|lte)\.(.+)$/.exec(filter)!;
          return operator === 'is' ? `${ident(column)} IS NULL` : `${ident(column)} <= ${bind(value)}`;
        }).join(' OR ')})`);
        return builder;
      },
      in(column: string, list: unknown[]) {
        where.push(list.length ? `${ident(column)} IN (${list.map(bind).join(', ')})` : 'false');
        return builder;
      },
      order(column: string) { tail = ` ORDER BY ${ident(column)}${tail}`; return builder; },
      limit(n: number) { tail += ` LIMIT ${n}`; return builder; },
      maybeSingle() { single = true; return builder; },
      single() { single = true; return builder; },
      then: (resolve: (r: Result) => unknown, reject?: (e: unknown) => unknown) => run().then(resolve, reject),
    };
    return builder;
  };

  const notFound = { status: 404, code: 'user_not_found', message: 'User not found' };
  return {
    from,
    auth: {
      admin: {
        async deleteUser(id: string) {
          const { affectedRows } = await db.query('DELETE FROM auth.users WHERE id = $1', [id]);
          return { data: null, error: affectedRows ? null : notFound };
        },
        async getUserById(id: string) {
          const { rows } = await db.query('SELECT id, email FROM auth.users WHERE id = $1', [id]);
          return rows[0] ? { data: { user: rows[0] }, error: null } : { data: { user: null }, error: notFound };
        },
      },
    },
  };
}
