// API endpoint: /api/artist-fans — an artist's fan list (docs/specs/artist-plan-spec.md)
//
//   GET ?slug=               counts, and the confirmed fans (newest first)
//   GET ?slug=&format=csv    the confirmed fans as a CSV download
//   DELETE { slug, id }      remove a fan from the list
//
// Only confirmed fans are ever shown: an address that never confirmed, or left, is not the
// artist's to see. Open after the plan ends, so an artist can always take their list with them.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, readAllPages, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { respond } from './tips-http';
import { Sentry, withSentry } from '../lib/sentry';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FanRow {
  id: string;
  email: string;
  source: string;
  confirmed_at: string | null;
}

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  if (!(await artistPlanOpenTo(user.email))) return respond(403, { error: "The artist plan isn't open yet" });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  const slug = String((method === 'GET' ? query.slug : body.slug) ?? '');
  const owned = await resolveOwnedArtist(slug, user.userId);
  if (!owned.ok) return respond(owned.status, { error: owned.error });
  const artistId = owned.artistId!;

  try {
    if (method === 'DELETE') return await removeFan(client, artistId, body);
    const fans = await readConfirmed(client, artistId);
    if (query.format === 'csv') {
      return {
        status: 200,
        raw: toCsv(fans),
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${slug}-fans.csv"`,
          'Cache-Control': 'private, no-store',
        },
      };
    }
    const [{ count: pending, error: pendingError }, onPlan] = await Promise.all([
      client.from('fan_list_members').select('id', { count: 'exact', head: true }).eq('artist_id', artistId).eq('status', 'pending'),
      hasArtistPlan(client, artistId),
    ]);
    if (pendingError) throw new Error(`fan_list_members count failed: ${pendingError.message}`);
    return respond(200, {
      artistName: owned.artistName,
      onPlan,
      confirmed: fans.length,
      pending: pending ?? 0,
      fans: fans.map(f => ({ id: f.id, email: f.email, source: f.source, joinedAt: f.confirmed_at })),
    });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `artist-fans.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

async function readConfirmed(client: SupabaseClient, artistId: string): Promise<FanRow[]> {
  const read = await readAllPages<FanRow>(
    (from, to) => client
      .from('fan_list_members')
      .select('id, email, source, confirmed_at')
      .eq('artist_id', artistId)
      .eq('status', 'confirmed')
      .order('confirmed_at', { ascending: false })
      .range(from, to),
    'fan list',
  );
  if (!read.ok) throw new Error(read.reason);
  return read.rows;
}

/** One CSV field. A leading =, +, - or @ is defused so a spreadsheet never runs it as a formula. */
export function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(fans: FanRow[]): string {
  const lines = ['email,joined,source'];
  for (const fan of fans) {
    lines.push([fan.email, fan.confirmed_at ?? '', fan.source].map(csvField).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

async function removeFan(client: SupabaseClient, artistId: string, body: Record<string, unknown>) {
  const id = typeof body.id === 'string' ? body.id : '';
  if (!UUID_REGEX.test(id)) return respond(400, { error: 'Invalid fan' });
  const { error } = await client.from('fan_list_members').delete().eq('id', id).eq('artist_id', artistId);
  if (error) throw new Error(`fan_list_members delete failed: ${error.message}`);
  return respond(200, { ok: true });
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'DELETE'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
