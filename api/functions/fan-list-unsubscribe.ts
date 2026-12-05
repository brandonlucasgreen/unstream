// API endpoint: POST /api/fan-list/unsubscribe — leave an artist's list
// (docs/specs/artist-plan-spec.md, "Fan list").
//
// Two callers: the /fan-list/leave page ({ token } in the body), and mail clients doing RFC 8058
// one-click unsubscribe (token in the query, body `List-Unsubscribe=One-Click`). Honoured whatever
// the artist's plan state, and answered the same for a token that has already been used.

import { getClient } from './db';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';
import { hashToken, isTokenShaped } from './fan-list';
import { respond } from './tips-http';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ query, rawBody }: PublicRequest): Promise<EndpointResult> {
  let token: unknown = query.token;
  if (!token && rawBody) {
    try {
      token = (JSON.parse(rawBody) as { token?: unknown }).token;
    } catch {
      // A one-click body is form-encoded and carries no token; the query has it.
    }
  }
  if (!isTokenShaped(token)) return respond(400, { error: 'This link is incomplete' });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  try {
    const { data, error } = await client
      .from('fan_list_members')
      .select('id, status, artists!inner(name)')
      .eq('unsubscribe_token_hash', hashToken(token))
      .maybeSingle();
    if (error) throw new Error(`fan_list_members read failed: ${error.message}`);
    const row = data as { id: string; status: string; artists: { name: string } | { name: string }[] } | null;
    if (!row) return respond(404, { error: "This link doesn't match a list" });
    const artist = Array.isArray(row.artists) ? row.artists[0] : row.artists;

    if (row.status !== 'unsubscribed') {
      const { error: updateError } = await client
        .from('fan_list_members')
        .update({ status: 'unsubscribed', unsubscribed_at: new Date().toISOString(), confirm_token_hash: null })
        .eq('id', row.id);
      if (updateError) throw new Error(`fan_list_members update failed: ${updateError.message}`);
    }
    return respond(200, { ok: true, artistName: artist.name });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'fan-list-unsubscribe' } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'the unsubscribe link in fan list mail; a person follows it themselves' },
  // Mail clients post from no origin at all; the page posts from the site.
  cors: 'site',
  methods: ['POST'],
  auth: 'none',
  rateLimit: 'standard',
  // The one-click body is form-encoded, not JSON, so the handler reads the raw body itself.
  jsonBody: false,
}, handleRequest));
