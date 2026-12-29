# api/functions/ — the live backend

Read this with the root `CLAUDE.md` (rules for every change) and `api/CLAUDE.md` (platform registry, Bandcamp probing, artist bios, typecheck coverage). This file holds the rules for the Netlify functions, in this order:

1. What is here — the Sentry wrapper and the `db.ts` barrel
2. Search flow
3. Redis is metered
4. Reading the database
5. API middleware & security — and the `endpoint()` wrapper new endpoints are written with
6. Auth on the server
7. Account settings, claims, admin tools, artist analytics, the v1 API
8. Releases and the catalogue — ingest, the sweep, dedup, collections
9. Artist patronage (tips)
10. Notes kept in other files

## What is here

- **`api/functions/`** — Netlify serverless functions, **the live backend**: `search-sources.ts` (Phase 1 orchestration, the big one), `search-musicbrainz.ts` (Phase 2), `search-utils.ts` + `search-parsers.ts` (pure, unit-testable logic), `middleware.ts` (CORS, auth, validation, SSRF allowlist), `cache.ts`, `ratelimit.ts`, `db.ts` (service-role Supabase), `__tests__/`. **`db.ts` is only a barrel**: the helpers live in `api/functions/db/`, one module per area (`client`, `artists`, `search-persist`, `admin-lists`, `catalog`, `release-persist`, `release-review`, `release-curation`, `bandcamp-probes`, `release-reads`, `release-feeds`), and everything else keeps importing from `./db`. Add a helper to the module it belongs with. Modules in `db/` import each other directly (`./client`), never through `../db`: tests mock that path, and a module importing through it would be handed the mock. Never add `db/db.ts` or `db/index.ts`: Netlify would deploy the folder as a function.

**Every function in `api/functions/` must export its handler through `withSentry`** (`export const handler = withSentry(endpoint({...}, handleRequest))`; the `endpoint()` wrapper is under "API middleware & security"): an invocation can be torn down the moment it has answered — on Lambda the process froze outright — so without the flush it adds, events captured just before returning never reach Sentry. `with-sentry.test.ts` fails on a function that forgets. `api/lib/sentry.ts` must import `@sentry/node`: only its `init()` binds a client on Netlify's functions, and an SDK without it drops every server-side event silently (`sentry-client-binding.test.ts`).

To run these from a worktree, `npm run dev` needs `--functions "$PWD/api/functions"`: `api/CLAUDE.md`, "Running `npm run dev` from a worktree".

## Search flow

Two-phase.

- **Phase 1** — `GET /api/search/sources` → `search-sources.ts`. Fans out across platforms in parallel (~1-2s), aggregates, disambiguates, returns results. Applies MusicBrainz enrichment server-side when it has it; `hasPendingEnrichment` tells the client whether Phase 2 is still needed.
- **Phase 2** — `GET /api/search/musicbrainz` → `search-musicbrainz.ts`. Official sites, socials, location, release verification, Qobuz links. Merged client-side by `mergeWithMusicBrainzData` in `apps/web/src/services/sources.ts`.

**Both phases share one MusicBrainz enrichment and one cache entry** (`musicbrainz-enrichment.ts`, key `mb-enriched`, kept a day — not longer, since "no such artist" is cached too and new artists join MusicBrainz constantly). On a miss it is the slowest leg of a search by far, so a client sends `enrichment=deferred` and Phase 1 only *reads* that cache, never fetches: on a miss it returns without MusicBrainz and Phase 2 fills the cache for the next search. **Only the web client's single-artist search sends `enrichment=deferred`**; every other caller gets Phase 1 waiting on MusicBrainz inline, and don't make deferral the default. Of those, the v1 API, Discord bot, edge pages and the web client's multi-artist split never call Phase 2 at all. The Mac app and extension call it only when `hasPendingEnrichment` comes back true, and `scripts/generate-artist-data.ts` calls it every time and merges the result itself. Each Phase 1 logs a `[search-timing]` line and sends a `Server-Timing` header with per-phase durations; read those before guessing where a slow search went.

**MusicBrainz can be read from our own copy of its data.** With the `mbIndex` flag on, an enrichment miss reads `mb_artist_index` (`musicbrainz-index.ts`, two SQL functions in `20261201160000_mb-artist-index.sql`) instead of musicbrainz.org: no 1.1s gap per request and no 503s. Both are a `MusicBrainzSource` answering the same two questions in ws/2's shapes, so everything downstream runs unchanged; the flag is read only on a miss and both share the `mb-enriched` entry, so switching takes effect as day-old entries expire. The table is ~3M artists rebuilt from MusicBrainz's CC0 dump twice a week by `mb-index-refresh.yml` (`scripts/mb-index-*.ts`), writing only artists whose row changed; it is left out of the R2 backup. An empty table raises rather than answering "no such artist", so an unloaded index fails the search instead of caching a day of misses. Measured against live on 255 searches (2026-12-01): no artist live matched that the index missed, 8 the other way, the MusicBrainz step 2.1s → 0.64s median; the index finds more same-name artists than live's five search slots do, and Brandon chose that bias (more cards, which artists can claim and correct). Its data is up to four days behind MusicBrainz.

**Acid Nation is searched in our own copy of its artist list.** It has no search endpoint, so `acidnation-index-refresh.yml` (`scripts/acidnation-index-refresh.ts`) reads its sitemap weekly into `acidnation_artists`, opening only new or changed artists' pages, and `searchAcidNation` reads that table: a database read, so no Redis command. It matches the exact name or the name plus digits only, stricter than the other name-only platforms, because Acid Nation is in `CURATED_PLATFORMS` and can make a card of its own. Audius (`searchAudius`, its public API) is the reverse: an Audius account only joins an existing card, since most accounts are listeners or lookalikes, and of several same-name accounts the verified one, then the most-followed, wins. There is no flag for either (a second flag read would cost every search a Redis command); before the first refresh the table is simply empty.

**Phase 1 doesn't wait for its database writes.** `persistSearchResults` runs in `persist-search-results-background`, handed off by `request-persist.ts` (one 202 handshake, to the site's `netlify.app` host because Cloudflare's Bot Fight Mode challenges Lambda calls to `unstream.stream`). Nothing in the response may depend on those writes; any failed handoff persists inline and warns, and `persist`'s Server-Timing desc says which happened.

