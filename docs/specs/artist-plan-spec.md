---
status: In progress
---
# The artist plan — build plan

**Written:** 2026-12-04 · **Repriced:** 2026-12-29
**Decided by Brandon (2026-12-29):** two plans. **$2 a month:** custom domain with release URLs,
tracked links, custom fonts and colors, all-time analytics, and white label on the custom domain.
**$5 a month:** all of that, plus the fan list and emails to fans. The free page keeps everything
it has today. See "Pricing".
**Superseded:** $8 a month or $80 a year (2026-12-04), then pay what you want, $1 to $5 a month
(2026-12-29 morning, which he found "complicated and prone to abuse").
**Background:** the "Unstream revenue options" doc (Claude Doc, Dec 4), Feature.fm's artist
pricing as read that day, and `artist-patronage-spec.md` for how money moves.

---

## The line

**Nobody pays to be supported.** The artist page, its direct-support links, release pages,
automatic release scanning, release alerts to fans who saved the artist, tips, Promote and the
directory listing stay free. The plans sell tools *around* that: a page on your own address that
looks like yours, which of your links work, and knowing who your fans are.

This is Unstream's own revenue, on Unstream's own Stripe account: a subscription the artist pays
Unstream for a service. It is not the tips money, which never touches Unstream's balance
(`api/functions/CLAUDE.md`, "Artist patronage (tips)"), and the two must never share a code path.

## Pricing (Brandon, 2026-12-29)

**Why these prices.** The plans exist to cover Unstream's cost to serve. His words on what he
competes with: the free page competes with Linktree, which is "free with limits and branding
intact", and a "commoditized feature set" with many free and open-source alternatives, so not worth
price-competing on. He finds Feature.fm's and Linkfire's offering "overpriced", and Bandzoogle (a
whole website with a store, $9 to $15 a month) "an unfair comparison". The $2 plan "gets close to
Carrd's offering" ($19 a year for 10 pages and custom domains).

| | Free | $2 a month | $5 a month |
|---|---|---|---|
| Artist page, support links, release pages, release scanning, alerts, tips, Promote | Yes | Yes | Yes |
| Analytics, including clicks by store and views per release | Last 30 days | All time | All time |
| Custom domain (`www.yourband.com`), each release at its own URL on it | No | Yes | Yes |
| White label: no Unstream branding when the page is opened on the custom domain | No | Yes | Yes |
| Custom fonts and colors on the page | No | Yes | Yes |
| Tracked links: named links that count visits and store clicks | No | Yes | Yes |
| Fan list: a sign-up form on the artist page, export as CSV | No | No | Yes. The export stays available after cancelling or moving down |
| Emails to fans on the list | No | No | Yes (not built) |

**Proposed, not yet confirmed by Brandon** (suggested in the chat; he answered "Update PR 905"
without taking them one by one):

- **Yearly prices of $20 and $50, shown as the default.** Stripe takes 2.9% + 30¢ per charge, plus
  0.7% for Billing: about 37¢ of a $2 payment (18%), but about $1.02 of $20 (5%).
- **Open the $2 plan first,** and the $5 plan once emails to fans work, since a list with no way to
  write to it is thin at $5.
- **A public costs page,** and lower prices once costs are covered. His idea this morning was a
  price that falls as more artists join; this keeps the spirit with fixed prices.

**What covers the bills.** Costs today are about $55 a month: Apple developer account $105 a year,
Supabase $26 a month, Resend $20 a month (his bills, checked 2026-12-29). After Stripe's fees a $2
monthly payment leaves about $1.63 and a $5 one about $4.52. Ten artists at $2 and nine at $5
cover it, or 34 at $2 alone. Cloudflare for SaaS adds $0.10 a month per custom hostname after the
first 100.

**Decided 2026-12-29 (Brandon):**

- **White label is on the $2 plan** ("White labeling on the lower plan does feel right"). It only
  applies on the custom domain: unstream.stream/a/<slug> keeps Unstream's chrome.
- **Release pages and release scanning stay free.** Gating scanning "feels stingy" (his words).
- **No streaming buttons and no pre-saves.** Unstream is direct support only; pre-saves are
  "orthogonal to Unstream's value" (his words).
