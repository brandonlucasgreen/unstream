---
status: In progress
---
# The artist plan — build plan

**Written:** 2026-12-04
**Decided by Brandon (2026-12-04):** $8 a month or $80 a year. Fan management, link tracking,
custom domains and all-time analytics. The free plan keeps everything else it has today, direct
support links first, and its analytics show the last 30 days.
**Background:** the "Unstream revenue options" doc (Claude Doc, Dec 4), Feature.fm's artist
pricing as read that day, and `artist-patronage-spec.md` for how money moves.

---

## The line

**Nobody pays to be supported.** The artist page, its direct-support links, release pages,
release alerts to fans who saved the artist, tips, Promote and the directory listing stay free.
The plan sells tools *around* that: knowing who your fans are, which of your links work, and a
page on your own address.

This is Unstream's own revenue, on Unstream's own Stripe account: a subscription the artist pays
Unstream for a service. It is not the tips money, which never touches Unstream's balance
(`api/functions/CLAUDE.md`, "Artist patronage (tips)"), and the two must never share a code path.

## What the plan includes

| | Free | Artist plan |
|---|---|---|
| Artist page, support links, release pages, alerts, tips, Promote | Yes | Yes |
| Analytics | Last 30 days | All time |
| Fan list: a sign-up form on the artist page, export as CSV | No | Yes. The export stays available after cancelling |
| Tracked links: named links that count visits and store clicks | No | Yes |
| Custom domain (`www.yourband.com` → your Unstream page) | No | Yes |
| Patronage perks (see below) | No | Later |

Feature.fm's $8 Basic Artist tier, for comparison: 50 visible emails per link, 28 days of
insights, no custom domain (that starts at $19).

## Rules that are decided

- **History is kept, only hidden.** The free plan's 30 days is a read limit on
  `/api/analytics/stats`, not a delete. Upgrading shows the whole history at once; cancelling
  hides it again. Brandon (2026-12-04): few artists get views yet, so no advance notice is needed.