**Artists we already hold are shown first.** The web client calls `GET /api/search/stored` (`search-stored.ts`, database reads only) alongside Phase 1 and renders those claimed and verified cards while the fan-out runs. Both endpoints build them with `findStoredArtists` (`stored-artists.ts`), so the early cards carry the same ids as the full results' and are updated in place under `key={result.id}`. Keep it that way: `ResultCard` records a search appearance on a claimed artist's dashboard each time one *mounts*, so an id that differs between the two would count every search twice.

**A shared name is never evidence: same-name artists are one only if they share a link or a release title** (Brandon, 2026-11-30). Wherever two results meet by name — MusicBrainz enrichment on the server (`applyEnrichmentToResults`, `addMusicBrainzCard`, MusicBrainz's Bandcamp in `attachAmpwallAndSearchLinks`) and in the browser (`mergeWithMusicBrainzData`), and stored or claimed artists folded into live results (`mergeStoredArtistsIntoResults`) — they merge only when `sameArtistByEvidence` (`api/shared/bandcamp-identity.ts`, shared by Node and the web client) finds a link both sides carry or a release title both list. Two different Bandcamp accounts veto it even then. Links compare by page (a Bandcamp account by subdomain; anything else by host without `www.` and path); search links and generic titles ("Demo", "Live", a year, the artist's own name) don't count, and Bandcamp's " - EP" / " - Single" title suffixes are ignored. Evidence that is never shown: every URL MusicBrainz relates to the artist (`relationUrls`), MusicBrainz's release-group titles (`releaseTitles`), and the links in a Bandcamp account's sidebar (`bandLinks`, read by the probe and cached in `bandcamp_slug_probes.band_links`). Without evidence each artist keeps a card of their own — two cards for one artist is a nuisance, one card for two puts a stranger's payment links on it — except that a MusicBrainz artist with nothing to link beyond the name gets no lookalike card beside a same-name one. Honeycrush (Brooklyn) / Honey Crush (Orlando) is the standing example, and Loyals (Nashville on MusicBrainz, Chandler on Bandcamp) was merged wrongly until this rule. The extension (`apps/extension/lib/bandcamp-identity.js`) and the Mac app (`UnstreamAPI.swift`) keep copies for their own Phase 2 merges; `bandcamp-identity-copies.test.ts` and `BandcampIdentityTests.swift` pin them to the same cases, so change all three together. `generate-artist-data` does its own Phase 2 merge too (`scripts/artist-data-merge.ts`), on the same function. Measured on 55 recorded searches when it shipped: 51 unchanged, two wrong merges undone, one uncertain split (an artist with one Bandcamp track and nothing in common with MusicBrainz).

**When MusicBrainz lists several artists under the exact name**, the enrichment records them as `homonyms` (looking up links and release titles for the two best-ranked people or groups); each is compared with the cards by the same evidence, and the matched artist and each homonym with a Bandcamp, official site or Qobuz link get a card of their own when no card is theirs. Since the `artists` row is keyed by its slug, same-name cards are stored at addresses that tell them apart — their Bandcamp account (`xparacosm`), else name and MusicBrainz city (`paracosm-orlando`), else not at all — decided once per search by `recordSlugs` and used for both the save and the card's page/Claim/save links; a stored row with no Bandcamp finds its card again by that address. Paracosm — Los Angeles (`xparacosm`), Orlando, Sofia — is the standing example: it showed one card made of two bands, and none for the artist who reported it.

Multi-artist queries ("Artist feat. Artist2") are split, searched in parallel, then merged and deduplicated — by the web client only (`parseMultiArtistQuery` / `mergeSearchResponses` in `sources.ts`); the server, v1 and the apps never split.

`search-sources.ts` holds orchestration and per-platform fetchers, and is already large. `search-utils.ts` holds the pure helpers (`aggregateResults`, `splitSuspiciousPlatforms`, `mergeByReleaseOverlap`, `filterAndSort`, `applyMergeOverrides`) and `search-parsers.ts` the per-platform parsers. **Prefer adding logic there with a test over growing `search-sources.ts`.**

## Redis is metered — count round trips, not just correctness

Upstash's free tier is **500,000 commands a month** (~16,600/day) — a *command* budget — and the site exhausted it in August 2026 at low traffic. One user search costs ~10 API requests, so any per-request Redis overhead is multiplied by ten. Four rules:

- **Every extra limiter has to earn its round trip.** Of `checkRateLimit`'s tiers, only `strict` (10/min) adds a daily quota — it fronts search (both phases draw on it, so a deferred web search spends two tokens), and its 500/day is a documented promise to anonymous v1 callers (`docs/openapi.yaml`). `standard`, `lenient`, `account` keep per-minute windows only (30/120/60). API-key tiers in `checkApiRateLimit` have their own minute and daily quotas (free 30/min + 100/day, pro 100/min + 10,000/day, internal 300/min).
- **Batch reads that share a request.** `cachePrefetch` reads the fan-out's per-platform keys in one `MGET` and passes each fetcher its value via `cacheGetOrFetch`'s `prefetched` argument; fetchers keep their own TTLs, predicates and write-backs. Add new cached platforms to that key list in `searchAllPlatforms` rather than issuing a separate `GET` (the Faircamp and Jam.coop directories ride the same `MGET` as constant keys — near-constant payloads protecting real per-search fetches, at zero extra commands).
- **Never spend two commands answering one question.** `checkSentryDedup` is a single `SET ... NX EX`. Prefer `SET NX`, `INCR`, `MGET` over read-then-write pairs.
- **Don't cache a constant** — only a real fetch is worth protecting (a directory the fan-out would otherwise re-download on every cold container qualifies: the payload is near-constant, the fetch it saves is real).

`getMergeOverrides` / `getLinkSuppressions` are the one sanctioned in-process memo (global, tiny, read on every search): 60 seconds in `db/admin-lists.ts` on top of Redis, short enough that `invalidateAdminListCache` keeps its meaning. Don't generalise it.

## Reading the database

**Paging, not `.limit()`.** PostgREST caps every response at 1,000 rows whatever limit you ask for, and truncates *silently* — a `.select()` over `artist_links` returns 1,000 of ~3,900 rows and looks successful. Use `readAllPages` (or `.range()` in a loop) for any read whose table can exceed 1,000 rows.

