// Custom domains for the artist plan (docs/specs/artist-plan-spec.md, "Custom domains"): the
// rules shared by the functions, the web app and the Cloudflare Worker in workers/custom-domains.

/** The site's own domain. Never registrable as an artist's custom domain, nor anything under it. */
export const SITE_HOSTNAME = 'unstream.stream';

/**
 * Where an artist points their CNAME. A proxied record on the unstream.stream zone that leads to
 * the Cloudflare for SaaS fallback origin; overridable with CUSTOM_DOMAIN_CNAME_TARGET.
 */
export const DEFAULT_CNAME_TARGET = 'domains.unstream.stream';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A hostname as an artist typed it, cleaned up ("https://Music.Band.com/" → "music.band.com"), or
 * null when it can't be a custom domain: not a hostname, an IP address, a single label, or
 * unstream.stream itself or anything under it.
 */
export function normalizeCustomHostname(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  host = host.split(/[/?#]/, 1)[0];
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  if (host.length < 4 || host.length > 253) return null;
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every(label => LABEL.test(label))) return null;
  // The last label is a TLD: letters only (also rules out a bare IPv4 address).
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1])) return null;
  if (host === SITE_HOSTNAME || host.endsWith(`.${SITE_HOSTNAME}`)) return null;
  return host;
}

/**
 * What the Worker does with a request to an artist's domain:
 *   'page'     the artist's page: the root, and nothing else, serves it
 *   'proxy'    what the page itself loads (the app's files and its API calls), fetched from
 *              unstream.stream at the same path
 *   'redirect' everything else: the same path on unstream.stream, so a link on the page to a
 *              release or another artist leaves the artist's domain for Unstream's
 */
export type CustomDomainRoute = 'page' | 'proxy' | 'redirect';

export function routeCustomDomainPath(pathname: string): CustomDomainRoute {
  if (pathname === '/' || pathname === '') return 'page';
  if (pathname.startsWith('/api/') || pathname.startsWith('/assets/')) return 'proxy';
  // Files at the site's root the page loads by name: icons, the manifest, fonts, build-id.json.
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  if (/\.[a-z0-9]{1,12}$/i.test(last)) return 'proxy';
  return 'redirect';
}
