# Custom domains Worker

Serves an artist's Unstream page on their own domain (`www.yourband.com`), for the artist plan.
Spec: `docs/specs/artist-plan-spec.md`, "Custom domains".

## How a request flows

1. The artist adds a CNAME from their domain to `domains.unstream.stream` and connects it on their
   plan page. `/api/custom-domain` registers it as a Cloudflare for SaaS **custom hostname** on the
   unstream.stream zone; Cloudflare validates it and issues its certificate over HTTP once the CNAME
   resolves.
2. Requests to that hostname reach this Worker (the fallback origin). It asks
   `/api/custom-domain/resolve?host=` which artist the domain serves and the artist's page colors (cached one minute), then:
   - `/` → the HTML of `unstream.stream/a/<slug>`, with `window.__UNSTREAM_CUSTOM_DOMAIN__` added to
     `<head>` so the app shows that artist's page at the root;
   - `/<release>` → the HTML of `unstream.stream/a/<slug>/<release>`, served only when the response
     carries `X-Unstream-Page: release` (set by `api/edge/release-page.ts`); a redirect from it is
     followed to its place on the domain, and anything else goes to unstream.stream;
   - `/a/<slug>` and `/a/<slug>/<release>` → redirected to `/` and `/<release>`; other `/a/` paths
     to unstream.stream;
   - `/api/*`, `/assets/*` and files → fetched from unstream.stream at the same path;
   - any other path → a redirect to the same path on unstream.stream.

   On every page it serves, links to the artist's page and releases are pointed at the domain and
   other site links at unstream.stream. When the artist hides Unstream branding (resolve answers
   `branding: false`), the site's header, footer, Verified badge, `og:site_name` and Unstream's name in titles come
   out too.
3. A domain that isn't live, or whose artist left the plan, redirects to unstream.stream.

## One-time setup (Brandon's, in Cloudflare)

1. **Cloudflare for SaaS** on the unstream.stream zone (SSL/TLS → Custom Hostnames → enable).
   100 custom hostnames are included on every plan, then $0.10 a month each.
2. **Fallback origin:** an originless proxied record, e.g. `domains-origin.unstream.stream AAAA 100::`,
   set as the fallback origin under Custom Hostnames.
3. **CNAME target:** a proxied `domains.unstream.stream CNAME domains-origin.unstream.stream`. This is
   what artists point at. To use another name, set `CUSTOM_DOMAIN_CNAME_TARGET` in Netlify.
4. **Worker routes**, after `npx wrangler deploy` from this folder:
   - `*/*` → `unstream-custom-domains`
   - `unstream.stream/*` → **None**
   - `*.unstream.stream/*` → **None**
   - `domains-origin.unstream.stream/*` → `unstream-custom-domains` (for artists who proxy their own
     CNAME through Cloudflare)

   The two "None" routes are what keep unstream.stream's own traffic off this Worker. Check them
   before saving the `*/*` one.
5. **API token** scoped to the zone with *SSL and Certificates: Edit*, set in Netlify as
   `CLOUDFLARE_API_TOKEN`, with the zone id as `CLOUDFLARE_ZONE_ID`.

## Limits worth knowing

- **Artists use the www address** (`www.yourband.com`), a plain CNAME at any DNS host, and forward the
  bare root to it at their registrar; the setup page says so. A root domain (`yourband.com`) can
  connect directly only with a DNS host that can point the root at a hostname (CNAME flattening,
  ALIAS or ANAME: Cloudflare, DNSimple, Netlify DNS and others). Cloudflare's own A-record "apex proxying" is Enterprise-only.
- The page keeps `unstream.stream/a/<slug>` as its canonical address, so search engines don't see two
  copies of it.
- Links to other artists, search and sign-in go to unstream.stream.
- The Worker isn't in `npm run verify`. Run `npm install && npm run typecheck` here before deploying.