## API middleware & security

`api/functions/middleware.ts` centralizes CORS (`buildCorsHeaders` / `buildPublicCorsHeaders`), auth (`authenticateBearer`, `authenticateBearerFast`, `authenticateAdmin`, `authenticateApiKey`, `isInternalRequest`), query validation (`validateQuery`), v1 envelopes (`v1Response`), and SSRF protection.

**Every endpoint is written with the wrapper, `endpoint()` in `api/functions/http/endpoint.ts`.** It declares what it is in one plain object (`cors`, `methods`, `auth`, `rateLimit`, `jsonBody`) and supplies a function that is handed `{ method, user, body, query, headers, path, ... }` and returns `{ status, body, headers? }`. The wrapper answers the preflight, refuses other methods with 405 (HEAD is answered wherever GET is, as a GET), authenticates, rate-limits, parses the JSON body, and puts the CORS headers on every answer, its own refusals and a thrown error's 500 included. It exists because every handler used to choose those pieces separately, and the two gaps found on 2026-11-16 (`claim-artist.ts` skipping the two-step check, 20 signed-in endpoints answering `*`) were both a handler choosing wrong. All 76 functions are on it since 2026-11-16, and `endpoint-wrapper-adoption.test.ts` fails on one that isn't, or that still builds CORS, checks a token, calls the rate limiter or reads `httpMethod` by hand. What to know:

