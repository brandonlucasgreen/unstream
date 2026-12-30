// The Cloudflare Worker that serves artists' custom domains (docs/specs/artist-plan-spec.md,
// "Custom domains"). It runs as the Cloudflare for SaaS fallback origin on the unstream.stream zone,
// so every request to an artist's domain (music.yourband.com) lands here. See README.md for setup.
//
//   /                      the artist's page: unstream.stream/a/<slug>, with a one-line note in
//                          the HTML telling the app which artist this domain is for
//   /<release>             that release's page: unstream.stream/a/<slug>/<release>, served only
//                          when the release page itself answers (its X-Unstream-Page header)
//   /a/<slug>[/<release>]  sent to its place on the domain; any other /a/ path to unstream.stream
//   /api/*, /assets/*,     fetched from unstream.stream at the same path, so the pages' own
//   files                  scripts, styles, feeds and API calls work as they do there
//   anything else          a redirect to the same path on unstream.stream
//
// On the pages it serves, links to this artist's page and releases point at the domain and every
// other link at unstream.stream. When the artist has turned branding off, Unstream's header, footer
// and name come out of the HTML too (the app does the same for the page it draws).
//
// Which artist a domain serves comes from /api/custom-domain/resolve, cached here for a minute, along with the
// artist's own colors, which exist only on the domain (api/shared/page-style.ts).
// A domain that isn't live (not finished, or the artist left the plan) redirects to unstream.stream.

import { customDomainHref, normalizeCustomHostname, routeCustomDomainPath, stripSiteName } from '../../../api/shared/custom-domain';

const ORIGIN = 'https://unstream.stream';
const RESOLVE_TTL_SECONDS = 60;

interface Env {
  /** Overrides ORIGIN, e.g. a deploy preview. */
  UNSTREAM_ORIGIN?: string;
}

interface Resolved {
  slug: string;
  branding: boolean;
  /** The artist's colors as CSS built by the endpoint, '' for Unstream's look. */
  css: string;
  /** What the app needs to fit platform badges and icons to the background. Checked by the app. */
  surface: unknown;
}

async function resolveDomain(host: string, origin: string, ctx: ExecutionContext): Promise<Resolved | null> {
  const cache = caches.default;
  const key = new Request(`${origin}/api/custom-domain/resolve?host=${encodeURIComponent(host)}`);
  let res = await cache.match(key);
  if (!res) {
    res = await fetch(key, { headers: { Accept: 'application/json' } });
    // 200 and 404 are both answers worth keeping; anything else, or an answer the endpoint says not
    // to store, is asked again next time.
    const storable = !(res.headers.get('Cache-Control') ?? '').includes('no-store');
    if (storable && (res.status === 200 || res.status === 404)) {
      const copy = new Response(res.clone().body, res);
      copy.headers.set('Cache-Control', `public, max-age=${RESOLVE_TTL_SECONDS}`);
      ctx.waitUntil(cache.put(key, copy));
    }
  }
  if (res.status !== 200) return null;
  const body = await res.json().catch(() => null) as { slug?: unknown; branding?: unknown; css?: unknown; surface?: unknown } | null;
  if (typeof body?.slug !== 'string') return null;
  // Anything but an explicit false keeps branding on.
  return {
    slug: body.slug,
    branding: body.branding !== false,
    css: typeof body.css === 'string' ? body.css : '',
    surface: body.surface ?? null,
  };
}

/**
 * The note the web app reads to show this artist's page at `/` (apps/web/src/customDomain.ts), and
 * the artist's colors, last in <head> so they win over the page's own.
 */
class InjectCustomDomain {
  constructor(private resolved: Resolved, private host: string) {}
  element(head: Element) {
    const value = JSON.stringify({ slug: this.resolved.slug, host: this.host, branding: this.resolved.branding, surface: this.resolved.surface })
      .replace(/</g, '\\u003c');
    head.prepend(`<script>window.__UNSTREAM_CUSTOM_DOMAIN__=${value};</script>`, { html: true });
    // `<` never appears in the CSS we build; refusing it means the <style> can't be closed early.
    if (this.resolved.css && !this.resolved.css.includes('<')) head.append(`<style>${this.resolved.css}</style>`, { html: true });
  }
}

/** Points a link or form at its place on the domain, or at unstream.stream (customDomainHref). */
class RewriteLink {
  constructor(private attribute: string, private slug: string, private origin: string) {}
  element(element: Element) {
    const value = element.getAttribute(this.attribute);
    if (value === null) return;
    const next = customDomainHref(value, this.slug, this.origin);
    if (next !== value) element.setAttribute(this.attribute, next);
  }
}

class Remove {
  element(element: Element) {
    element.remove();
  }
}

