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
 *   'page'        the artist's page: the root serves it
 *   'release'     one of the artist's release pages: `/<release>` serves unstream.stream's
 *                 `/a/<artist>/<release>`, when the artist has one by that name
 *   'artist-path' an unstream.stream artist address (`/a/...`): this artist's own page and
 *                 releases move to their place on the domain, anyone else's go to unstream.stream
 *   'proxy'       what the pages themselves load (the app's files, its API calls, the release
 *                 feeds), fetched from unstream.stream at the same path
 *   'redirect'    everything else: the same path on unstream.stream
 */
export type CustomDomainRoute = 'page' | 'release' | 'artist-path' | 'proxy' | 'redirect';

export function routeCustomDomainPath(pathname: string): CustomDomainRoute {
  if (pathname === '/' || pathname === '') return 'page';
  if (pathname.startsWith('/api/') || pathname.startsWith('/assets/')) return 'proxy';
  // Files the pages load by name: icons, the manifest, fonts, build-id.json, and an artist's
  // releases.ics and releases.xml under /a/.
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  if (/\.[a-z0-9]{1,12}$/i.test(last)) return 'proxy';
  if (pathname.startsWith('/a/')) return 'artist-path';
  // One segment with no dot: a release slug, or a name the release page doesn't know, which it
  // answers by sending the visitor to the artist's page.
  if (/^\/[^/.]+\/?$/.test(pathname)) return 'release';
  return 'redirect';
}

/**
 * Where a link on a page served on an artist's domain should point. Links to that artist's own
 * page and releases (`/a/<slug>`, `/a/<slug>/<release>`) stay on the domain, at `/` and
 * `/<release>`; files and API calls stay relative, since the Worker fetches them; any other
 * address on unstream.stream becomes absolute, so it leaves for the site. Off-site links and
 * fragments are returned as they are.
 */
export function customDomainHref(href: string, slug: string, origin: string): string {
  let rest: string;
  if (href.startsWith(`${origin}/`) || href === origin) rest = href.slice(origin.length) || '/';
  else if (href.startsWith('/') && !href.startsWith('//')) rest = href;
  else return href;

  const cut = rest.search(/[?#]/);
  const path = cut === -1 ? rest : rest.slice(0, cut);
  const tail = cut === -1 ? '' : rest.slice(cut);

  const own = `/a/${slug}`;
  if (path === own || path === `${own}/`) return `/${tail}`;
  if (path.startsWith(`${own}/`)) {
    const release = path.slice(own.length + 1).replace(/\/$/, '');
    if (release && !release.includes('/') && !release.includes('.')) return `/${release}${tail}`;
  }
  if (path !== '/' && routeCustomDomainPath(path) === 'proxy') return rest;
  return `${origin}${rest}`;
}

/**
 * A page title without Unstream's name, for a domain whose artist turned branding off:
 * "Lux by Ana - Unstream | Where to buy" -> "Lux by Ana", "Ana | Unstream" -> "Ana".
 */
export function stripSiteName(title: string): string {
  const stripped = title.replace(/\s+[-|]\s+Unstream\b.*$/s, '').trim();
  return stripped || title;
}
