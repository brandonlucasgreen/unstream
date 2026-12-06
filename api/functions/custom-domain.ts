// API endpoint: /api/custom-domain — an artist's own domain for their page
// (docs/specs/artist-plan-spec.md, "Custom domains")
//
//   GET ?slug=            the domain and where it stands (re-read from Cloudflare until it's live)
//   POST   { slug, hostname }   connect a domain (artist plan required; one per artist)
//   PUT    { slug, hideBranding }   show or hide Unstream's header, footer and name on the domain
//   DELETE { slug }             disconnect it: removed from Cloudflare at once
//
// The artist points a CNAME at the target this returns; Cloudflare then validates the hostname and
// issues its certificate over HTTP, and the Worker in workers/custom-domains serves the page there.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient, resolveOwnedArtist } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { artistPlanOpenTo, hasArtistPlan } from './artist-plan-db';
import { CloudflareError, cloudflareConfigured, createCustomHostname, deleteCustomHostname } from './cloudflare-saas';
import { applyHostnameState, getCustomDomain, isDomainLive, refreshCustomDomain, type CustomDomainRow } from './custom-domain-db';
import { purgeCacheTags } from './purge-cache';
import { respond } from './tips-http';
import { DEFAULT_CNAME_TARGET, normalizeCustomHostname } from '../shared/custom-domain';
import { Sentry, withSentry } from '../lib/sentry';

export function cnameTarget(): string {
  return process.env.CUSTOM_DOMAIN_CNAME_TARGET || DEFAULT_CNAME_TARGET;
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
    // The artist's name for the page heading: this tab can be the first page opened.
    if (method === 'GET') return respond(200, { ...(await readDomain(client, artistId)), artistName: owned.artistName });
    if (method === 'POST') return await connectDomain(client, artistId, user.userId, body.hostname);
    if (method === 'PUT') return await setBranding(client, artistId, body.hideBranding);
    return await disconnectDomain(client, artistId);
  } catch (err) {
    Sentry.captureException(err, { extra: { context: `custom-domain.${method}` } });
    return respond(500, { error: 'Something went wrong. Try again.' });
  }
}

function present(row: CustomDomainRow | null, onPlan: boolean) {
  return {
    available: cloudflareConfigured(),
    cnameTarget: cnameTarget(),
    onPlan,
    domain: row
      ? {
          hostname: row.hostname,
          live: isDomainLive(row),
          // What the artist sees: waiting on their DNS, Cloudflare checking, live, or a problem.
          state: isDomainLive(row) ? 'live' : row.status === 'blocked' || row.status === 'moved' ? 'problem' : 'pending',
          errors: row.verification_errors ?? [],
          hideBranding: row.hide_branding === true,
        }
      : null,
  };
}

async function readDomain(client: SupabaseClient, artistId: string) {
  const [stored, onPlan] = await Promise.all([getCustomDomain(client, artistId), hasArtistPlan(client, artistId)]);
  let row = stored;
  if (row && cloudflareConfigured()) {
    try {
      row = await refreshCustomDomain(client, row);
    } catch (err) {
      // Shown as last known; the next look asks again.
      Sentry.captureException(err, { extra: { context: 'custom-domain.refresh' } });
    }
  }
  return present(row, onPlan);
}

async function connectDomain(client: SupabaseClient, artistId: string, userId: string, input: unknown) {
  const hostname = normalizeCustomHostname(input);
  if (!hostname) return respond(400, { error: 'Enter a domain like music.yourband.com' });
  if (!cloudflareConfigured()) return respond(503, { error: "Custom domains aren't available right now" });
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Custom domains come with the artist plan' });

  const existing = await getCustomDomain(client, artistId);
  if (existing) return respond(409, { error: 'Disconnect the current domain first' });

  const { data: taken, error: takenError } = await client.from('artist_custom_domains').select('artist_id').eq('hostname', hostname).maybeSingle();
  if (takenError) throw new Error(`artist_custom_domains read failed: ${takenError.message}`);
  if (taken) return respond(409, { error: 'That domain is already connected to an Unstream page' });

  // The row first, so a second request for the same name loses on the unique index before it
  // reaches Cloudflare.
  const { error: insertError } = await client.from('artist_custom_domains').insert({ artist_id: artistId, hostname, user_id: userId });
  if (insertError) {
    if (insertError.code === '23505') return respond(409, { error: 'That domain is already connected to an Unstream page' });
    throw new Error(`artist_custom_domains insert failed: ${insertError.message}`);
  }

  let remote;
  try {
    remote = await createCustomHostname(hostname);
  } catch (err) {
    await client.from('artist_custom_domains').delete().eq('artist_id', artistId);
    // Cloudflare refuses some names outright (one already on another Cloudflare account, a name it
    // won't issue for). Its message says why, so the artist gets it.
    if (err instanceof CloudflareError && err.status >= 400 && err.status < 500) return respond(422, { error: err.message });
    throw err;
  }

  const { error: idError } = await client
    .from('artist_custom_domains')
    .update({ cloudflare_hostname_id: remote.id })
    .eq('artist_id', artistId);
  if (idError) throw new Error(`artist_custom_domains update failed: ${idError.message}`);
  const row = await applyHostnameState(client, { ...(await getCustomDomain(client, artistId))!, cloudflare_hostname_id: remote.id }, remote);
  return respond(200, present(row, true));
}

// A plan perk like the domain itself: without the plan the domain doesn't serve at all, so the
// check here only stops a lapsed artist changing a setting that has no effect.
async function setBranding(client: SupabaseClient, artistId: string, input: unknown) {
  if (typeof input !== 'boolean') return respond(400, { error: 'hideBranding must be true or false' });
  const row = await getCustomDomain(client, artistId);
  if (!row) return respond(404, { error: 'Connect a domain first' });
  if (!(await hasArtistPlan(client, artistId))) return respond(402, { error: 'Custom domains come with the artist plan' });
  const { error } = await client
    .from('artist_custom_domains')
    .update({ hide_branding: input, updated_at: new Date().toISOString() })
    .eq('artist_id', artistId);
  if (error) throw new Error(`artist_custom_domains update failed: ${error.message}`);
  // The resolve answer carries the setting; the Worker's own copy expires within five minutes.
  await purgeCacheTags([`custom-domain-${row.hostname}`], 'CustomDomain');
  return respond(200, present({ ...row, hide_branding: input }, true));
}

async function disconnectDomain(client: SupabaseClient, artistId: string) {
  const row = await getCustomDomain(client, artistId);
  if (!row) return respond(200, present(null, await hasArtistPlan(client, artistId)));
  if (row.cloudflare_hostname_id) await deleteCustomHostname(row.cloudflare_hostname_id);
  const { error } = await client.from('artist_custom_domains').delete().eq('artist_id', artistId);
  if (error) throw new Error(`artist_custom_domains delete failed: ${error.message}`);
  await purgeCacheTags([`custom-domain-${row.hostname}`], 'CustomDomain');
  return respond(200, present(null, await hasArtistPlan(client, artistId)));
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'account',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  auth: 'bearer',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
