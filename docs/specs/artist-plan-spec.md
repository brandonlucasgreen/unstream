---
status: In progress
---
# The artist plan — build plan

**Written:** 2026-12-04 · **Repriced:** 2026-12-29
**Decided by Brandon (2026-12-29):** two plans, built one at a time. **Now: the $2 plan**, $2 a
month or $20 a year: custom domain with release URLs, white label on that domain, custom fonts and
colors, tracked links and all-time analytics. **Later milestone: the $5 plan**, everything in $2
plus the fan list and emails to fans. The free page keeps everything it has today.
**Superseded:** $8 a month or $80 a year (2026-12-04), then pay what you want, $1 to $5 a month
(2026-12-29 morning, which he found "complicated and prone to abuse").
**Background:** the "Unstream revenue options" doc (Claude Doc, Dec 4), Feature.fm's artist
pricing as read that day, and `artist-patronage-spec.md` for how money moves.

**Starting a coding session from this spec:** read "Build now: the $2 plan" and do its steps in
order. "Milestone 2: the $5 plan" is not part of this build. "What PR 840 built" describes the
code as it stands.

---

## The line

**Nobody pays to be supported.** The artist page, its direct-support links, release pages,
automatic release scanning, release alerts to fans who saved the artist, tips, Promote and the
directory listing stay free. The plans sell tools *around* that: a page on your own address that
looks like yours, which of your links work, and (later) knowing who your fans are.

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

| | Free | $2 plan (now) | $5 plan (later) |
|---|---|---|---|
| Price | Free | $2 a month or $20 a year | $5 a month or $50 a year (proposed) |
| Artist page, support links, release pages, release scanning, alerts, tips, Promote | Yes | Yes | Yes |
| Analytics, including clicks by store and views per release | Last 30 days | All time | All time |
| Custom domain (`www.yourband.com`), each release at its own URL on it | No | Yes | Yes |
| White label: no Unstream branding when the page is opened on the custom domain | No | Yes | Yes |
| Custom fonts and colors on the artist's pages | No | Yes | Yes |
| Tracked links: named links that count visits and store clicks | No | Yes | Yes |
| Fan list: a sign-up form on the artist page, export as CSV | No | No | Yes |
| Emails to fans on the list | No | No | Yes |

**What covers the bills.** Costs today are about $55 a month: Apple developer account $105 a year,
Supabase $26 a month, Resend $20 a month (his bills, checked 2026-12-29). Stripe takes 2.9% + 30¢
per charge plus 0.7% for Billing: a $2 monthly payment leaves about $1.63 (18% gone), a $20 yearly
one about $18.98 (5% gone), a $5 monthly one about $4.52. With only the $2 plan open, about 34
monthly artists cover the bills; with both, ten at $2 and nine at $5. Cloudflare for SaaS adds
$0.10 a month per custom hostname after the first 100.

**Decided 2026-12-29 (Brandon):**

