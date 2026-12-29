// API endpoint: POST /api/fan-list/signup — a fan asks to join an artist's list
// (docs/specs/artist-plan-spec.md, "Fan list").
//
//   { slug, email, releaseId? }  →  always { ok: true } once the address is well-formed
//
// Only for an artist whose plan includes the fan list (hasFanList: the later $5 plan). The answer is the same whether the address is new, pending,
// confirmed or unsubscribed, so the form can't be used to learn who is on a list. A pending address
// gets at most one confirmation email per ten minutes, and the strict per-IP limit applies, so the
// form can't be used to flood someone's inbox. An address that left the list can join again, but
// only by confirming again.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient } from './db';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';
import { hasFanList } from './artist-plan-db';
import { sendTransactionalEmail } from '../lib/resend';
import {
  CONFIRM_RESEND_MS,
  hashToken,
  newToken,
  normalizeEmail,
  oneClickUnsubscribeUrl,
  renderConfirmEmail,
} from './fan-list';
import { respond } from './tips-http';
import { Sentry, withSentry } from '../lib/sentry';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENT = { ok: true };

interface MemberRow {
  id: string;
  status: 'pending' | 'confirmed' | 'unsubscribed';
  confirm_sent_at: string | null;
}

async function handleRequest({ body }: PublicRequest): Promise<EndpointResult> {
  const email = normalizeEmail(body.email);
  if (!email) return respond(400, { error: 'Enter a valid email address' });
  const slug = typeof body.slug === 'string' ? body.slug : '';
  if (!slug || slug.length > 200) return respond(400, { error: 'Unknown artist' });
  const releaseId = typeof body.releaseId === 'string' && UUID_REGEX.test(body.releaseId) ? body.releaseId : null;

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  try {
    const { data: artist, error } = await client.from('artists').select('id, name').eq('slug', slug).maybeSingle();
    if (error) throw new Error(`artist read failed: ${error.message}`);
    if (!artist) return respond(404, { error: 'Unknown artist' });
    const { id: artistId, name } = artist as { id: string; name: string };
    if (!(await hasFanList(client, artistId))) return respond(409, { error: `${name} isn't taking sign-ups` });

    await signUp(client, { artistId, artistName: name, email, releaseId });
    return respond(200, SENT);
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'fan-list-signup' } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

async function signUp(
  client: SupabaseClient,
  { artistId, artistName, email, releaseId }: { artistId: string; artistName: string; email: string; releaseId: string | null },
) {
  const { data: found, error: readError } = await client
    .from('fan_list_members')
    .select('id, status, confirm_sent_at')
    .eq('artist_id', artistId)
    .eq('email', email)
    .maybeSingle();
  if (readError) throw new Error(`fan_list_members read failed: ${readError.message}`);
  const existing = found as MemberRow | null;

  if (existing?.status === 'confirmed') return;
  if (existing?.status === 'pending' && existing.confirm_sent_at
    && Date.now() - new Date(existing.confirm_sent_at).getTime() < CONFIRM_RESEND_MS) return;

  // A release only counts as the source if it is this artist's.
  let source: 'artist_page' | 'release_page' = 'artist_page';
  let release: string | null = null;
  if (releaseId) {
    const { data } = await client.from('releases').select('id').eq('id', releaseId).eq('artist_id', artistId).maybeSingle();
    if (data) {
      source = 'release_page';
      release = releaseId;
    }
  }

  const confirmToken = newToken();
  const unsubscribeToken = newToken();
  const fields = {
    status: 'pending' as const,
    confirm_token_hash: hashToken(confirmToken),
    unsubscribe_token_hash: hashToken(unsubscribeToken),
    confirm_sent_at: new Date().toISOString(),
    source,
    release_id: release,
    confirmed_at: null,
    unsubscribed_at: null,
  };
  const { error: writeError } = existing
    ? await client.from('fan_list_members').update(fields).eq('id', existing.id)
    : await client.from('fan_list_members').insert({ artist_id: artistId, email, ...fields });
  if (writeError) {
    // Two sign-ups for the same address at once: the first one's email is on its way.
    if (writeError.code === '23505') return;
    throw new Error(`fan_list_members write failed: ${writeError.message}`);
  }

  const message = renderConfirmEmail(artistName, confirmToken, unsubscribeToken);
  const sent = await sendTransactionalEmail({
    to: email,
    ...message,
    headers: {
      'List-Unsubscribe': `<${oneClickUnsubscribeUrl(unsubscribeToken)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  });
  // sendTransactionalEmail reports its own failures. Clearing confirm_sent_at lets the fan try
  // again at once rather than wait out the resend window for an email that never went.
  if (!sent.ok) await client.from('fan_list_members').update({ confirm_sent_at: null }).eq('artist_id', artistId).eq('email', email);
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "subscribes an email address to an artist's fan list; a person signs up themselves" },
  cors: 'site',
  methods: ['POST'],
  auth: 'none',
  rateLimit: 'strict',
  jsonBody: true,
}, handleRequest));
