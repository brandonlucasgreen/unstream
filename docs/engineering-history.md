# Engineering history: the evidence behind the rules

The `CLAUDE.md` files state the rules this codebase runs on: the root one holds the rules
for every change, and one in each directory (`api/`, `api/functions/`, `api/edge/`,
`apps/web/`, `apps/mac/`, `apps/extension/`, `scripts/`, `supabase/`) holds the rules for
that area. This file holds the measurements, incidents and abandoned approaches that
produced them — the *why*, at the length the why actually needs. Each section here backs a
section in one of those files; the root file's "Where things are" says which file covers
what.

Read this when you are about to change one of those rules, or when a rule looks arbitrary
and you want to know what it cost to learn. **Treat every number as a dated measurement,
not a current count** — re-measure before reasoning from one.

Related, more specific documents:

- `docs/specs/supabase-disk-io-investigation.md` — the full disk I/O investigation, confirming SQL, escalation ladder
- `docs/specs/bandcamp-coverage-research.md` — Bandcamp discovery research; §1 confirms the dead `api/search/` files
- `docs/postmortems/UNS-100-bifurcation-retro.md` — the two-renderers-for-one-URL bug loop (UNS-70/71/73/94/97/99/100)
- `docs/postmortems/2026-06-28-pr295-migrations-not-deployed.md` — migrations that didn't deploy
- `docs/postmortems/2026-08-01-sentry-silent-and-artist-pages-404.md` — silent Sentry, 404ing artist pages
- `apps/mac/docs/sparkle-updates.md` — Sparkle signing and sandbox detail

---

## Build order: the sitemap that shipped nothing for four weeks

**Rule it produced:** every generator must run before `vite build`.

`publish` is `apps/web/dist`, and `vite build` populates it by copying `apps/web/public/`.
So anything written to `public/` *after* `vite build` lands in a directory Netlify never
publishes.

The sitemap step used to run last. `apps/web/public/sitemap.xml` was therefore regenerated
on every build and then thrown away, and production served the last *committed* copy
instead — frozen at 2026-08-01 for four weeks. The generator's own "stop listing URLs that
404" logic (#385) never once took effect in production during that window.

The symptom is invisible in the build log: the generator prints a cheerful success either
way. Verify by diffing the deployed artifact against the committed file, never by reading
the log.

---

## Redis is metered: how the command budget was exhausted

**Rules it produced:** every extra limiter has to earn its round trip; batch reads that
share a request; never spend two commands answering one question; don't cache a constant.

Upstash's free tier is 500,000 commands a month (~16,600/day). It is a *command* budget,
not a bandwidth or storage one. The site went through it in August 2026 at genuinely low
traffic, because nothing here is expensive per request — there are just a lot of small
requests, each paying a fixed Redis tax before doing any work.

The arithmetic that matters, per user search:

| Step | Requests |
|---|---|
| Typeahead, on every debounced typing pause | 4-5 |
| `/api/search/sources` | 1 |
| `/api/search/musicbrainz` | 1 |
| Analytics POSTs | 2-3 |
| Artist page | 1 |
| **Total** | **~10** |

*Every one* of those went through `checkRateLimit`. So per-request overhead is multiplied
by ten before a single search happens.

### Why only `strict` has a daily quota

`Ratelimit.limit()` is one round trip whose sliding-window Lua script runs `GET`, `GET`,
`INCRBY` and (on a new window) `PEXPIRE`. `checkRateLimit` used to run a per-minute *and*
a per-day limiter on every tier, so every request paid twice over.

`strict` keeps its daily quota because it fronts search, which fans out to a dozen partner
sites, and because its 500/day is a documented promise to anonymous v1 callers in
`docs/openapi.yaml`. `standard`, `lenient` and `account` had 1000/5000/2000-a-day quotas
no real person had ever approached; their per-minute windows (30/120/60) still bound the
damage. A new daily quota has to earn its round trip.

### Why the search fan-out shares one read

The fan-out reads one cache key per platform for the same query. `cachePrefetch` does them
in a single `MGET` and hands the result to each fetcher via `cacheGetOrFetch`'s
`prefetched` argument. The fetchers still own their own TTLs, `shouldCache` predicates and
write-backs — only the read is shared. Add a new cached platform to that key list in
`searchAllPlatforms` rather than letting it issue its own `GET`.

### The two traps

**Don't cache a constant.** `searchAmpwall` is still a stub with no outbound request, and
it used to run its empty result through Redis — a `GET` per search, plus a `SET` per miss,
to remember a compile-time constant. Cache a value when there is a real fetch to protect.

**A warm container is free; Redis is not.** `getMergeOverrides` / `getLinkSuppressions` are
read on every search and again during Phase 2 enrichment, and they are identical for every
visitor. They now sit behind a 60-second in-process memo in `db.ts` as well as the Redis
cache. Sixty seconds is deliberately short so `invalidateAdminListCache` keeps its meaning:
an admin edit still lands everywhere within a minute. This is the exception, not a pattern
to spread — those two lists are the only values that are global, tiny, and read on every
search.

`checkSentryDedup` was `GET` then `SET`; it is now a single `SET ... NX EX`, which is half
the cost and atomic besides.

`.github/workflows/upstash-keepalive.yml` is unrelated to any of this — it writes one key
twice a week so the free-tier database isn't reaped for inactivity, which silently killed
caching and rate limiting once. It costs 8 commands a month.

---

## Why search is no longer a cataloguing trigger