- **`auth` picks an existing function, never new logic:**
  - `'none'` — anyone.
  - `'optional'` — anyone, and the function is handed the signed-in user when there is one (`tips-checkout`, to credit a tip to the fan's account). It has no `'public'` CORS either, and its limit is counted under `ip:<address>`, apart from the bare-address budget search draws on, so a fan who has just searched a lot can still start a payment.
  - `'account'` — `resolveAccountRequest`, the fast local check; for fan endpoints the Mac app and extension call.
  - `'accountWithSecondStep'` — the same, then `sessionMissingSecondFactor` (a 403). **For anything that acts as an artist, moves money or changes the account.**
  - `'bearer'` — `authenticateBearer`: the token is checked against Supabase on every request, and a session that owes its second step is refused (a 401). For where a revoked session must stop at once: claiming, an artist's profile and releases, payouts, API keys, the password.
  - `'admin'` — `authenticateAdmin`.
  - `'apiKey'` — the v1 API: an optional `X-API-Key` picks both the CORS answer and the quota (`authenticateApiKey`, `checkApiRateLimit`), with `envelope: 'v1'` wrapping every answer as `{ data, meta }`.
  - `'internal'` — `isInternalRequest`: our own functions and workflows, with `INTERNAL_FUNCTION_SECRET`.

  A signed-in endpoint can't be declared with `cors: 'public'`: the types refuse it.
- **It spends the Redis commands the hand-written handlers did, and no more:** one rate-limit call per request, and none for admin or internal. `rateLimit` is a tier, counted against the account for `'account'` modes and against the IP otherwise (for `'bearer'`, before the Supabase round trip, so a flood never reaches it). `'none'` is for an answer that costs nothing to produce. A function of the method picks a tier per method (`tips-checkout`: strict for POST). `{ tier, by: 'ip' }` on an account endpoint counts against the IP before the token is read, for a path that checks a credential (`me-bandcamp`'s POST). A method the wrapper refuses costs nothing.
- **An answer that isn't JSON is `{ status, raw, headers }`** (a feed, an image, a redirect), and `cors: 'none'` is for what no browser on another origin calls (the Stripe webhook, the feeds, the internal functions). `rawBody` is the body as sent, for a signature check.
- **One endpoint per file.** Where one path of a function was a different kind of endpoint, it became a function of its own: the Buffer OAuth callback (`me-buffer-callback.ts`: public, answers with a redirect) beside the signed-in `me-buffer.ts`, routed ahead of it in `netlify.toml`. **The callback has no sign-in, so `/start` leaves the browser a cookie (`FLOW_COOKIE`) and the callback refuses a browser without it**: otherwise an approval given by whoever was sent the Buffer link saved *their* Buffer account to the sender's Unstream account. Any future OAuth callback needs the same binding.
- **Endpoints share their work with the v1 API and the MCP tools as a plain function, not through each other's handlers:** `searchSources` (`search-sources.ts`), `resolveUrl` (`resolve-url.ts`), and for the tools `artistPage`, `releaseDetail`, `artistDirectory`, `suggestArtistNames`, `publicSavedArtists`, `listPlatforms`, each returning a `PlainResult`. Each door calls them behind its own limit, so one request is never counted against two.
- **`mcp` in the options says why an endpoint is not an MCP tool** (`{ exclude: '<reason>' }` or `{ later: '<stage>' }`) unless a tool in `api/lib/tools/` names it in `backedBy`; `tools-adoption.test.ts` checks every function. `mcp.ts` itself is the one function in Netlify's modern format (`export default`, `config.path`), so it is not on `endpoint()`: `api/lib/tools/CLAUDE.md`.
- Still export through `withSentry(endpoint({...}, handleRequest))`. `http/` is typechecked by `api/tsconfig.json` (`functions/http/*.ts`), and must never gain `http/http.ts` or `http/index.ts`, for the same reason as `db/`.

**CORS has three shapes, which an endpoint picks with `cors`** (`'site'` or `'siteOrApiKey'`, `'account'` or `'accountAndExtension'`, `'public'`; `'none'` sends no CORS at all). `buildCorsHeaders` (v1, admin) restricts anonymous callers to `https://unstream.stream` and opens up for API-key requests. `buildAccountCorsHeaders` (`account-cors.ts`) is for every endpoint a signed-in person calls with a Bearer token (the `me-*` endpoints, saved artists, claim, artist profile, artist analytics, the artist side of tips): it echoes only the site and the local dev origins, never `*`, and on `saved-artists` and `saved-artists-sync` also the browser extension's own origin, because the extension's popup calls those two and can't count on its host permission (Firefox makes it optional). `account-cors.test.ts` holds each of them to it. `buildPublicCorsHeaders` (search, the public artist and release reads, the analytics beacons, `platforms-list`, `api-status`) sends `Access-Control-Allow-Origin: *`, with no `Vary: Origin` since the answer is the same for everyone; `collection-art` and `public-saved-artists` are on it too, and their comments say why. `collection-art` takes no sign-in token: its answer is cached at the CDN by URL, so whatever decides access (the `?t=` token) has to be in the URL.

SSRF protection starts with an **explicit hostname allowlist** — `ALLOWED_OUTBOUND_HOSTNAMES` + `isUrlHostnameAllowed()`. Every outbound fetch must pass it, and a new platform fetch means adding its hostname (wildcards like `*.bandcamp.com` work). It also blocks non-HTTP(S) schemes, localhost and private and metadata IPs. Its comments record *why* hosts were removed (e.g. no `qobuz.com`: robots-disallowed, links come from MusicBrainz relations and are displayed but never fetched) — preserve that reasoning when editing. **A hostname check alone is not an SSRF boundary**: any URL that came from a request, a database row or scraped markup goes through `safeFetch` (`api/functions/safe-fetch.ts`), which follows redirects by hand, re-validates every hop, and requires every resolved IP to be public (`169-254-169-254.nip.io` passes a string check). `check-releases`, `catalog-artist-background` and `artist-photo-refresh` use it.

Rate limits and Sentry dedup live in `ratelimit.ts` (`checkRateLimit`, `checkApiRateLimit`, `checkSentryDedup`).

**The address a limit is counted against comes from `getClientIp`, and `cf-connecting-ip` is believed only when Cloudflare is who connected** (`api/lib/cloudflare-ips.ts`, Cloudflare's published ranges). The site also answers at its netlify.app address, outside Cloudflare, where that header is whatever the caller typed; reading it first, as the code did until 2026-12-03, gave anyone a fresh bucket per request and switched off every per-IP limit. Never read a client-supplied header for the caller's address. If Cloudflare adds a range, visitors through it share one bucket and Sentry gets "cf-connecting-ip sent from an address not on the Cloudflare list": add the range.

**`safeFetch`'s timeout covers reading the body**, not only the headers: read the body straight away.

The rules these implement ("Security practices") are in the root `CLAUDE.md`.

## Auth on the server

Sign-in itself (magic links, passwords, passkeys, two-step verification) happens between the browser and Supabase Auth and is described in `apps/web/CLAUDE.md`, "Sign-in, two-step verification and passkeys". There, `AuthContext` renders `MfaChallengeGate` in place of the whole app until a second step is answered.

That gate is only UI, so every endpoint a takeover would use refuses an aal1 session for an account with a verified factor. An endpoint gets that by how it is declared (`endpoint()`, above): `auth: 'bearer'` (`authenticateBearer`: `artist-releases`, `artist-profile`, `claim-artist`, `tips-connect`, `tips-settings`, `api-key-generate`, `me-password`), `auth: 'admin'`, or `auth: 'accountWithSecondStep'` (`sessionMissingSecondFactor`: `me-email`, `artist-promote`, `artist-campaigns`, `artist-promote-assets`, `me-buffer`). **New endpoints that act as an artist, move money or change the account need one of those three.** Fan endpoints the Mac app and extension call (saved artists, sync, listening) still accept aal1, because neither app can answer a challenge yet.

On the server:

- **Account endpoints** (`me-*`, `saved-artists`, `saved-artists-sync`, `user-sharing`) authenticate and rate-limit through `resolveAccountRequest` (`ratelimit.ts`), which verifies the JWT locally (`authenticateBearerFast`) — a revoked session keeps working for up to an hour (#331).
- **Where a fresh check matters, make the round trip to Supabase:** `auth: 'bearer'` (`authenticateBearer`) or `'admin'`, for the endpoints listed above. `me-settings` is on the fast check like the rest of `me-*`, and then reads the account's current record (its email as it is now, and whether it has a password) from the auth server, since a token carries neither reliably.
- **Admin** is the `ADMIN_EMAIL` env var on the server; `AuthContext` hardcodes the same address only to show admin UI.
- **Function-to-function calls** (background jobs, the sweep) carry `INTERNAL_FUNCTION_SECRET`, checked by `isInternalRequest`. They go to `internalFunctionOrigin()` (`api/lib/internal-origin.ts`, the site's `netlify.app` host), never `URL`, which is behind Cloudflare, and only a 202 counts as delivered: a bot challenge's 403 once made six days of catalogue requests look sent ("The six days nothing was catalogued", engineering history).

## Account settings

`/settings` is backed by the `me-*` functions (`me-settings`, `me-username`, `me-location`, `me-password`, `me-notifications`, `me-bandcamp`, `me-account`) plus `user-sharing.ts`; `me-tips` backs its Tip History section; `me-feed-token` backs the Release calendar on `/my-saved-artists` instead. Each should have a test in `api/functions/__tests__/`, which is typechecked by being there — **follow that pattern for new account endpoints.** The "Two-step verification" section (`id="two-step"`, below Password) is the exception that needs no backing function: it talks to Supabase Auth directly from the browser.

### Deleting an account

`me-account.ts` asks (type the email, get a link good for an hour; one row per person in `account_deletion_requests`, the token kept as a hash) and `me-account-confirm.ts` does it. Opening the link deletes nothing, because mail scanners open links; only the button on `/settings` does. Spec: `docs/specs/account-deletion-spec.md`. The rules:

- **The order is the design** (`account-deletion.ts`): plan, domain and uploads first, because our row is the only record of what to stop at Stripe, Cloudflare and the bucket; then the claims and the tables with no key to `auth.users`; the auth user last, which cascades to the rest. Any step can fail, and the same link runs it again, so every step must be safe to repeat and "already gone" counts as done.
- **"Remove this artist" is the same code** (`release-artist.ts`). Something new that belongs to a claim, or that an artist can set up outside our database, is cleared there, once, for both.
- **A new table with a user id or an email needs a decision.** Give it a foreign key to `auth.users` (`CASCADE` or `SET NULL`), or delete it by hand. `account-deletion-schema.test.ts` replays every migration and fails on a column that is neither.
- **Never delete the `artists` row.** `tip_payments` and `support_entries` restrict it, and it's public data.
- **A deleted account's token still verifies locally for up to an hour.** What it tries to write, the foreign keys refuse, and `endpoint()` turns that failure into a 401 (`account-gone.ts`), so clients sign out instead of retrying. A bare `user_id` with no key would let it write data back.
- An image a post in Buffer still needs keeps its file until the day after the post (`promote_assets.keep_until`), then the daily sweep deletes it.
- The `ADMIN_EMAIL` account is refused.

`__tests__/migrated-db.ts` runs functions against the real schema in PGlite; use it when the subject is what a foreign key does, and `fake-supabase.ts` for the rest.

## Claiming an artist

The claim wizard is described in `apps/web/CLAUDE.md`, "Artist profiles". The rule the server enforces:

**A link-back verifies instantly only on a website we already hold for the artist** (a non-`claimed` `officialsite` or `bandcamp` link, `claim-verification.ts`); on any other site it files a `verification_requests` row for `/admin/verify` instead. The link-back alone proves only that the claimant controls *some* page, and verifying on it let anyone claim an unclaimed artist and swap in their own payment links. Don't loosen it for convenience.

**And on a site we hold, only a link its owner could have put there** (2026-12-03 audit). Three more things send a claim to review instead of verifying it:

- **The link-back is text, not a link.** Only an `<a href>` to exactly `unstream.stream/a/<slug>` counts (`findLinkBack`). The address as plain text is what a site search for it, or a fan's review on a Bandcamp album, puts on the artist's real site.
- **The claimant's address has a query string** (`websiteUrlHasQuery`): a page that takes one usually prints it back.
- **The page isn't under the link we hold.** A stored link with a path (`tumblr.com/artist`, `sites.google.com/view/artist`) means that path and below, on every host, listed in `SHARED_HOSTS` or not; a Bandcamp subdomain means the whole subdomain; a bare shared host means nobody.

A claim under review can't have its website swapped (`start` answers 409), since `/admin/verify` shows the profile's website as the one they verified with.

**A claim is for one artist, so a rename waits for the admin** (`artist-rename.ts`; Brandon, 2026-12-03). `PUT /api/artist-profile` refuses a name another artist row already has and an address that is, or was (`artist_slug_aliases`), another artist's; any other real change of name or address files an `artist_rename_requests` row, pushes to the admin's phone and changes nothing until approved at `/admin/verify` (`admin-renames.ts`). A different spelling of the same name (`isSameName`: case, accents, punctuation) is not a rename and saves at once. Approval checks everything again and moves the address with `reslugArtist`, so the old address becomes an alias and fans' saves follow; the artist is emailed either way. Before this, one cheap claim could be renamed to a well-known name and was shown first for that search with its own payment links.

## Admin tools

Admins (the `ADMIN_EMAIL` env var on the server) merge duplicate results at `/admin/merge`, review verification, approve claimed artists' renames and merge duplicate artist rows at `/admin/verify`, approve artists' tips accounts at `/admin/tips` (split out of `/admin/verify` on 2026-11-08; its menu count comes from the database-only `/api/admin/tips?summary=1`, never the full list, which calls Stripe per account), suppress a single wrong link at `/admin/links`, work the tier-3 dedup queue at `/admin/release-review`, and view `/admin/analytics`. **`/admin/analytics` reads `app_events` for any date range** (`analytics-range.ts`; raw rows are kept 90 days, then `rollup_app_events()` folds them into `app_events_daily`, so every count goes through the `analytics_*` SQL functions, which read both — never a direct count of `app_events`). A `search` event carries `search_kind` (`typed` or `now_playing`) from every client, and extension events carry `browser`; the extension counts a now-playing search once per listening stretch with an artist (`apps/extension/lib/search-tracking.js`), not per track as it did before 2.10. Website traffic beside it comes from GoatCounter's API (`analytics-traffic.ts`, `GOATCOUNTER_API_TOKEN`), in its own endpoint so a GoatCounter failure can't blank the search numbers. Merge overrides live in Supabase (migrations 004–005), are respected during disambiguation, and can be managed with `npx tsx scripts/merge-override.ts`. **What waits on the admin is pushed to his phone** through Pushover (`sendAdminPush`, `api/functions/admin-push.ts`, keys `PUSHOVER_APP_TOKEN` and `PUSHOVER_USER_KEY`): a claim filed for review, at the moment it's filed (`claim-artist.ts`), and an artist awaiting tip approval, by the `tips-review-notify` cron. **Keep it on a hosted service.** It used Brandon's self-hosted ntfy until 2026-10-27, and the first real claim push never arrived: that server is on his Mac Studio behind a Cloudflare tunnel, and a Netlify function can't count on getting through. Never write his home server's address or topic into this public repo.

## Artist analytics

`/analytics/:slug` (`ArtistAnalytics.tsx`, backed by `GET /api/analytics/stats`) shows a period's totals and, under them, the last 30 days as an **activity list** (`artist-activity.ts`): most claimed artists see single-digit numbers a month, and listed one by one they read as things that happened rather than a dashboard of zeros (Brandon, 2026-11-08). The list is **day-level and count-only** — never a time, never a fan, and no locations at all (Brandon, 2026-11-08): at these sizes either would identify a friend. It draws on `artist_analytics`, current saves and supported marks, collection items linked to the artist's releases (not hidden ones), paid tips (kept-after-refund amounts, current Stripe mode) and sent release alerts (`email_log`, `new_release`). Two `artist_analytics` metrics exist for it: `streaming`, sent **instead of** `search` when the extension or Mac app's now-playing lookup shows a claimed artist (once per listening stretch, extension 2.10+; "Heard while streaming", and part of the search total), and `release_view:<release id>`, posted by an inline script on the release page (`api/shared/release-view-beacon.ts`; the page is CDN-cached for an hour, so only the browser knows it was viewed) and accepted only for a release that belongs to the slug's artist. Streaming counts start only once those app versions ship; older ones still send `search`.

## Public API (v1)

Documented in `docs/openapi.yaml`, surfaced on `/developers`, routed in `netlify.toml`: `/api/v1/search`, `/artist/*`, `/resolve`, `/platforms`, `/status`, `/keys`. Keys are stored hashed (migration 007); key-bearing requests get permissive CORS, anonymous ones are restricted to `unstream.stream`.

## No Discord bot

It was removed on 2026-10-04: it had no users, and its background function was publicly callable with the bot token attached. Don't bring it back without auth on every hop.

## Listening signals

`me-listening.ts` takes the Mac app's Apple Music library scan into `listening_signals` and serves the private "gap report" (artists you play a lot and have never paid).

## Releases and the catalogue

### Testing release ingest locally

Cataloging only runs where `RELEASE_CATALOG_ENABLED=true`, set for the **Production context only**. Previews and local runs both point at **production** Supabase, so **setting the flag locally is not a valid workaround** — it would have your laptop writing production data and spending the real crawl budget. Use `npm run ingest:try -- <artist>` instead (`--json` for full row shapes, `--detail=3` for dates, formats and prices): it exercises the real fetcher, allowlist check, parser and mapping without touching the database. One Bandcamp request per run, plus one per release page with `--detail`; don't loop it.

There is deliberately no `--write`; to test the write path, point `SUPABASE_URL` at a branch database on purpose. And **don't reach for `CONTEXT` or `DEPLOY_PRIME_URL` in a function** — Netlify exposes only `URL`, `SITE_NAME` and `SITE_ID` at runtime, so an earlier `CONTEXT === 'production'` gate silently disabled cataloging entirely.

`release_catalog_state` is the observability surface (`last_attempted_at`, `releases_found`, `last_error`, `consecutive_failures`, `last_trigger`); `recordCatalogOutcome` reports a sudden drop to 0 releases to Sentry, since a parser break otherwise looks like an ordinary success.

Rendering a release page locally is in `api/edge/CLAUDE.md`, "Seeing the release page locally".

### Keeping catalogues fresh

Catalog triggers are all demand-driven — a save, an artist's own button, the admin command, a collection import — and `check-releases` only *reads* the catalogue, so without a scheduled refresh an artist saved once is catalogued once and their alerts quietly stop. `api/functions/recatalog-sweep.ts` fixes that, run every twelve hours by `recatalog-sweep.yml` at 25 artists per run (50 a day).

**Search is deliberately not a trigger, directly or via the sweep** — queuing a crawl per Bandcamp-linked search result made an unauthenticated path the site's largest producer of database writes and exhausted the Supabase disk I/O budget; letting every searched artist into the sweep's pool did the same one step removed (the pool grew ~46 artists a day against the sweep's 50, so nearly every slot was a first-time crawl). Don't reintroduce either. The off-switch is the `RELEASE_CATALOG_ENABLED` env var — deleting it in Netlify stops cataloging with no deploy.

**The sweep's attention is demand-gated.** An artist gets a *first* catalogue only if they are saved by a fan, hold a verified claim, or appear in a connected Bandcamp collection — and since disk I/O round 6 (2026-09-19) the same three signals gate the *refresh* too: an artist already catalogued whom nobody follows is frozen rather than re-crawled (their `release_catalog_state` row stays, their page keeps showing the stored catalogue; prices go stale, the page does not empty). Everyone else with a crawlable link is counted as `awaitingDemand` (never catalogued) or `frozenCatalogues` (catalogued, frozen) in the sweep's log and left alone. Crawlable means **a real bandcamp, discogs, faircamp, jamcoop or mirlo link** (`CATALOGUEABLE_PLATFORMS` in `catalogueable-platforms.ts`) — `isCatalogueableLink` also excludes the `bandcamp.com/search?q=` placeholder links, which were once the only failures in `release_catalog_state`. **The sweep and `catalogArtist` read that one list** (`hasCatalogueableLink`), because an artist with only an official site is recorded as a *failure*, so sweeping them poisons `consecutive_failures`. The placeholder-link rule is the one part still written twice, in `isCatalogueableLink` and in the SQL of `stale_catalog_candidates`; change those together. The sweep asks `requestArtistCatalog` for up to 25 under the `scheduled` trigger, but `claimArtistForCatalog` (7-day cooldown plus per-trigger hourly cap) is the authority, so running it twice is a no-op.

**The Bandcamp pass also repairs a deleted artist photo.** Search never writes to a claimed artist's row, so their `artists.image_url` stays what it was when they claimed, and Bandcamp deletes the old file when they change their photo. `refreshDeadArtistPhoto` (`artist-photo-refresh.ts`) replaces it with the `/music` page's `og:image`, but only when the stored photo answers 404 or 410, the page's band name matches the artist, the new photo is on Bandcamp's image host, and they haven't set their own `custom_image_url`. It only ever replaces a stored photo — an empty `image_url` is never filled — and the write is guarded on the old URL (`replaceArtistPhoto`), so a newer search result wins. It is the one write the pass makes to a claimed row, allowed because `image_url` was never the artist's choice, and it leaves `updated_at` alone.

### Release dedup: what identity is, and what the date is for

One release exists on several platforms, described differently by each. **Under-merge, never over-merge** — a false merge asserts an artist made a record they didn't, and nobody would ever catch it. Before any tier, ingest asks whether the incoming listing is **already a source** on one of the artist's releases (`findReleaseBySource`, #554): if so it is that release, whatever its title says. Without it, a listing titled differently from the stored row (Mirlo's "Luminaires (single)" against a stored "Luminaires") made a phantom row that came back for review on every re-catalogue. Then three tiers:

1. **A hard identifier** (`discogs_master_id`, `musicbrainz_release_group_id`) — someone else's "these pressings are one album" conclusion. Wins outright.
2. **Identical `match_key`, unless the dates disagree** (`findExactReleaseMatch`). Merges.
3. **Containment between match keys, unless the dates disagree** (`findFuzzyReleaseMatch`). Never merges — flags both rows `needs_review` for `/admin/release-review`. Runs for Discogs, Faircamp, Jam.coop and Mirlo; the Bandcamp grid carries no dates and only matches exactly.

Writes follow three more rules (`persistReleases`): never overwrite a stored value with null, never touch a column listed in the release's `curated_fields` (what a verified artist edited), and if a new release's source write fails, delete the release in the same pass (#555 — 676 source-less releases had built up before that guard). One exception to the first: Faircamp names image files after the build and deletes the old ones on a rebuild, so a Faircamp pass replaces stored artwork that the same Faircamp site served (`isStaleFaircampArtwork`, #831); artwork from any other host stays. Faircamp also catalogues only the releases the site's homepage credits to the artist by name (an empty credit means the site's own artist), so a label's Faircamp no longer hands its whole catalogue to whichever artist was crawled first.

Three measured rules hold the tiers together:

- **Release type is not identity, and restoring it would be a regression.** Discogs has no type field for a master, so 92% of its rows are `other` where Bandcamp says `album`; keying on `(release_type, match_key)` left 1,181 identical-title pairs (931 with no date saying they differ) duplicated on artist pages, unmerged and almost never flagged.
- **`releaseDatesDisagree` replaces it, and cuts both ways.** It compares only as far as the *coarser* precision vouches for — hence the stored `date_precision`, since a Discogs bare year arrives as `2020-01-01`. **A missing date is never disagreement.** As a veto it also keeps the review queue usable.
- **A release may hold several sources per platform.** Uniqueness is `(release_id, platform, COALESCE(external_id, ''))` — at most one id-less source per platform, since two of those can't be told apart. Global `UNIQUE (platform, external_id)` is untouched and keeps re-crawls idempotent.

Two consequences of that last rule: **render every "where to buy" list through `oneSourcePerPlatform`** (`api/shared/release-display.ts`, Node + Deno) or `orderedSourcePlatforms`, or you print "Discogs · Discogs" and one payout twice; and **`persistDiscogsReleases` must look up master ids in `release_sources` too**, since `releases.discogs_master_id` holds only the survivor's — without it the next pass re-creates the merged-away master and the review queue refills forever.

Rule changes only affect tomorrow: ingest compares what it is *writing* against what is stored. `npm run dedupe:releases` applies current rules to the existing catalog — report-only by default, `--write` to apply, merging through `mergeReleases`.

### Licenses

What a release may be used for ("CC BY-NC 4.0"), read from Bandcamp, Jam.coop and Mirlo on the same requests that read prices. `release_sources.license` holds each platform's claim and `releases.license` the artist's own choice from Manage Releases; `api/shared/license.ts` has the codes, the wording and the rule for combining them, worked out on read.

- **The artist's choice wins; otherwise the strictest claim does** (Brandon, 2026-12-26), between platforms and between the three places one Bandcamp page states it, which do contradict each other. Too strict costs someone a permission request; too open costs an artist control of their work.
- **Null is "we don't know", never "all rights reserved".** An unrecognised value is null too, including a Mirlo `licenseId` missing from `MIRLO_LICENSES`.
- **A page that was read and states no license clears the stored one**, the exception to "never overwrite with null": an artist who withdraws an open license must not keep it here.

- **The Mac app and the extension hold no license rules.** They show the server's words: `license` on `/api/release` and `licenseTag` on `/api/artist-page`. Don't give them a copy of `license.ts`.

**The backfill is temporary.** `license-backfill.yml` starts `license-backfill.ts` every two hours, which has `license-backfill-background.ts` read 100 pages catalogued before licenses were kept (`license_checked_at IS NULL`), including artists nobody follows. It writes only the license, so their prices stay frozen. When a run reports `remaining: 0`, delete all three.

### Collections, and why most items start unlinked

**Bandcamp collection.** `/settings` connects a fan's Bandcamp account through `me-bandcamp.ts`, which stores encrypted Subsonic credentials (`credential-crypto.ts`); `bandcamp-sync-background.ts` imports, `me-collection.ts` hides items, `collection-art.ts` proxies cover art at `/api/collection/art/*`. Matching is under "Collections" below.

A Bandcamp import (`bandcamp-sync-background.ts`) writes a `collection_items` row per album and attaches a release only when one already exists, so most of a real collection arrives unlinked — the fan bought from artists nobody has ever searched.

**There is no source URL to fall back to.** Bandcamp's Subsonic API returns `id`, `name`, `artist`, `coverArt`, `year`, `genre`, `created` and nothing else, so "just link to Bandcamp" isn't available and deriving `<artist>.bandcamp.com/album/<title>` mints 404s. Don't reach for it.

`collection-matching.ts` closes the gap in two halves: `resolveCollectionArtists(userId)` at the end of a sync, on **both** the success and failure paths (it touches neither the Subsonic API nor the credential, so a Subsonic 500 must not block discovery), and `linkCollectionItemsForArtist` at the end of every catalogue pass, attaching releases to waiting items forever after.

Matching is exact on `releases.match_key` via `releaseMatchKey`, the function that produced the column. **Use that one, never `normalizeForComparison`**: it strips to `[a-z0-9]`, so a title with no Latin characters normalizes to empty and can never match. A near-miss stays unlinked on purpose — a collection page asserts a specific person bought a specific record.

## The artist plan

$2 a month or $20 a year on Unstream's own Stripe account, not Connect (spec: `docs/specs/artist-plan-spec.md`). Behind the `artistPlan` flag, the admin always (`artistPlanOpenTo`). Who is on it is `artistPlanTier` (`artist-plan-db.ts`): a row in `artist_plan_subscriptions` for the current Stripe mode whose status is active, trialing or past_due, and its `tier`, which comes from the subscription's price, never its metadata. `basic` is the $2 plan, the only one sold; `fans` is a later $5 plan. **The admin's own artists have every feature for free, the fan list included** (Brandon, 2026-12-29): `artistPlanTier` answers `fans` for an artist whose verified owner has the `ADMIN_EMAIL` address (the `artist_owned_by_email` database function), so public pages and custom domains know it too. The edge copy is `readPageStyle`. **Gate on `hasArtistPlan` (any tier), except the fan list, which is `hasFanList`** (`fans` only, so closed to everyone else for now; export and removal stay open to the owner). The row is written only from Stripe's current state (`artist-plan-webhook.ts` re-reads the subscription for every event), so order and replays don't matter. What it gates: `fan-list-*` and `artist-fans.ts` (double opt-in, tokens kept as hashes, the signup answer never says whether an address is on a list), `tracked-links.ts` (counts are `link:` and `link_click:` rows in `artist_analytics`), the 30-day free analytics window in `analytics-stats.ts` (a read limit only, and only for accounts the plan is open to), the artist's own accent color and heading font (`page-style.ts`; the lists and their CSS are in `api/shared/page-style.ts`, drawn by the SPA and both edge renderers, which check the plan themselves, so a lapsed plan falls back to the default and keeps the choice), and custom domains (`custom-domain*.ts`, `cloudflare-saas.ts`; served by `workers/custom-domains`, swept daily with a 14-day grace period). Direct support links stay free; never gate them.

## Artist patronage (tips)

**Patronage (tips).** One-off tips through each artist's own Stripe account, live on `main` since #575 and open to artists (several have enrolled); see "Artist patronage (tips)" below. A fan's own tips are the **Tip History** section of `/settings` (`me-tips.ts`); `/tip/thanks` deep-links to `/settings#tips`.

Spec: `docs/specs/artist-patronage-spec.md`. **Money never sits in Unstream's Stripe balance except Unstream's own application fee** — every payment is a direct charge on the artist's own Standard connected account (§2 "The line"). Don't build anything that holds, pools, forwards or conditionally releases money; that's money transmission.

- **Phase 1 ("I'd tip them", Play my city) was dropped** (Brandon, 2026-09-28): a demand test for something artists can already get through their own Ko-fi/Patreon links, and too little traffic for city counts to mean anything. Don't rebuild it without a new decision.
- **Phase 2 (one-off tips):** `stripe.ts` (fetch client behind the SSRF allowlist, signature check), `tips-db.ts` (`tipEligibility` is the single definition of "can take a tip"), `tips-connect|settings|checkout|webhook.ts`, `admin-tips.ts`. Fee math in `api/shared/tips.ts`, used by server and tip page alike; the server recomputes every figure.
- **The fan's side needs no account.** A signed-out tip is still a tip; the sign-in offer comes *after* paying, on `/tip/thanks`, which saves the tip to the account by its Checkout Session id (`POST /api/me/tips`: only a paid Unstream session for that artist, under a day old, that nobody has claimed). Signed-in fans see their tips in `/settings` (`YourTips`, hidden until there's one). The webhook sets the charge's `receipt_email` from Checkout's email so a receipt always arrives — passed to Stripe, never stored. Refunds are the artist's; Unstream has no refund button.
- **`livemode` on every Stripe-backed row.** `npm run dev` writes to production Supabase with a test key, so accounts are keyed `(artist_id, livemode)` and every read filters on the key's mode (`isLiveMode()`). Test keys in every Netlify context but Production.
- **Tips are open to every artist with a verified claim**, with no feature flag (`tipsArtists` and `tipsFans` were retired in UNS-251). Fans only get a Tip button for an artist an admin approved, and that approval is what limits who can be paid. To stop all tips, take the Stripe key away ("Tips ship dark" below).
- **A tip is recorded only for a checkout Unstream started** (2026-12-03). `tips-checkout.ts` writes each session it creates to `tip_checkouts` with the figures it computed, and the webhook records a paid session only if it finds it there, taking the artist, amounts, fee, goal and fan from that row. Never trust a session's metadata: the payment is on the artist's own Stripe account, where they can create sessions with any metadata, and doing so used to let them add tips to their own totals or to any fan's Tip History. A paid session with no row is reported to Sentry ("paid checkout that Unstream did not start") and not recorded.
- **Webhook status only moves forward.** Stripe doesn't order events, so every `tip_payments.status` write is conditional on the status it leaves (succeeded → refunded/disputed; disputed → succeeded only on a won dispute; refunded → succeeded only when a refund fails). Rows are created only by `checkout.session.completed`; `payment_intent.*` is ignored, and events from the other Stripe mode are dropped up front. Partial refunds live in `refunded_cents`, and **every money figure counts `amount − refunded share`** (`keptAfterRefund` in `api/shared/tips.ts`, the same arithmetic in `get_goal_progress` / `get_artist_tip_totals`). Unstream's fee goes back in proportion on refunds and in full on a lost dispute. Subscribed events are listed at the top of `tips-webhook.ts`.
- **Disconnecting isn't final:** `account.application.deauthorized` sets `deauthorized_at`, which reads everywhere as "no account"; reconnecting creates a new Stripe account into the same row with approval reset. Goals carry `livemode` too. No Unstream fee in BR/MY/TH (`NO_APPLICATION_FEE_COUNTRIES`: Stripe forbids it there).
- **Tips ship dark:** with no `STRIPE_SECRET_KEY`, the Tips button on `/my-artists` doesn't appear (`/api/tips/settings?summary=1` says so) and no Tip button appears anywhere.
- **Each thing an artist manages is its own page** (`/tips/:slug` for tips, where Stripe onboarding returns): `apps/web/CLAUDE.md`, "Artist management pages". The old tab addresses still redirect; don't remove them.
- **Phase 3 (the tab): the gate passed** in test mode on 2026-10-03 (`docs/specs/artist-patronage-phase3-gate.md`): cloning a saved card to an artist's account and charging it off-session works, and a fresh clone per run needs no extra table. Not built; building it is Brandon's decision.
- **A live Stripe key under `npm run dev` switches tips off.** `stripeMode()` returns null (which
  every caller reads as "tips are off") for a live key when `isProductionSite()` is false, and
  reports it once. **Netlify deploy previews are not covered:** a preview's `URL` is the
  production address, so the Deploy Preview context must keep its test key.
  `api/lib/production-site.ts` is the one definition of "production" that this and the Sentry
  environment use.

## Notes kept in other files

- **Feature flags** are read here (`feature-flags.ts`), and every flagged endpoint shares a gate function. The rule is about what the browser may decide, so it is written up in `apps/web/CLAUDE.md`, "Feature flags: the server decides, everywhere".
- **Release alerts and feeds** (`check-releases.ts`, `notifications.ts`, `feed-releases.ts`, `me-feed-token.ts`): `apps/web/CLAUDE.md`, "Release alerts and feeds". A feed token is minted only on an explicit press.
- **Saved artists and public lists, the artist menu (`me-artist-nav.ts`), newsletter signup, the widget, `purge-cache.ts`**: the matching entries under "Feature surfaces" in `apps/web/CLAUDE.md`.
- **`social-card.ts`**: `scripts/CLAUDE.md`, "Social posts".
- **`platforms-list.ts`** is one of the platform registry's hand-kept copies: `api/CLAUDE.md`, "Platform registry".
- **Function-to-function calls and Cloudflare**: "Auth on the server" above; the incident is in `docs/engineering-history.md`.