- **Custom release URLs are part of custom domains** ("custom release page URLs, which is part of
  the custom domains bit"). Already built: `www.yourband.com/<release>` serves that release.
- **No fan list import in v1** ("Skip import for v1 yes", typed 2026-12-29).
- **Pay what you want is dropped** for two fixed plans.

**Still Brandon's to decide:**

1. Yearly prices, and whether yearly is the default (proposed above).
2. Whether the $5 plan opens with the $2 plan, or only once emails to fans work.
3. Whether there's a public costs page, and what happens to prices once costs are covered.
4. Emails to fans: what they are (a release email, the artist's own words, or both), who sends
   them, and the cost limit. See "The fan side".
5. Which fonts and colors: a short list of each, or any color and a list of fonts.

## What's built and what isn't (read 2026-12-29)

Built behind the `artistPlan` flag, as one plan: custom domains with release URLs, the hide-branding
switch (the white label), tracked links, all-time analytics, the fan list and its CSV export.

Not built: custom fonts and colors, emails to the fan list, and two-plan billing.

**What two plans change in the code:**

- **Prices.** `api/shared/artist-plan.ts` holds `ARTIST_PLAN_MONTHLY_CENTS = 800` and
  `ARTIST_PLAN_YEARLY_CENTS = 8000`; `artist-plan.ts` reads `STRIPE_ARTIST_PLAN_PRICE_MONTHLY` and
  `STRIPE_ARTIST_PLAN_PRICE_YEARLY`. These become four prices (each plan monthly and yearly), and
  checkout takes the plan as well as the interval. Moving between plans is a price change in the
  customer portal.
- **The entitlement.** `hasArtistPlan(artistId)` is one yes-or-no check, called from 16 places. It
  becomes a tier (`none | basic | fans`, names to settle): the domain, white label, fonts and
  colors, tracked links and analytics check for any paid tier; the fan list form and emails check
  for the $5 tier. `artist_plan_subscriptions` stores which tier from the subscription's price.
- **Moving from $5 down to $2** is cancelling the fan list: the form disappears and no one new
  joins, emails stop, and the artist can still export and remove fans. Moving back up reopens the
  same list, with nobody lost.
- **Manage Plan** shows both plans and the current one; Fan List says it needs the $5 plan.

## The fan side: open, not decided

Brandon wants more time on the fan list: he thinks it's valuable, but email is the expensive part
(2026-12-29). Nothing here is decided beyond it being the $5 plan.

- **What emails to fans are.** A release email to confirmed fans, the artist writing their own,
  or both. Cost depends on the sender: Resend bills marketing email by contact, so a large list
  costs the same however rarely it's mailed; Amazon SES lists $0.10 per 1,000 emails with no
  minimum. The CAN-SPAM postal address question still needs an answer.
- **Which release brought each fan in.** A suggestion, not his decision. The data is already
  there: each sign-up stores `source` and `release_id` (`fan-list-signup.ts`), so the Fan List
  page could show it with no new collection and no email cost.

## Rules that are decided

- **History is kept, only hidden.** The free plan's 30 days is a read limit on
  `/api/analytics/stats`, not a delete. Upgrading shows the whole history at once; cancelling
  hides it again. Brandon (2026-12-04): few artists get views yet, so no advance notice is needed.
- **The fan list only collects for artists on the $5 plan.** Unstream never gathers addresses it then
  charges to see (Feature.fm's model). A fan joins by typing their address into that artist's
  form, next to a line saying the artist will see it, and confirms by email (double opt-in, like
  the newsletter). Fans who saved the artist are never added or revealed.
- **A list survives cancelling, and moving down to $2.** Either way the form disappears and no one
  new joins, but the artist can still export who joined. Unsubscribes are honoured whatever the plan state.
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

- **Release-day email to the list**: see "The fan side: open, not decided".
- **Patronage perks**, since tips compete with Patreon and Ko-fi: supporter-only posts or
  downloads, a supporters list on the page, tiers with names. Each needs its own spec; none moves
  money through Unstream.
- **"Custom page URL"**: settled 2026-12-29. Brandon meant custom release page URLs, which come
  with custom domains. A new unstream.stream page address stays free (by request, admin approved).

## Before launch (Brandon's)

1. Create the product and its prices in Stripe (test, then live): the $2 and $5 plans, monthly and
   yearly. This waits on the two-plan code change in "What's built and what isn't".
2. Add the platform webhook endpoint `/api/artist-plan/webhook` in Stripe with the four events
   above, and set `STRIPE_ARTIST_PLAN_WEBHOOK_SECRET`.
3. Turn on Stripe's customer portal (cancel at period end, switch between the plans and intervals).
4. Apply the migration (merging runs `supabase-migrate.yml`).
5. Reword the privacy policy and the For Artists line "Unstream doesn't track who your listeners
   are": both stay true for saves, but not for a fan who joins a list.
6. Cloudflare for SaaS (steps in `workers/custom-domains/README.md`): enable Custom Hostnames on
   the unstream.stream zone, add the fallback origin and the `domains.unstream.stream` CNAME, deploy
   the Worker and set its routes, and create an API token with SSL and Certificates Edit. Set
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` in Netlify (`CUSTOM_DOMAIN_CNAME_TARGET` only if
   the CNAME target differs). Without them the domain section says custom domains aren't set up.
7. Turn on `artistPlan` at `/admin/flags`.