- **The fan list only collects for artists on the plan.** Unstream never gathers addresses it then
  charges to see (Feature.fm's model). A fan joins by typing their address into that artist's
  form, next to a line saying the artist will see it, and confirms by email (double opt-in, like
  the newsletter). Fans who saved the artist are never added or revealed.
- **A list survives cancelling.** After cancelling, the form disappears and no one new joins, but
  the artist can still export who joined. Unsubscribes are honoured whatever the plan state.
- **One-click unsubscribe** from every email, per artist.
- **Link tracking counts, never people.** A tracked link is the artist's page address with
  `?l=<code>`. It counts visits and store clicks per link, by day, in `artist_analytics`, like every
  other artist metric. No cookie, no fingerprint, no IP.

## Fan list: whose it is

This is the launch copy for the plan page and the artist-facing email (approved by Brandon), and
the promise everything else here assumes:

> When an artist uses the fan list, fans add their own email and confirm it. We store it for that
> artist only, show the artist confirmed addresses only, and never sell, share or market to it.
> The artist can export or delete any address at any time; fans can leave from any email we send.

Why it is worded that way:

- **Ownership, not non-contact.** Unstream itself sends the double opt-in confirmation and the
  one-click unsubscribe emails (`api/functions/fan-list-signup.ts:111–122`), so nothing may claim
  we never touch the list — the claim is that the list belongs to one artist, not that Unstream
  never writes to the fan.
- **It starts with the fan.** Fans only get on a list by typing their own address into that
  artist's form and confirming it; there is no artist-side or Unstream-side add. The confirmed
  address is all the artist ever sees (`/api/artist-fans` never shows pending or unsubscribed
  rows), and removing is one click.
- **A free-tier promise, unchanged.** The fan list adds a capability; it never takes one away.
  The page, support links, tips, release alerts and the directory stay free — nobody pays to be
  supported, and nobody's fans become Unstream's or another artist's.

## Build order

Everything ships behind a new flag, `artistPlan`, off. With it off only the admin account sees
any of it (the `releaseAutopost` precedent), so the first PR can merge without launching.

### 1. Billing and the entitlement (this PR)

- `artist_plan_subscriptions`: one row per artist and Stripe mode, mirrored from Stripe by the
  webhook. Server-only.
- `/api/artist-plan` (`bearer`, owner only): GET the plan's state; POST `checkout` with
  `interval: month | year` starts a Stripe Checkout Session in subscription mode; POST `portal`
  opens Stripe's customer portal to change card, switch interval or cancel. Prices come from
  `STRIPE_ARTIST_PLAN_PRICE_MONTHLY` and `STRIPE_ARTIST_PLAN_PRICE_YEARLY`; with either missing the
  plan reads as unavailable.
- `/api/artist-plan/webhook`: a *platform* webhook (not Connect), its own secret
  `STRIPE_ARTIST_PLAN_WEBHOOK_SECRET`. `checkout.session.completed`,
  `customer.subscription.created|updated|deleted`. Each re-reads the subscription from Stripe
  and writes its current state, so out-of-order events can't regress it.
- `hasArtistPlan(artistId)`: active, trialing or past_due (Stripe's retry window) count as on.
- **One plan per artist, not per account** (Brandon, 2026-12-06). The subscription belongs to the
  artist page: someone who manages two artists pays for each, from each artist's Manage Plan. Each
  artist gets its own Stripe customer (per artist and owner), and the subscription's description
  names the artist, so receipts and the billing portal tell two plans apart.
- `/plan/:slug`: **Manage Plan**, billing for that artist and, while the plan is on, one line per
  feature saying what it's doing, with the way to it.

#### Where the features live (Brandon, 2026-12-06)

Each feature sits where it's used, not on the billing page:

- **Fan list:** `/fans/:slug`, a page of its own in the artist menu, since export and messaging are
  expected to join it.
- **Tracked links** and **Custom domain:** tabs of Edit Page, at `/artist-edit/:slug/links` and
  `/artist-edit/:slug/domain` (`EditTabs.tsx`), since both are about the page's address. The tabs
  show only while the plan is open to the account.
- Without the plan, each says what it would do and links to Manage Plan, and still shows what's
  already there (fans who joined, links made earlier).

### 2. The analytics window (this PR)

`analytics-stats` clamps `90d` and `all` to 30 days without the plan, and says so
(`historyLimited: true`), so the page can offer the plan instead of showing a short total.

### 3. Tracked links (this PR)

- `tracked_links`: code, label, per artist. Up to 50 live links.
- `/api/tracked-links` (`bearer`, owner, plan required to create; reading and archiving stay open
  after cancelling).
- The artist page reads `?l=`, sends `link:<code>` once per visit, and `link_click:<code>` with each
  store click in that visit. `analytics-event` accepts both only for a code that artist owns.

### 4. Fan list (this PR)

- `fan_list_members`: artist, address, pending / confirmed / unsubscribed, hashed tokens.
- `/api/fan-list/signup` (public, strict limit): only for an artist on the plan; always answers
  "check your email", so it can't be used to learn who is on a list.
- `/api/fan-list/confirm` and `/api/fan-list/unsubscribe`: token links from the emails.
- `/api/artist-fans` (`bearer`, owner): counts, the list, and CSV export. Removing a fan.
- `/api/artist-page` gains `fanList: true` when the form should show.

### 5. Custom domains (this PR)

Brandon, 2026-12-04: "$8/month is a lot to charge without offering full on custom domain
support. We can build it on Cloudflare, no?" Built on Cloudflare for SaaS custom hostnames, which
the site already sits behind: 100 hostnames are included and each one after that is $0.10 a month.

- The artist types a hostname on Edit Page's Custom domain tab (`/artist-edit/:slug/domain`). `/api/custom-domain` cleans it up
  (`normalizeCustomHostname`), registers it with Cloudflare (`cloudflare-saas.ts`, HTTP DCV) and
  tells the artist to add a CNAME to `domains.unstream.stream`. The page re-reads Cloudflare's
  status on load and on "Check again"; one domain per artist.
- `workers/custom-domains` is the fallback origin's Worker. For a custom host it asks
  `/api/custom-domain/resolve` which slug the host serves (live on Cloudflare and on the plan,
  CDN-cached five minutes) and whether branding is on, then:
  - `/` serves the artist page (`/a/<slug>`) with the slug injected;
  - `/<release>` serves that release's page (`/a/<slug>/<release>`), only when the release
    renderer drew it (its `X-Unstream-Page: release` header). A name with no release behind it
    lands back on `/`, because the release page sends it to the artist page;
  - `/a/<slug>` and `/a/<slug>/<release>` redirect to their place on the domain; any other `/a/`
    path goes to unstream.stream;
  - `/api/`, `/assets/` and files (icons, the release feeds) are proxied to unstream.stream;
  - everything else redirects to the same path on unstream.stream.

  On the pages it serves it rewrites links (`customDomainHref` in `api/shared/custom-domain.ts`):
  the artist's own page and releases stay on the domain, every other site link goes to
  unstream.stream. Canonical URLs stay on unstream.stream.
- **Hide Unstream branding** (Brandon, 2026-12-04: artists should be able to "remove unstream
  branding" to use the domain as their own website). A checkbox under the domain on the Custom domain tab,
  off by default, stored as `artist_custom_domains.hide_branding` and set with
  `PUT /api/custom-domain`. With it on, the Worker drops the release pages' site header and footer,
  the crawler artist page's header, footer and "Powered by Unstream" line, `og:site_name`, and
  Unstream's name from titles; the SPA leaves out its `Header` and `Footer` and titles the page
  with the artist's name alone. It only applies on the custom domain: unstream.stream/a/<slug>
  keeps Unstream's chrome. The fan list signup still says it runs through Unstream, since that's
  who holds the addresses. Trade-off, said to Brandon: an unbranded page is one fewer path for a
  fan to find Unstream, so it stays a paid perk and off by default.
- In custom-domain mode the SPA renders only the artist page; release links point at `/<release>`
  (`releaseHref`), any other route leaves for unstream.stream, and no service worker registers.
- When the plan ends the domain stops serving at once (resolve 404s, so the Worker redirects).
  The daily sweep (`custom-domain-sweep.ts`, GitHub workflow) notes the date, and removes the
  hostname from Cloudflare and the row 14 days later. Re-subscribing inside that window needs no
  DNS change.
- **Use the www address** (Brandon, 2026-12-27). The page suggests `www.yourband.com`, which takes a
  plain CNAME at any DNS provider, and tells the artist to forward the bare root (`yourband.com`) to
  www at their registrar. Apex domains still connect directly when the DNS host flattens CNAMEs
  (Cloudflare, Netlify DNS, DNSimple, some others); any other subdomain works too.

### 6. Later

- **Release-day email to the list**, in the artist's words. Needs Resend's marketing side (the
  transactional path has a 100-a-day cap on the free plan) and an answer to the CAN-SPAM postal
  address question.
- **Patronage perks**, since tips compete with Patreon and Ko-fi: supporter-only posts or
  downloads, a supporters list on the page, tiers with names. Each needs its own spec; none moves
  money through Unstream.
- **"Custom page URL"**: undecided. A new page address is already free (by request, admin
  approved). If this means a short vanity path, say so before it's built.

## Before launch (Brandon's)

1. Create the product and two prices in Stripe (test, then live), and set the two price env vars.
2. Add the platform webhook endpoint `/api/artist-plan/webhook` in Stripe with the four events
   above, and set `STRIPE_ARTIST_PLAN_WEBHOOK_SECRET`.
3. Turn on Stripe's customer portal (cancel at period end, switch between the two prices).
4. Apply the migration (merging runs `supabase-migrate.yml`).
5. Reword the privacy policy and the For Artists line "Unstream doesn't track who your listeners
   are": both stay true for saves, but not for a fan who joins a list.
6. Cloudflare for SaaS (steps in `workers/custom-domains/README.md`): enable Custom Hostnames on
   the unstream.stream zone, add the fallback origin and the `domains.unstream.stream` CNAME, deploy
   the Worker and set its routes, and create an API token with SSL and Certificates Edit. Set
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` in Netlify (`CUSTOM_DOMAIN_CNAME_TARGET` only if
   the CNAME target differs). Without them the domain section says custom domains aren't set up.
7. Turn on `artistPlan` at `/admin/flags`.
