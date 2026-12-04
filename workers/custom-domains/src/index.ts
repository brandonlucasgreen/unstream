// The Cloudflare Worker that serves artists' custom domains (docs/specs/artist-plan-spec.md,
// "Custom domains"). It runs as the Cloudflare for SaaS fallback origin on the unstream.stream zone,
// so every request to an artist's domain (music.yourband.com) lands here. See README.md for setup.
//
//   /                      the artist's page: unstream.stream/a/<slug>, with a one-line note in
//                          the HTML telling the app which artist this domain is for
//   /api/*, /assets/*,     fetched from unstream.stream at the same path, so the page's own
//   files at the root      scripts, styles and API calls work as they do there
//   anything else          a redirect to the same path on unstream.stream
//
// Which artist a domain serves comes from /api/custom-domain/resolve, cached here for five minutes.
// A domain that isn't live (not finished, or the artist left the plan) redirects to unstream.stream.

import { routeCustomDomainPath, normalizeCustomHostname } from '../../../api/shared/custom-domain';

const ORIGIN = 'https://unstream.stream';
const RESOLVE_TTL_SECONDS = 300;

interface Env {
  /** Overrides ORIGIN, e.g. a deploy preview. */
  UNSTREAM_ORIGIN?: string;
}

async function resolveSlug(host: string, origin: string, ctx: ExecutionContext): Promise<string | null> {
  const cache = caches.default;
  const key = new Request(`${origin}/api/custom-domain/resolve?host=${encodeURIComponent(host)}`);
  let res = await cache.match(key);
  if (!res) {
    res = await fetch(key, { headers: { Accept: 'application/json' } });
    // 200 and 404 are both answers worth keeping; anything else is asked again next time.
    if (res.status === 200 || res.status === 404) {
      const copy = new Response(res.clone().body, res);
      copy.headers.set('Cache-Control', `public, max-age=${RESOLVE_TTL_SECONDS}`);
      ctx.waitUntil(cache.put(key, copy));
    }
  }
  if (res.status !== 200) return null;
  const body = await res.json().catch(() => null) as { slug?: unknown } | null;
  return typeof body?.slug === 'string' ? body.slug : null;
}

/** The note the web app reads to show this artist's page at `/` (apps/web/src/customDomain.ts). */
class InjectCustomDomain {
  constructor(private slug: string, private host: string) {}
  element(head: Element) {
    const value = JSON.stringify({ slug: this.slug, host: this.host }).replace(/</g, '\\u003c');
    head.prepend(`<script>window.__UNSTREAM_CUSTOM_DOMAIN__=${value};</script>`, { html: true });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = env.UNSTREAM_ORIGIN || ORIGIN;
    const host = normalizeCustomHostname(url.hostname);
    const route = routeCustomDomainPath(url.pathname);

    if (!host) return Response.redirect(`${origin}${url.pathname}${url.search}`, 302);

    if (route === 'proxy') {
      const headers = new Headers(request.headers);
      // The site's own endpoints answer CORS for unstream.stream; to them this is that page.
      if (headers.has('Origin')) headers.set('Origin', origin);
      headers.delete('Cookie');
      return fetch(new Request(`${origin}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      }));
    }

    if (route === 'redirect') return Response.redirect(`${origin}${url.pathname}${url.search}`, 302);

    const slug = await resolveSlug(host, origin, ctx);
    if (!slug) return Response.redirect(`${origin}/`, 302);

    // The page itself. Its tracked-link query (?l=) rides along.
    const page = await fetch(`${origin}/a/${encodeURIComponent(slug)}${url.search}`, {
      headers: { Accept: request.headers.get('Accept') ?? 'text/html', 'User-Agent': request.headers.get('User-Agent') ?? '' },
    });
    if (!page.ok || !(page.headers.get('Content-Type') ?? '').includes('text/html')) return page;
    return new HTMLRewriter().on('head', new InjectCustomDomain(slug, host)).transform(page);
  },
};
