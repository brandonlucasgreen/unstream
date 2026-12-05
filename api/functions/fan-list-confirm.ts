// API endpoint: POST /api/fan-list/confirm — { token } from the confirmation email
// (docs/specs/artist-plan-spec.md, "Fan list").
//
// The email links to the /fan-list/confirm page, which posts here, rather than confirming on a GET:
// mail scanners open links, and a scanner must not be able to put someone on a list. An artist whose
// plan has ended takes no one new, so a confirmation that arrives after that is refused.

import { getClient } from './db';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';
import { hasArtistPlan } from './artist-plan-db';
import { hashToken, isTokenShaped } from './fan-list';
import { respond } from './tips-http';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ body }: PublicRequest): Promise<EndpointResult> {
  if (!isTokenShaped(body.token)) return respond(400, { error: 'This link is incomplete' });

  const client = getClient();
  if (!client) return respond(500, { error: 'Database not configured' });

  try {
    const { data, error } = await client
      .from('fan_list_members')
      .select('id, artist_id, status, artists!inner(name, slug)')
      .eq('confirm_token_hash', hashToken(body.token))
      .maybeSingle();
    if (error) throw new Error(`fan_list_members read failed: ${error.message}`);
    const row = data as { id: string; artist_id: string; status: string; artists: { name: string; slug: string } | { name: string; slug: string }[] } | null;
    if (!row || row.status !== 'pending') return respond(404, { error: 'This link has been used or has expired' });
    const artist = Array.isArray(row.artists) ? row.artists[0] : row.artists;

    if (!(await hasArtistPlan(client, row.artist_id))) {
      return respond(409, { error: `${artist.name} isn't taking sign-ups any more`, artistName: artist.name, slug: artist.slug });
    }

    const { error: updateError } = await client
      .from('fan_list_members')
      .update({ status: 'confirmed', confirmed_at: new Date().toISOString(), confirm_token_hash: null })
      .eq('id', row.id)
      .eq('status', 'pending');
    if (updateError) throw new Error(`fan_list_members update failed: ${updateError.message}`);
    return respond(200, { ok: true, artistName: artist.name, slug: artist.slug });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'fan-list-confirm' } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'confirms a fan list signup from the emailed link; a person confirms it themselves' },
  cors: 'site',
  methods: ['POST'],
  auth: 'none',
  rateLimit: 'standard',
  jsonBody: true,
}, handleRequest));
