// API endpoint: GET /api/custom-domain/resolve?host= — which artist page an artist's domain serves.
// Called by the Cloudflare Worker in workers/custom-domains, for every page view on a custom domain
// it hasn't cached.
//
// Answers { slug, branding, css, surface } only while the domain is live on Cloudflare and its artist is on the plan;
// otherwise 404, and the Worker sends the visitor to unstream.stream. Public on purpose: anyone who
// visits the domain sees which page it serves. CDN-cached for five minutes under
// `custom-domain-<host>`, purged when the domain is disconnected or its branding or colors change.

import { getClient } from './db';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';
import { hasArtistPlan } from './artist-plan-db';
import { isDomainLive } from './custom-domain-db';
import { getPageStyle } from './page-style-db';
import { pageStyleCss, pageSurface, type PageStyle } from '../shared/page-style';
import { normalizeCustomHostname } from '../shared/custom-domain';
import { Sentry, withSentry } from '../lib/sentry';

async function handleRequest({ query }: PublicRequest): Promise<EndpointResult> {
  const host = normalizeCustomHostname(query.host);
  if (!host) return { status: 400, body: { error: 'Invalid host' } };

  const client = getClient();
  if (!client) return { status: 503, body: { error: 'Database not configured' } };

  try {
    const { data, error } = await client
      .from('artist_custom_domains')
      .select('artist_id, status, ssl_status, hide_branding, artists!inner(slug)')
      .eq('hostname', host)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { artist_id: string; status: string; ssl_status: string | null; hide_branding: boolean | null; artists: { slug: string } | { slug: string }[] } | null;
    const cache = {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'CDN-Cache-Control': 's-maxage=300',
      'Cache-Tag': `custom-domain-${host}`,
    };
    if (!row || !isDomainLive(row) || !(await hasArtistPlan(client, row.artist_id))) {
      return { status: 404, body: { error: 'Not a live custom domain' }, headers: cache };
    }
    const artist = Array.isArray(row.artists) ? row.artists[0] : row.artists;
    const branding = !row.hide_branding;

    // The artist's colors are decoration: a failed read serves the page in the default look, but
    // that answer isn't stored by the CDN or the Worker, so the next view asks again.
    let style: PageStyle = { accentColor: null, backgroundColor: null };
    let headers = cache;
    try {
      style = await getPageStyle(client, row.artist_id);
    } catch (err) {
      Sentry.captureException(err, { extra: { context: 'custom-domain-resolve.style' } });
      headers = { ...cache, 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' };
    }
    // `branding`: whether the Worker keeps Unstream's header, footer and name on the domain's pages.
    // `css` and `surface`: the artist's colors, for the Worker to put on the page. It writes `css`
    // into a <style>, so it only ever comes from pageStyleCss, which builds it from constants.
    return {
      status: 200,
      body: { slug: artist.slug, branding, css: pageStyleCss(style, { wholePage: !branding }), surface: pageSurface(style) },
      headers,
    };
  } catch (err) {
    // A 503 is never cached by the Worker, so the next view asks again.
    Sentry.captureException(err, { extra: { context: 'custom-domain-resolve' } });
    return { status: 503, body: { error: 'Try again' } };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "the custom-domain Worker's hostname lookup, nothing a person asks" },
  cors: 'none',
  methods: ['GET'],
  auth: 'none',
  // Only the Worker calls it, from Cloudflare's network, for hostnames Cloudflare already routes
  // to us; and the CDN answers most calls. One indexed read when it doesn't.
  rateLimit: 'none',
  jsonBody: false,
}, handleRequest));