**Rule it produced:** demand-driven triggers only, plus the twice-daily sweep. Search
doesn't queue crawls.

`persistSearchResults` used to hand every Bandcamp-linked artist in a result set to the
crawler. That made an unauthenticated, traffic-driven path the site's largest producer of
database writes: 60 first-time crawls an hour, against the sweep's 100 a *day*. Each one
inserted rows into three six-index tables and then re-read them monthly forever.

That exhausted the Supabase disk I/O budget for the third time, after two rounds of
per-operation fixes (#443, #463, #464) that never touched the volume. Full reasoning,
the confirming SQL, and the escalation ladder if the warning returns:
`docs/specs/supabase-disk-io-investigation.md`.

Until 2026-09-13 a searched artist was still reached, because the sweep's pool was every
artist with a catalogue-able link. It no longer is — see the next section.

The whole feature's off-switch remains the `RELEASE_CATALOG_ENABLED` env var: deleting it
in Netlify stops cataloging with no deploy.

### Why the sweep builds only for saved, claimed and collected artists

**Rule it produced:** a first catalogue needs demand — a save, a verified claim, or a record
in a connected collection. Already-catalogued artists keep refreshing whoever they are.

The pool went the other way first. Saved-only is how the sweep shipped; measured 2026-08-02,
there were 2,564 artists with a catalogue-able link against 9 saved by anybody, so the
sweep's whole universe fit in one batch and it sat idle almost every run, and `/a/:slug`
renders a release list for any catalogued artist. So the pool became everyone with a link.

That made the pool a function of search traffic. `persistSearchResults` stores a link row
for every artist a search resolves, and the sweep's own logs showed the consequence: 2,564
artists on 2026-08-02, 4,456 on 2026-09-12 — about 46 new a day against a sweep of 50 — and
21–23 of every 25 picked never attempted before. A first-time catalogue is the expensive
case (seven indexes on `releases` per row, sources, offers, up to 40 detail pages) and the
diffing from disk I/O round 4 cannot make it cheaper, so halving the cadence halved the
writes and the Supabase warning came back within a week. Search still decided what got
catalogued, one step removed from the trigger removed above.

The product judgement, from the owner: most searches are for large artists whose
discography is a click away on Bandcamp or Qobuz, and the release pages earn their keep for
small, claimed artists promoting their own work as an alternative to Linktree or Odesli. So
a first crawl now needs one of three signals, and the searched-but-unwanted tail is counted
in the sweep log as `awaitingDemand` rather than crawled. Existing catalogues are not frozen,
because a page showing a stale price is a transparency problem; if the I/O graph still
doesn't settle, stopping the refresh of non-demand artists is the next dial.

Collections are in the list because the import asks for only the first 25 artists of a sync
directly and relies on the sweep for the rest — dropping them would have silently broken the
gap report. The arithmetic and the advisor findings that turned out to be irrelevant are in
`docs/specs/supabase-disk-io-investigation.md`, Round 5.

### Why the pool and `catalogArtist` must agree

An artist with only an official site is recorded as a *failure* by `catalogArtist`, so
sweeping them poisons `consecutive_failures`. `CATALOGUEABLE_PLATFORMS` in `db.ts` and
`catalogArtist`'s "no bandcamp, discogs, faircamp, jam.coop, or mirlo link stored" check
therefore have to change together. Mirlo was added to both in the same PR (#415) for
exactly that reason.

### Why the sweep reports rather than 202s

`getStaleCatalogCandidates` drops artists inside the 7-day re-catalogue cooldown up front,
reading the same `RECATALOG_COOLDOWN_HOURS` constant, so a bounded batch isn't spent on
artists that would be refused a moment later. But `claimArtistForCatalog` — that cooldown
plus the per-trigger hourly cap — stays the authority, which is why running the sweep twice
is a no-op.

It returns a real summary rather than 202, and any refusal is a non-2xx that fails the
workflow. A scheduled job that reports success while doing nothing is the same silent
failure the sweep was built to fix.

Cadence is 25 artists per run, every twelve hours — 50 a day, halved from 100 in disk I/O
round 4. The workflow comment says when to put it back.

---

## PostgREST's silent 1,000-row cap

**Rule it produced:** page every read whose table can exceed 1,000 rows (`readAllPages`, or
`.range()` in a loop).

PostgREST caps every response at 1,000 rows whatever limit you ask for, and truncates
*silently*. A single `.select()` over `artist_links` returns 1,000 of ~3,900 rows and looks
completely successful — which would hide three quarters of the sweep's pool.

---

## Release dedup: the measurements behind the three tiers

**Rules they produced:** under-merge, never over-merge · release type is not identity ·
dates are the separator · a release may hold several sources per platform.

### Why release type was removed from identity

Discogs' artist listing carries no type field for a master, so 92% of Discogs rows are
typed `other` while the same record arrives from Bandcamp as `album`. Keying identity on
`(release_type, match_key)` meant those two could never meet.

Measured 2026-08-29: 1,181 pairs of byte-identical titles under one artist sat on artist
pages twice — unmerged *and* unflagged, because flagging was type-scoped too.

Where the types genuinely differ and both are meaningful, the data still says one record.
`Live At The Echo` filed 'live' by one source and 'album' by the other, same day, is one
album. Putting type back into identity would be a regression.

### Why `date_precision` is stored, and why a missing date is not disagreement

`releaseDatesDisagree` compares only as far as the *coarser* of the two precisions vouches
for. Discogs' bare year arrives as `2020-01-01` and means "sometime in 2020", so comparing
it to a Bandcamp day as a full date would call every such pair different.

A missing date is never disagreement. The question the function answers is "do we have
evidence these are two records", and silence is no evidence.

### Why the date veto is what makes the review queue usable

Of 858 fuzzy pairs in the catalog, 687 are pairs whose day-precision dates differ, and
every one sampled was a false positive — "Acid Dub Versions III" against "II", four volumes
of "As I Hear Them In My Head".

A queue that is 80% noise trains its reviewer to dismiss without reading, which is worse
than no queue.

### Why uniqueness changed to allow several sources per platform

Since `20260829120000_release-sources-multi-per-platform.sql`, uniqueness is
`(release_id, platform, COALESCE(external_id, ''))`.

Discogs files two masters for one record often enough that 59 duplicate pairs had a Discogs
source on both sides, and the old `UNIQUE (release_id, platform)` made every one of them
unmergeable. At most one source per platform may lack an id, because two id-less rows on
one platform can never be told apart. The global `UNIQUE (platform, external_id)` is
untouched and still keeps re-crawls idempotent.

Two consequences that are easy to reintroduce as bugs:

- Anything rendering a "where to buy" list must go through `oneSourcePerPlatform`
  (`api/shared/release-display.ts`, importable from both Node and Deno) or
  `orderedSourcePlatforms`, which dedupes. "Discogs · Discogs" reads as a bug and prints
  one platform's payout twice.
- `persistDiscogsReleases` looks up a master id in `release_sources` as well as in
  `releases.discogs_master_id`. The release column holds exactly one, and a merge keeps the
  survivor's — so without that second lookup the next catalogue pass wouldn't recognise the
  merged-away master and would re-create it. That is how a review queue refills itself
  forever.

### Changing a rule only changes tomorrow

Ingest compares a release it is *writing* against what is stored, so nothing already in the
catalog is revisited. `npm run dedupe:releases` applies the current rules to what's already
there — report-only by default, `--write` to apply — and it merges through `mergeReleases`
rather than a copy of it.

---

## Collections: why there is no source URL to fall back to

**Rule it produced:** never derive a Bandcamp album URL; match on `match_key` via
`releaseMatchKey` or leave the item unlinked.

Bandcamp's Subsonic API returns `id`, `name`, `artist`, `coverArt`, `year`, `genre` and
`created` — and nothing else. No album URL, no artist URL. So "just link to Bandcamp" is
not available, and deriving `<artist>.bandcamp.com/album/<title>` mints 404s.

Most of a real collection arrives unlinked because the fan bought from artists nobody has
ever searched, so there is no `artists` row to match against.

### Why discovery runs on the failure path too

`resolveCollectionArtists(userId)` runs at the end of a sync on **both** the success and
the failure path, and after the connection row is written either way. It reads stored
`collection_items` and probes `<slug>.bandcamp.com/music`, touching neither the Subsonic
API nor the credential — so a Subsonic 500 (routine in this beta) must not block discovery
for items imported days earlier.

It requests catalogues for up to 25 artists, matching `MAX_ARTISTS_PER_REQUEST`, which
silently slices anything longer. The rest ride the twice-daily sweep.

`linkCollectionItemsForArtist(artistId, name)` runs at the end of every catalogue pass in
`catalog-artist-background.ts` — the moment the releases exist — and attaches them to the
items that were waiting. It re-runs forever, so a release added later still finds fans who
own it.

### Why `normalizeForComparison` is the wrong function here

It strips to `[a-z0-9]`, so any title with no Latin characters normalizes to the empty
string and can never match. Use `releaseMatchKey`, the function that produced the
`releases.match_key` column.

A near-miss stays unlinked on purpose: a collection page asserts that a specific person
bought a specific record.

---

## Why release cataloguing can't be tested on a preview or locally

**Rule it produced:** use `npm run ingest:try`; never set `RELEASE_CATALOG_ENABLED`
locally.

Deploy previews and local runs both point at **production** Supabase, so an ungated preview
would write real `releases` rows and spend the real hourly crawl budget. Setting the flag
locally would have your laptop writing production data.

### The `CONTEXT` trap

This used to gate on `CONTEXT === 'production'`, which silently disabled cataloging
entirely. Netlify exposes only `URL`, `SITE_NAME` and `SITE_ID` to a serverless function at
runtime, so `process.env.CONTEXT` is `undefined` in every deployed function. Don't reach
for `CONTEXT` or `DEPLOY_PRIME_URL` in a function — neither exists there.

### Why there is deliberately no `--write` flag

Everything with a decision in it lives upstream of the database, and `persistReleases` is
covered by unit tests plus a migration validated against a real Postgres. To test the write
path, point `SUPABASE_URL` at a branch database on purpose.

### What the preview harnesses do and don't cover

`npm run dev` renders `/a/{artist}/{release}` through the real `api/edge/release-page.ts`,
and behaviour matches production exactly — verified 2026-08-15: an uncatalogued release
302s to the artist page locally and in production alike. `npm run dev:fast` cannot, because
bare Vite runs no edge functions at all.

The remaining gap is data, not rendering. `netlify dev` reads production Supabase, where a
release only exists once demand-driven cataloging has run for that artist. `npm run
preview:release` closes that gap: it fetches the real `/music` grid, lists the discography,
and renders any release through the **real** edge function — same template, same payout
maths — fetching that release's page from Bandcamp on demand. Only the two database reads
are stubbed; there is no database connection, so nothing can be written. One Bandcamp
request per release page you open.

### The observability surface

`release_catalog_state` holds `last_attempted_at`, `releases_found`, `last_error`,
`consecutive_failures`, `last_trigger`. A run that suddenly finds 0 releases where it
previously found 20 is a parser break or a bot challenge, not an artist deleting their
catalog — `recordCatalogOutcome` reports exactly that transition to Sentry, since it is
otherwise recorded as a perfectly ordinary success.

### The six days nothing was catalogued (2026-10-12 → 2026-10-18)

**Rule it produced:** function-to-function calls go to `internalFunctionOrigin()` (the site's
`netlify.app` host), never `URL`, and only a 202 counts as delivered.

Cloudflare's free-plan Bot Fight Mode was switched on for unstream.stream on 2026-10-12. It
has no exceptions and runs before any skip rule, so it challenged the GitHub runner calling
the sweep (#606) — and, unnoticed, every Lambda calling `catalog-artist-background` at `URL`,
which is unstream.stream. `requestArtistCatalog` counted any response that didn't throw as
delivered, so the challenge's 403 read as success. The sweep logged `requested: 25` every run
while nothing ran: its `inCooldown` drained from 171 (10-08) to 65 (10-17) as cooldowns
expired unrenewed, and `stalestAttemptedAt` stayed frozen at 10-05. Saves, the artist's own
button and collection imports were no-ops for the same reason. Found while building #641;
fixed by turning Bot Fight Mode off, then by addressing the netlify.app host and checking for
the 202, so a Cloudflare setting can't do it again and a refusal fails the sweep loudly.

---

## Local dev: what the silent-failure traps cost

**Rules they produced:** delete a key from `.env` rather than leaving it blank; keep
`--strictPort`; in a worktree, pass `--functions` with the worktree's own folder.

### The empty-value shadow

A key present but blank in the local `.env` overrides the real value from the Netlify site
settings. `netlify dev` reports it as `Ignored project settings env var: X (defined in .env
file)`.

Three keys were blank this way until 2026-08-15 — `VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY` — which is why local auth never worked and
every signed-in endpoint failed. Check the startup log's `Injected project settings env
vars` list: a key you need should appear there, not in an `Ignored` line.

### The stale port

`dev:fast` passes `--strictPort` on purpose. See the `[dev]` block in `netlify.toml` for
why removing it lets another checkout's leftover server answer everything.

### The worktree that served the main checkout

Found 2026-10-01 while building the Instagram card endpoint. In a worktree under
`.claude/worktrees/`, `npm run dev` answered the new `/api/social-card/*` route with
`Function not found...` and no error anywhere in the log: 73 functions loaded, the two new
files didn't. `.netlify/functions-serve/collection-art/collection-art.js` gave it away by
requiring `./Users/…/Projects/unstream/api/functions/collection-art.js`, the main checkout.

netlify-cli (23.13.3) finds the repository root with `findUp('.git', { type: 'directory' })`.
A worktree's `.git` is a file, so the search carries on up to the main repo, which these
worktrees sit inside, and the functions folder resolves there. `--cwd .` doesn't change it;
`--functions "$PWD/api/functions"` does. A function that exists in both checkouts is the worse
case: it loads, and runs the main checkout's code. Edge functions resolve the same way, and
`--functions` doesn't move them (`.netlify/edge-functions-serve/dev.js` still imports
`…/Projects/unstream/api/edge/*.ts`); netlify dev has no flag for their folder, so edge-function
work in a worktree can't be checked with `npm run dev` at all.

### Why there is no preview to fall back on

#451 disabled Deploy Previews outright (`[context.deploy-preview] ignore = "exit 0"` in
`netlify.toml`), because they were ~280 of a 300-minute monthly allowance — the largest
single cost on the site. Production deploys at the same cadence fit.

That block's own comment says previews should come back "once local dev can stand in for
them". Until then, `npm run dev` is the only way to exercise the real backend before
merging, so treat a gap in it as a real gap rather than an inconvenience.

### `deno.lock` drift

Running `npm run dev` rewrites `deno.lock`, because it re-resolves the edge functions'
imports against the current `package.json`. That shows up as an unrelated modified file:
`git checkout -- deno.lock` before committing, same habit as the generated feed XML.

The drift it keeps re-applying is real, though — the committed lock predates `@sentry/node`
and `@testing-library/*` being added, so it is worth refreshing deliberately in its own PR.

### Why the `apps/web/server/` shim is not the backend

`apps/web/vite.config.ts` installs `handleApiRequest` from `apps/web/server/api.ts`, with
its own search implementation in `apps/web/server/search/*`. It has drifted from
`api/functions/` and only `dev:fast` uses it.

Editing `api/functions/search-sources.ts` does not change what `dev:fast` returns, and
editing `apps/web/server/*` does not change production. Concretely: the shim's
`/api/suggest` returns a hardcoded empty list, where `npm run dev` returns real rows from
the `artists` table.

---

## The migration that blocked `main` for 30 hours

**Rule it produced:** if you apply a migration ahead of its merge, merge it promptly — and
check the workflow went green.

`supabase db push` refuses to run when production has an applied version that isn't in
`supabase/migrations/` locally, and it aborts *before applying anything*. So one migration
applied from a branch that then sits unmerged blocks everybody's migrations on `main`,
silently.

This happened. `20260809120000_bandcamp-collection.sql` went to production on 2026-08-09
from the still-open PR #438, and three consecutive runs on `main` then failed without
applying anything. One stranded migration added `releases.alert_sent_at`, which
`api/functions/notifications.ts` had already shipped code against — so release alerts were
down for about 30 hours. The fix was to add the missing file to `main` so the repo again
recorded what production has.

Running the workflow by hand (`workflow_dispatch`) from a feature branch is sometimes
necessary, since deploy previews share the production database and an additive migration
has to land early for the preview to exercise it. The failure mode is loud in Actions and
invisible everywhere else.

### Why `--project-ref` is not an option any more

`migrate:dry-run` and `migrate:list` use `--linked`, matching the workflow. The CLI dropped
`--project-ref` from these commands, and passing it makes them print a help blob and exit
*without* checking anything — which reads like a clean run. If you see `Cannot find project
ref`, run `npm run migrate:link`. `supabase link` writes only to the gitignored
`supabase/.temp/`.

The dry run needs credentials, so it can't substitute for validating a migration's SQL. For
that, run it against a throwaway Postgres in Docker — that's what caught the scoping on
`20260803000000_clear-bandcamp-placeholder-404-backoff.sql`.

---

## Why the test suites left the build

**Rules they produced:** `npm run verify` is the gate; a red CI run does not stop a deploy.

The suites run in GitHub Actions (`.github/workflows/ci.yml`) on every PR and every push to
`main`, because Actions minutes are free on this public repo while a Netlify deploy is not.

Netlify builds whatever lands on `main` regardless of CI. Requiring the `verify` check in
GitHub's branch protection rules for `main` is what would restore the old guarantee; until
that's enabled, merging a red PR deploys it. **Enabled 2026-12-01** as the ruleset "main:
required checks" (`verify`, `edge-typecheck` and the three QA jobs from `qa.yml`), with two
bypasses: the admin role, for an emergency merge past a broken check, and deploy keys, for
the weekly social-posts history commit. GitHub refuses GitHub Actions itself as a bypass on a
personal-account repo, so that workflow pushes with its own deploy key
(`SOCIAL_POSTS_DEPLOY_KEY`), the repo's only one; a new deploy key would inherit the bypass.
**Ended 2026-12-26 (UNS-246):** the weekly job moved to the private `unstream-automations` repo and
keeps its history there, so nothing needs that key or the deploy-key bypass any more.

`npm run lint` is not in the gate because ESLint reports 64 pre-existing errors (unused
vars and `any` in test files, plus a few pages), so enforcing it would fail every PR for
reasons unrelated to the change. Worth clearing separately; until then, lint is advisory.

---

## Why not every push deploys

**Rule it produced:** `scripts/netlify-ignore-build.sh` exits 0 to cancel, 1 to build, and
every branch defaults to deploying.

A production deploy costs a flat 15 credits on Netlify's credit plans (build minutes on the
legacy plans), and an Apple-app bugfix used to buy a full deploy of the website. So the
script cancels the build when a push touches only paths Netlify never publishes:
`apps/mac/`, `apps/extension/`, `supabase/`, `docs/`, `.github/`, `README.md`, `CLAUDE.md`.

Every branch in it defaults to deploying, because a skipped deploy leaves production
silently stale — the worse of the two failures.

`data/` and `scripts/` are deliberately absent from that list: the whole `data/` tree is
copied into `dist/`, and `scripts/` generates the manifests, feeds and sitemap. If you add
a path whose contents reach the built site, check it isn't shadowed.

Since 2026-11-16 a `CLAUDE.md` in any directory counts as never published, because the
rulebook is now split across directories the build does read (`api/`, `apps/web/`,
`scripts/`). The two exceptions are `apps/web/public/` and `data/`: the build copies both to
the live site whole, so a file there is published whatever it is called.

---

## Pushing to a pull request that has already merged

**Rule it produced:** check a pull request's state before pushing to its branch, every time.

PRs here are squash-merged, so a commit pushed to a merged PR's branch is never an ancestor
of `main`. The push still succeeds and the closed PR shows nothing new, so the work looks
shipped.

It happened on 2026-11-03: four review fixes to the Campaigns tab were pushed to #743's branch ten minutes after it merged, and never reached `main` until Brandon noticed.

---

## Why `CLAUDE.md` is split by directory

**Rule it produced:** the root `CLAUDE.md` holds only what applies to any change and stays
under 25 KB; a rule that matters in one directory goes in that directory's `CLAUDE.md`.

Measured 2026-11-16: the root file was 446 lines and 92 KB, and every session loaded all of
it, whatever it was about to touch. Hard rules, the reasons for them and feature-by-feature
reference sat in the same long paragraphs, so the rules that mattered were hard to find.

Claude Code loads a directory's `CLAUDE.md` when it first reads a file in that directory, so
the area detail moved into eight nested files and the root dropped to 24 KB. Nothing was
rewritten in the move: a script checked that every sentence of the old file still exists in
the new set. A session that starts at the repo root has not loaded the nested files, which
is why the root file carries a map and tells the reader to open the area's file first.

Two limits to know about. `api/functions/` is one flat folder, so its file (36 KB) carries
search, releases, collections and tips together; there is no narrower directory to hang them
on. And never put a `CLAUDE.md` under `apps/web/public/` or `data/`, where the build would
publish it.

---

## Bandcamp discovery: why the search endpoint can't be used

**Rule it produced:** derive candidate slugs and probe `<slug>.bandcamp.com/music`; verify
both identity and substance.

`bandcamp.com/search` is behind a Fastly bot challenge and `Disallow`ed in Bandcamp's
robots.txt. `<slug>.bandcamp.com/music` is robots-permitted, and one request per candidate
resolves identity (`data-band`), release counts, location, release titles, and the artist
photo.

Both verification steps are load-bearing: a slug existing doesn't mean it's the right
artist, and a name matching doesn't mean it's a real presence — parked, empty accounts match
`beyonce`, `sufjan`, `jackwhite`.

Negatives are cached too, otherwise every search for an artist who simply isn't on Bandcamp
re-probes forever.

The `probed_slugs` column exists because `query_norm` strips punctuation, but punctuation is
what generates extra slug candidates — so recording which slugs were actually tried is what
stops a cached negative from hiding an artist whose name has a hyphen.

Full research: `docs/specs/bandcamp-coverage-research.md`.

---

## The dead Vercel-era files in `api/search/`

**Rule it produced:** only `bandcamp-probe.ts` and `enrichment.ts` in that directory are
live.

`api/search/sources.ts`, `bandcamp.ts`, `site-search.ts` and `musicbrainz.ts` import
`@vercel/node`, which isn't even a dependency, and are imported by nothing. Editing them is
a classic wasted-session trap: the change deploys and nothing happens. Verified in
`docs/specs/bandcamp-coverage-research.md` §1.

**Removed on 2026-11-16**, along with `api/embed/bandcamp.ts`, once a grep confirmed nothing
imported them and no tsconfig included them. They are in git history. `api/search/` now holds
only live code (`bandcamp-probe.ts`, `enrichment.ts`, `commons-photo.ts`).

---

## The Dispatch: what changed on 2026-04-17

The Dispatch is a weekly music-industry briefing. It is now delivered to the
`#unstream-dispatch` Discord channel by a scheduled agent, and RSS publishing was retired.
Nothing new is written to `data/dispatch/`.

**Changed again 2026-12-26 (UNS-246):** the feed is back, built from public RSS sources by the private
`unstream-automations` repo and served from the cards CDN; `/dispatch.xml` redirects there. The April
archive moved with it, and this repo's generator and `data/dispatch/` were deleted.

## Social posts: what six months of metrics said

**Rules it produced:** spotlights are written for the featured artist to repost; prominent artists
get one post a week; questions to the audience are occasional; Instagram posts are cards Unstream
draws, for indie artists only; payouts come from the platform registry; a photo its host has
deleted is left off; a rejected post fails the run.

Measured from Buffer's per-post metrics for every post sent from 22 March to 30 September 2026
(Threads 188 posts, Instagram 177, Bluesky 178, LinkedIn 3).

### Why wording isn't the lever

On Threads the four artist-post templates landed at median views of 35, 39, 42 and 44, so the
wording barely moved anything. Artist posts sat at ~40 median views every month from April on.
What moved a post was a repost or quote: median 100 views with one, 38 without. Tagged indie
artists produced them: 34% of tagged indie posts got a repost or quote, against 10% untagged.
For prominent artists it was 5–7% whether they were tagged or not. Fame didn't help: Steve Reich
got 566 views, while Lucinda Williams, Buzzcocks and The Wombats each got 17.

Posts about Unstream itself (Sunday, text only, first person) got a median of **254 views**,
six times an artist post. The launch-day "Hi! I'm Brandon" thread got 930. Repeats didn't wear
out: the $0.003 post did 251 views the first time and 313 the second.

### Why prominent artists are down to one post a week

All 791 artists in that pool headline Bandcamp, so their posts were "[name] + Bandcamp + 82% +
$0.003" with only the name changing. None reposted. The pool also needed a Wikidata check that
excluded 529 of them as non-music or deceased. One post a week, framed around one album's
purchase math, keeps the useful part.

### The Threads @ that disappeared

Without a Threads link, the script used to tag an artist's Instagram handle on Threads. When
Threads finds no account by that name, it publishes the post with the @ removed. Buffer still
held `@modestmouse` while the post was scheduled. 31 posts went out reading like "ko has music
on Bandcamp" or "ianhunterdotcom has music on Bandcamp". Posts now lead with the name and only
tag a handle taken from the artist's own Threads link.

### Instagram

Median reach was 3 accounts, with 2 follows in 177 posts. The likely cause is Instagram's
30 April 2026 change, which stops recommending accounts that mostly post other people's photos.
The 81 comments looked like bots: 58 of the 66 from July to September were on posts tagged
`#newmusic #newrelease`. The script added those tags to 72 of 75 prominent posts, including dead
artists' decades-old albums. What restarting would take is in
`docs/specs/instagram-original-posts-spec.md`.

### Instagram cards: why a function, and what the renderer can't do

Built 2026-10-01 to that spec. Each indie spotlight's Instagram variant is a carousel drawn
from Unstream's data: who and where to buy, the record, the purchase math, then the photo.

**Not an edge function.** The spec suggested one. Edge functions get 50ms of CPU per request
(Netlify's documented limit, still listed after the October 2026 move to microVMs). Measured
with resvg-wasm on an M-series Mac, a text-only slide took ~25ms warm, but a slide with a
1200px photo took ~100ms to draw and ~30ms more to encode as PNG. Server CPUs are slower. A
Netlify Function has no CPU cap, and on Node it reaches `db.ts`, the SSRF allowlist and vitest.

**Bundled as CommonJS.** zip-it-and-ship-it builds this `"type": "module"` repo's functions as
CJS, where `import.meta` is an empty object. That was caught by bundling the function and
running the bundle from the unzipped folder before anything deployed. The renderer finds its
fonts with `__dirname` and its wasm with `require.resolve`; `included_files` and
`external_node_modules` in `netlify.toml` put both beside the bundle.

**What resvg can't decode.** It draws JPEG and PNG, and silently draws nothing for WebP, which is
how Mirlo serves covers and avatars. Covers have an undocumented `-x1500.jpg` twin (three of
three checked); avatars don't, so a Mirlo-only artist's photo slide is left out. A glyph none of
the loaded fonts has also draws as nothing, which is why a name outside Latin script gets no
cards rather than a blank one.

**Why the platform and release are in the URL.** Buffer fetches images when a post publishes,
up to twelve days after the Monday run wrote the caption. Recomputing the "latest release" at
render time would let the card name a newer record than the caption does.

**Why the generator fetches every card first.** Some failures only show at render time: a
stored artist photo that Bandcamp has since deleted (two of the five artists in a 2026-10-01
dry run), a host off the allowlist, a WebP. Unchecked, Buffer would find out on publish day and
fail the whole post. The check drops the card and warms the CDN for Buffer's fetch.

**Why the Instagram post isn't created inside the content item.** `createContentItem` validates
all-or-nothing, so a rejected Instagram variant would also cost that day's Threads and Bluesky
spotlights, the posts that actually get reposted. Retrying without it isn't safe either: Buffer's
schema says the same failure payload comes back when variants failed *after* the item and all
its variants were created, and nothing in it tells the two apart. So Instagram goes through
`createPost`, the path the old pipeline used for six months, and `addPostToContentItem` groups it
afterwards.

### Payouts drifted from the site's

The script kept its own payout table, and it disagreed with `api/shared/platform-registry.ts`:
Mirlo was 93% in posts against 86-90% on the site, Faircamp 100% against 90-97%. Posts now read
the registry. The purchase math uses the low end of a range, so a post never claims more for the
artist than the site does.

### Prominent artists' Bandcamp links that belong to someone else

The generated artist files (`data/artists/`) matched each prominent artist's Bandcamp page by
name. The 2026-10-01 regeneration scheduled a post saying Venom, the metal band, keeps 80-85% of
sales of "empyrean ep" from `venomnoise.bandcamp.com`, which is another act. Measured across the
791 files: 159 Bandcamp subdomains don't match the artist's name, allowing for "the", "music",
"official" and "band". Some are real ("tmbg" for They Might Be Giants), many are not
("emperordnb" for Emperor, "alanjackson1", "nemo1", "sonia666"). Emperor was featured in an
earlier week. `bandcampMatchesArtist` now keeps only the 632 that match, rejecting some real
pages to keep false claims out; the files themselves still carry the bad links.

### Artist photos that no longer exist

A 2026-10-01 dry run picked five indie artists, and two of their stored photos 404'd at every
Bandcamp size. Measured the next day, with one request per photo: 12 of the 139 verified artists
(12 of the 109 with a Bandcamp-hosted photo) had stored photos that 404 at both the stored size
and the full size the posts send. The 13 YouTube photos were all live. Threads and Bluesky posts
carried those URLs to Buffer, which fetches images on publish day and fails the post if one is
missing.

The cause is upstream. `persistSearchResults` never writes to a claimed artist's row, so a verified
artist's `image_url` stays what search found when they claimed, and when they change their Bandcamp
photo, Bandcamp deletes the old file. The artist page hides a dead photo behind a letter avatar,
but its `og:image` still points at it.

The generator now checks each picked artist's photo first (`livePhotoUrl`,
`scripts/social-post-photos.ts`). Only a 404 or 410 drops it. The four Mirlo and Backblaze avatars
returned `200 application/octet-stream` for real WebP files, so a generic content type isn't
treated as missing either. A timeout or 5xx keeps the photo, because Buffer tries it again on
publish day.

The same day, the catalogue pass took on the repair (`refreshDeadArtistPhoto`,
`api/functions/artist-photo-refresh.ts`). It already fetches the artist's Bandcamp `/music` page,
whose `og:image` is the photo search would store today, so the repair costs no Bandcamp request.
It writes to a claimed row, which enrichment otherwise never does. That was accepted because
`image_url` was never the artist's choice: what they choose is `artist_profiles.custom_image_url`,
which is shown instead wherever it's set and which the pass doesn't touch. The guards:

- **Only the host's own 404 or 410 counts**, under the same rule as the posts (`photoVerdict`,
  `api/shared/artist-photo.ts`). The stored photo is checked only when the page shows a different
  one, so the usual pass makes no extra request.
- **The page must be the artist's.** A stored Bandcamp link can be a label's page, whose photo is
  the label's, so the page's band name has to pass `namesMatch`, the check the probe applied when
  it first stored the photo.
- **Nothing is filled in.** An artist with no stored photo gets none, since adding one isn't a
  repair.
- **`updated_at` is left alone.** It means "last verified against live sources", and only the
  photo was checked.

How many of the 12 it repairs, and how soon, wasn't measured: the read-only production query was
blocked. A repair shows in the catalogue function's log as "stored photo is gone ... replaced",
and an artist is reached only on their next catalogue pass, which the cooldown keeps at least
seven days after their last one.

### Silent failures

On 2026-09-28 Buffer rejected a Bluesky post for length, and the run still reported success.
Instagram posts with no artist image were logged as drafts but actually scheduled, carrying the
generic Unstream image. The run now exits non-zero when any post isn't sent, and the workflow
still commits history after a partial failure.

## The security audit of 2026-12-03

Brandon asked for the whole codebase to be searched for vulnerabilities and for what was found to
be fixed. Six read-only reviews ran side by side (authorization, outbound fetches, output
encoding, the database, money and tokens, clients and CI), and each finding was then checked in
the code, or against production's catalog, before anything was changed. What held up: no secret in
the repository, every ownership check on a signed-in endpoint, the Stripe signature check, RLS on
every table, and no function callable by the public key. What didn't, most serious first:

- **Every per-IP rate limit could be skipped.** `getClientIp` read `cf-connecting-ip` first. That
  is Cloudflare's word only on unstream.stream; the site also answers at its netlify.app address,
  which the internal calls use precisely because it is outside Cloudflare, and there the header
  is the caller's own. A new value per request was a new bucket per request. Now believed only
  when the connecting address is in Cloudflare's published ranges (`api/lib/cloudflare-ips.ts`).
- **A claim could be verified on an artist's real site without controlling it.** The link-back
  check fell back to finding the address anywhere in the page's HTML, the claimant chose the path
  and query, and "the artist's site" meant the hostname. So `realartist.com/?s=unstream.stream/a/x`
  (a search page printing its query) verified instantly, as would a fan review on a Bandcamp
  album. On shared hosts the first path segment was the identity, which made every Google Site
  (`/view/…`) and YouTube channel (`/channel/…`) one site. The rules are in
  `api/functions/CLAUDE.md`, "Claiming an artist"; anything short of them goes to review, so no
  claimant is refused who would have been approved, only delayed.
- **A verified claim could be renamed into another artist.** Name and address were free text
  checked only against live slugs. A claimed row is shown first for an exact-name search, so the
  cheapest possible claim could become a well-known name's first result with its own payment
  links. A name another row has is now refused; any other real rename is pushed to the admin.
  What that leaves: a name Unstream has no row for yet can still be taken, and is caught by a
  person, not by code.
- **The embed filter checked text the browser reads differently.** `https://evil.example&sol;.bandcamp.com/`
  ends in `.bandcamp.com` as a string and is `evil.example/.bandcamp.com/` once HTML decodes
  `&sol;`. The pasted `allow` attribute (camera, microphone) was copied through. The sanitizer now
  writes back the parsed address, escaped, and filters `allow` to playback features.
- **The Buffer callback didn't know whose browser it was in.** It carries no sign-in, so a
  signed-in person could send their own flow's Buffer address to someone else and receive that
  person's Buffer account. `/start` now sets a cookie the callback requires.
- **Hidden releases were public through Supabase's API**, with the admin's notes on merge rules
  and on a claimant's own claim. `20261203120000_close-unused-anon-reads.sql`.
- Smaller: `curator-compose` posted to social accounts without the second sign-in step; the
  email-change request had no daily cap and the old address was never told; the app-event beacon
  stored strings of any length; a tip could name another artist's goal; scraped links were
  classified by substring (`…?x=patreon.com` was "Patreon"); two Bandcamp fetches and the social
  card image fetch skipped the resolved-address check; `safeFetch`'s timeout stopped at the
  headers; the artist-name cache purge pasted the name into a Redis pattern; v1 answers were
  CDN-cached without regard to the key they were for; the public calendar feed ignored `hidden`
  on collection items.

Decided against, with the reason, so they aren't re-proposed without a new one:

- **Narrowing `connect-src` to this Supabase project.** With `'unsafe-inline'` in `script-src` it
  stops nothing, and it would silently break sign-in the day a branch database or custom domain
  is used.
- **Checking a tip's PaymentIntent was created by our Connect application.** It could not be
  tested without a Stripe key, and a wrong guess about that field would stop every tip being
  recorded. The same day's follow-up closed the hole another way (below).
- **Confining `embed-bandcamp` to Bandcamp hosts.** Its header says why it isn't (Pro custom
  domains); it goes through `safeFetch` and the strict limit, which now can't be skipped.

Left for Brandon, because each changes what a person experiences or lives in a dashboard: moving
sign-in to the PKCE flow (a magic link opened in a different browser would stop working), whether
renames should wait for approval, the Supabase Auth settings (leaked-password protection, secure
password and email change, the redirect allowlist), and Netlify's handling of secrets for deploy
previews from forks.

### The follow-up (same day)

Brandon took the dashboard settings himself and asked for the other three:

- **Sign-in links moved to PKCE, on the website and in the extension.** Accepted cost: a link
  works only in the browser that asked for it (`apps/web/CLAUDE.md`, "Sign-in"). Building it
  turned up that the extension's email sign-in had never reached the extension: it sent its
  redirect address in the request body, which the auth server ignores, so links landed on the home
  page. It sends it in the query string now.
- **Renames wait for approval** (`api/functions/CLAUDE.md`, "Claiming an artist"). An approved
  address change now also keeps the old address working, which it didn't before.
- **Tips are recorded only for checkouts Unstream started** (`tip_checkouts`). Rather than asking
  Stripe which application created a payment, Unstream keeps its own list and takes every figure
  from it, so a session's metadata is never trusted. It is testable without Stripe, and it also
  stops an artist replaying the metadata of a real tip onto a session of their own.