- **The $2 plan is built first**, and the $5 plan is a later milestone ("Let's focus on the $2/mo
  plan first", "Make sure the $5 plan is in the spec though just as a later milestone").
- **$2 a month or $20 a year** for the $2 plan.
- **White label is on the $2 plan** ("White labeling on the lower plan does feel right"). It only
  applies on the custom domain: unstream.stream/a/<slug> keeps Unstream's chrome.
- **Release pages and release scanning stay free.** Gating scanning "feels stingy" (his words).
- **No streaming buttons and no pre-saves.** Unstream is direct support only; pre-saves are
  "orthogonal to Unstream's value" (his words).
- **Custom release URLs are part of custom domains** ("custom release page URLs, which is part of
  the custom domains bit"). Already built: `www.yourband.com/<release>` serves that release.
- **No fan list import in v1** ("Skip import for v1 yes", typed 2026-12-29).
- **Pay what you want is dropped** for fixed plans.

- **Yearly is the default at checkout** (2026-12-29): the first and primary button. Card fees take
  18% of a $2 monthly payment and 5% of a $20 yearly one.
- **Every plan feature is free on the admin's own artists** (2026-12-29), the fan list included, so
  he can try it all in production. It follows the artist, not the sign-in, so his public pages show
  it too.

**Ideas for later, outside this build:** a public page of Unstream's costs against plan revenue,
and cutting prices once costs are covered. His first idea this morning was a price that falls as
more artists join; this keeps the spirit with fixed prices.

## Build now: the $2 plan

Everything stays behind the `artistPlan` flag, so each step can merge without launching. With
the flag off only the admin account sees any of it.

### Step 1. Tiers in the entitlement (built 2026-12-29)

Today `hasArtistPlan(client, artistId)` (`api/functions/artist-plan-db.ts`) is one yes-or-no check,
true for an active, trialing or past_due subscription, and **the fan list uses the same check**:
the artist page shows the sign-up form when it's true (`readFanListOpen` in `artist-page.ts`),
`fan-list-signup.ts` and `fan-list-confirm.ts` accept sign-ups when it's true, and the artist menu
shows Fan list whenever the plan is open to the account (`artistNav.ts`, from `me-artist-nav.ts`).
So, as the code stands, **a $2 subscriber with the flag on would get the fan list too.** This step
closes that.

- New migration: `artist_plan_subscriptions.tier text NOT NULL DEFAULT 'basic' CHECK (tier IN
  ('basic', 'fans'))`, with a comment. Production has no rows today (checked 2026-12-29), so the
  default is only a safety net.
- The webhook (`artist-plan-webhook.ts`, `artist-plan-stripe.ts`) writes `tier` from the
  subscription's price: the $2 prices give `basic`. There is no `fans` price yet.
- Replace the boolean with `artistPlanTier(client, artistId): 'none' | 'basic' | 'fans'`, and two
  plain helpers on top: `hasArtistPlan` (any paid tier) and `hasFanList` (`fans` only).
- Custom domain, its resolve and sweep, white label, tracked links, analytics history, and fonts
  and colors keep using `hasArtistPlan`.
- `readFanListOpen`, `fan-list-signup.ts` and `fan-list-confirm.ts` switch to `hasFanList`, so the
  form never shows and no sign-up is accepted until the $5 plan exists. `artist-fans.ts` keeps
  export and removal open to the owner whatever the tier (a list survives moving down).
- `me-artist-nav.ts` returns `fans: false` beside `plan`, and the menu and Manage Plan's usage
  panel hide Fan list while it's false. Leave the Fan List page and its route in place.

**Done when:** with the flag on and a $2 test subscription, the artist page shows no sign-up form,
`/api/fan-list/signup` answers 409 for that artist, the menu shows Manage plan but not Fan list,
and the domain, tracked links and all-time analytics all work. Tests cover each check.

### Step 2. Billing for the $2 plan (built 2026-12-29; Stripe test-mode checkout still to try)

- `api/shared/artist-plan.ts`: replace `ARTIST_PLAN_MONTHLY_CENTS = 800` and
  `ARTIST_PLAN_YEARLY_CENTS = 8000` with a small table keyed by tier, so the $5 plan is one more
  entry later: `basic: { monthCents: 200, yearCents: 2000 }`.
- `artistPlanPrices()` (`artist-plan-db.ts`): read `STRIPE_ARTIST_PLAN_BASIC_PRICE_MONTHLY` and
  `STRIPE_ARTIST_PLAN_BASIC_PRICE_YEARLY` (renamed from the `STRIPE_ARTIST_PLAN_PRICE_*` pair),
  keyed by tier, so a `FANS_*` pair slots in later.
- `artist-plan.ts` checkout keeps `interval: month | year` and takes `tier`, accepting only
  `basic` for now. The subscription's metadata gains `unstream_tier`.
- Manage Plan (`apps/web/src/pages/ArtistPlanPage.tsx`): the prices and the feature list for the
  $2 plan. Remove the fan list from its copy ("The artist plan adds a fan list ...") and from the
  usage panel while `fans` is false. Yearly first.
- The plan's name in copy: "Artist plan" stays for now; the $5 plan will need names for both.

**Done when:** a test-mode checkout at $2 and at $20 each produces an active `basic` row, the
portal switches between them and cancels at period end, and Manage Plan shows $2/$20 with no fan
list mention. `npm run verify` passes.

### Step 3. Custom fonts and colors (built 2026-12-29)

**A default to start from; Brandon can change any of it** after seeing renders (DESIGN.md rule 9:
taste decisions are made from renders, in both themes). As built: eight colors (red, gold, green,
teal, blue, purple, pink, gray) and five fonts (Bebas Neue, Playfair Display, Space Mono, Syne,
Permanent Marker), all in `api/shared/page-style.ts`. The font is on the artist's name and the
release's title only, since the other headings are small labels. The choice is in
`artist_page_style`, saved through `/api/page-style`.

- **Where the artist sets them:** a new **Look** tab on Edit Page (`/artist-edit/:slug/look`),
  next to Tracked links and Custom domain in `EditTabs.tsx`, shown on the same terms. Without the
  plan it says what it does and links to Manage Plan.
- **What they pick:** one accent color from a fixed set of about eight swatches, and one heading
  font from a short list of about five, plus "Unstream default" for each. No free color picker and
  no uploaded fonts in v1: a fixed set can be checked for contrast once, and fonts load from the
  host the CSP already allows (`api.fonts.coollabs.io` and `cdn.fonts.coollabs.io` in
  `netlify.toml`), so the CSP doesn't change. Body text stays Stack Sans.
- **Readable in both themes:** each swatch is stored with a dark-theme and a light-theme value,
  and a test in the spirit of `color-contrast.test.ts` checks every swatch for AA in both themes
  (4.5:1 for text, 3:1 for buttons and outlines), and the text on it through `fitTextColor()`.
  The accent replaces Unstream's orange (`accent-primary`, `text-link`) on that artist's pages only;
  backgrounds and body text keep the tokens.
- **Where they show:** the artist page and that artist's release pages, on unstream.stream and on
  the custom domain alike, so the artist sees the result without a domain. Unstream's own header,
  footer and every other page keep Unstream's look.
- **Storage:** a new migration adding `accent_color` and `heading_font` to the artist's row (or a
  small `artist_page_style` table), each null for the default and checked against the allowed
  keys, not free text. Saved through an owner-only endpoint, plan required, with its `mcp:`
  declaration per `api/lib/tools/CLAUDE.md`.
- **The edge renderers** (`api/edge/artist-page-static.ts`, `api/edge/release-page.ts`) keep their
  own copy of the tokens (DESIGN.md, "token copies"), so they read the same two values and apply
  them too. When the plan ends, the style falls back to the default without deleting the choice.

**Done when:** an artist on the plan picks a swatch and a font, sees them on their artist page and
a release page on unstream.stream and on their custom domain, in both themes; the contrast test
passes for every swatch; the edge-rendered pages match; screenshots at 375px and desktop width in
both themes are on the PR.

### Step 4. What's already built for the $2 plan (rechecked 2026-12-29, not yet with live Stripe or Cloudflare)

Custom domains with release URLs, the white-label switch, tracked links and all-time analytics are
built and wait only on Steps 1 and 2 (see "What PR 840 built"). Check each once more with a $2
test subscription. `artist-plan-basic.test.ts` takes one $2 subscription through every gate; the real
test-mode subscription and a real domain are launch step 3.

### Launch steps (Brandon's), as changed by this build

1. **Stripe:** one product with a $2 monthly and a $20 yearly price, test mode first, then live;
   set `STRIPE_ARTIST_PLAN_BASIC_PRICE_MONTHLY` and `STRIPE_ARTIST_PLAN_BASIC_PRICE_YEARLY` in
   Netlify. The platform webhook and `STRIPE_ARTIST_PLAN_WEBHOOK_SECRET` are as before. The
   customer portal switches between the two intervals and cancels at period end.
2. **Cloudflare for SaaS:** unchanged (step 6 of "Before launch" below).
3. **Test as himself** at $2 and $20: domain, white label, tracked links, all-time analytics,
   fonts and colors, and no fan list form.
4. **For Artists page:** add the $2 plan and its price. The line "Unstream doesn't track who your
   listeners are" stays true while the fan list is closed; its rewording moves to Milestone 2.
5. **The flag:** turn on `artistPlan` at `/admin/flags` last.

## Milestone 2: the $5 plan (later)

**$5 a month or $50 a year (proposed):** everything in the $2 plan, plus the fan list and emails to
fans. It opens once emails to fans work, since a list with no way to write to it is thin at $5.

**Built already:** the fan list itself, its double opt-in sign-up form, confirmation and
unsubscribe, the Fan List page, CSV export and removal (see "What PR 840 built", section 4, and
"Fan list: whose it is"). Step 1 above keeps it closed until this milestone.

**To build:**

- A `fans` price pair (`STRIPE_ARTIST_PLAN_FANS_PRICE_*`), a `fans` entry in the price table, and
  checkout accepting `tier: fans`; the webhook writes `fans` for those prices; the portal switches
  between the plans.
- Fan list menu, form and sign-ups open for `fans` (Step 1's `hasFanList`).
- Emails to fans (below).
- Names for the two plans, and Manage Plan showing both.
- **Moving from $5 down to $2** works like cancelling the fan list: the form disappears and no one
  new joins, emails stop, and the artist can still export and remove fans. Moving back up reopens
  the same list, with nobody lost.
- The For Artists line "Unstream doesn't track who your listeners are" gets reworded, since it
  stops being true for a fan who joins a list.

**Open, not decided** (Brandon wants more time on the fan side: he thinks it's valuable, but email
is the expensive part):

1. **What emails to fans are:** a release email to confirmed fans, the artist writing their own,
   or both. Cost depends on the sender: Resend bills marketing email by contact, so a large list
   costs the same however rarely it's mailed; Amazon SES lists $0.10 per 1,000 emails with no
   minimum. The CAN-SPAM postal address question still needs an answer.
2. **The $50 yearly price**, proposed alongside $20.
3. **Which release brought each fan in.** A suggestion, not his decision. Each sign-up already
   stores `source` and `release_id` (`fan-list-signup.ts`), so the Fan List page could show it with
   no new collection and no email cost.

## Rules that are decided

- **History is kept, only hidden.** The free plan's 30 days is a read limit on
  `/api/analytics/stats`, not a delete. Upgrading shows the whole history at once; cancelling
  hides it again. Brandon (2026-12-04): few artists get views yet, so no advance notice is needed.
- **The fan list only collects for artists on the $5 plan** (Milestone 2; closed until then). Unstream never gathers addresses it then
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

## What PR 840 built

As it was built, when it was one $8 plan. "Build now: the $2 plan" changed the prices, the price env
vars, and who gets the fan list.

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

- **Emails to the fan list**: see "Milestone 2: the $5 plan".
- **Patronage perks**, since tips compete with Patreon and Ko-fi: supporter-only posts or
  downloads, a supporters list on the page, tiers with names. Each needs its own spec; none moves
  money through Unstream.
- **"Custom page URL"**: settled 2026-12-29. Brandon meant custom release page URLs, which come
  with custom domains. A new unstream.stream page address stays free (by request, admin approved).

## Before launch (Brandon's)

1. Create the product and its prices in Stripe (test, then live): for now the $2 plan, monthly and
   yearly (see "Launch steps" under "Build now").
2. Add the platform webhook endpoint `/api/artist-plan/webhook` in Stripe with the four events
   above, and set `STRIPE_ARTIST_PLAN_WEBHOOK_SECRET`.
3. Turn on Stripe's customer portal (cancel at period end, switch between the plans and intervals).
4. Apply the migration (merging runs `supabase-migrate.yml`).
5. The privacy policy's fan list section is done (PR 853, 2026-12-11). The For Artists line
   "Unstream doesn't track who your listeners are" is reworded with Milestone 2.
6. Cloudflare for SaaS (steps in `workers/custom-domains/README.md`): enable Custom Hostnames on
   the unstream.stream zone, add the fallback origin and the `domains.unstream.stream` CNAME, deploy
   the Worker and set its routes, and create an API token with SSL and Certificates Edit. Set
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ZONE_ID` in Netlify (`CUSTOM_DOMAIN_CNAME_TARGET` only if
   the CNAME target differs). Without them the domain section says custom domains aren't set up.
7. Turn on `artistPlan` at `/admin/flags`.