/** Takes Unstream's name out of the page title, which can arrive in several text chunks. */
class StripTitle {
  private buffer = '';
  text(chunk: Text) {
    this.buffer += chunk.text;
    if (chunk.lastInTextNode) chunk.replace(stripSiteName(this.buffer), { html: true });
    else chunk.remove();
  }
}

class StripContent {
  element(element: Element) {
    const content = element.getAttribute('content');
    if (content) element.setAttribute('content', stripSiteName(content));
  }
}

function rewritePage(page: Response, resolved: Resolved, host: string, origin: string): Response {
  let rewriter = new HTMLRewriter()
    .on('head', new InjectCustomDomain(resolved, host))
    .on('a[href]', new RewriteLink('href', resolved.slug, origin))
    .on('form[action]', new RewriteLink('action', resolved.slug, origin));
  if (!resolved.branding) {
    // The release page's site chrome (api/shared/site-chrome.ts) and the crawler artist page's
    // own header, footer, Verified badge and "Powered by Unstream" line
    // (api/edge/artist-page-static.ts). The app's shell has none of these in its HTML; the app
    // leaves them out itself.
    for (const selector of ['body > header', 'body > footer', '.verified-badge', '.powered-by', 'meta[property="og:site_name"]']) {
      rewriter = rewriter.on(selector, new Remove());
    }
    rewriter = rewriter
      .on('title', new StripTitle())
      .on('meta[property="og:title"]', new StripContent())
      .on('meta[name="twitter:title"]', new StripContent());
  }
  return rewriter.transform(page);
}

/** A redirect from unstream.stream, sent to its place on the domain where it has one. */
function followRedirect(response: Response, requestUrl: URL, slug: string, origin: string): Response {
  const location = response.headers.get('Location');
  if (!location) return Response.redirect(`${origin}${requestUrl.pathname}${requestUrl.search}`, 302);
  const absolute = new URL(location, origin).toString();
  return Response.redirect(new URL(customDomainHref(absolute, slug, origin), requestUrl).toString(), 302);
}

function isHtml(response: Response): boolean {
  return (response.headers.get('Content-Type') ?? '').includes('text/html');
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const origin = env.UNSTREAM_ORIGIN || ORIGIN;
    const host = normalizeCustomHostname(url.hostname);
    const route = routeCustomDomainPath(url.pathname);
    const elsewhere = `${origin}${url.pathname}${url.search}`;

    if (!host) return Response.redirect(elsewhere, 302);

    if (route === 'proxy') {
      const headers = new Headers(request.headers);
      // The site's own endpoints answer CORS for unstream.stream; to them this is that page.
      if (headers.has('Origin')) headers.set('Origin', origin);
      headers.delete('Cookie');
      return fetch(new Request(elsewhere, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      }));
    }

    if (route === 'redirect') return Response.redirect(elsewhere, 302);

    const resolved = await resolveDomain(host, origin, ctx);
    if (!resolved) return Response.redirect(route === 'page' ? `${origin}/` : elsewhere, 302);

    if (route === 'artist-path') {
      // 302, not 301: the artist can disconnect the domain or change their page's address.
      const target = customDomainHref(`${url.pathname}${url.search}`, resolved.slug, origin);
      return Response.redirect(new URL(target, url).toString(), 302);
    }

    const pageHeaders = {
      Accept: request.headers.get('Accept') ?? 'text/html',
      'User-Agent': request.headers.get('User-Agent') ?? '',
    };

    if (route === 'release') {
      const release = url.pathname.replace(/^\/|\/$/g, '');
      const page = await fetch(`${origin}/a/${encodeURIComponent(resolved.slug)}/${release}${url.search}`, {
        headers: pageHeaders,
        redirect: 'manual',
      });
      // No release by that name: the release page sends the visitor to the artist's page, which
      // lands back on the domain's root.
      if (page.status >= 300 && page.status < 400) return followRedirect(page, url, resolved.slug, origin);
      // Only a page the release renderer drew. Anything else (a fall-through to the app's shell, a
      // "temporarily unavailable" page) is shown where it belongs, on unstream.stream.
      if (!page.ok || page.headers.get('X-Unstream-Page') !== 'release' || !isHtml(page)) {
        return Response.redirect(elsewhere, 302);
      }
      return rewritePage(page, resolved, host, origin);
    }

    // The page itself. Its tracked-link query (?l=) rides along.
    const page = await fetch(`${origin}/a/${encodeURIComponent(resolved.slug)}${url.search}`, { headers: pageHeaders });
    if (!page.ok || !isHtml(page)) return page;
    return rewritePage(page, resolved, host, origin);
  },
};
