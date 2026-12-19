# scripts/ — generators, and the data they write

Read this with the root `CLAUDE.md`. These scripts run unattended, in the Netlify build and in GitHub Actions, so a silent failure here is found late.

- **`data/`** — `artist-list.json` (the Wikidata list), `artists/` (~790 pre-generated SEO JSON) + `artists-manifest.json` (feeds sitemap and social posts), `dispatch/` (archive), `social-posts/`, `shipped-features.json` (served to `/changelog`); **`scripts/`** generates all of it plus the feeds and sitemap.

## Build order

**Every generator must run before `vite build`, and that ordering is load-bearing.** `vite build` fills the published `apps/web/dist` by copying `apps/web/public/`, so anything written there afterwards is never published. Put new generators **before** `cd apps/web`, and verify against the deployed artifact — the log prints success either way. (This shipped a frozen sitemap for four weeks.)

The order `npm run build` runs things in is in the root `CLAUDE.md`, under "Commands".

## Which pushes deploy

`netlify-ignore-build.sh` cancels the production build for a push that touches only paths Netlify never publishes; the root `CLAUDE.md`, "Deployment", lists them. `netlify-ignore-preview.sh` does the same job for Deploy Previews.

**Its exit code is inverted: 0 cancels, 1 builds**, and every branch defaults to deploying, because a skipped deploy leaves production silently stale. `data/` and `scripts/` are deliberately absent, since `data/` is copied into `dist/` and `scripts/` generates the manifests, feeds and sitemap — so if you add a path whose contents reach the built site, check it isn't shadowed.

A `CLAUDE.md` counts as never published wherever it sits, except under `apps/web/public/` and `data/`, which the build copies to the live site whole. `.maki/` (the agent guardrails) is in the same category: Netlify never reads it.

## Workflows (GitHub Actions)

`ci.yml` (typecheck + both suites — the gate that used to live in the Netlify build — plus `deno check` on the edge functions as its own job) · `qa.yml` (a11y, perf and security passes on every PR; "QA passes", above) · `supabase-migrate.yml` · `schedule-social-posts.yml` (weekly, committed back) · `semantic-revert-check.yml` (runs `scripts/semantic-revert-check.py` to flag changes that quietly undo earlier fixes — take it seriously; bug loops in `docs/postmortems/UNS-100-bifurcation-retro.md`) · `upstash-keepalive.yml` · `recatalog-sweep.yml` (every 12h) · `db-backup.yml` (nightly encrypted backup to R2, see Database / migrations) · `mb-index-refresh.yml` (Wed/Sat MusicBrainz index reload; `api/functions/CLAUDE.md`) · `acidnation-index-refresh.yml` (Tuesday Acid Nation catalogue reload) · `mac-build.yml` (compiles the Apple app and runs XCTest on `apps/mac/` changes; never signs or uploads) · `analytics-recap.yml` (daily; sends the artist recap every four weeks, one bucket a week, from 2027-01-04) · `scheduled-checks.yml`, `weekly-quality.yml`, `ai-review.yml`, `dependabot-automerge.yml`, `dependency-fix.yml` (the upkeep that used to run on the Mac Studio; "Upkeep automation", below). ("Database / migrations" is in `supabase/CLAUDE.md`.)

## QA passes (`scripts/qa/`, run on every PR)

`.github/workflows/qa.yml` runs three passes on every PR, one job each, and a job fails on any finding not in `scripts/qa/baseline.txt`. They came from the weekly `unstream-qa-factory` repo, which only reported after merge. Run one locally with `npm run qa:a11y|qa:perf|qa:security`; each prints `clean` and exits 0, or prints `FINDING: … [key]` and exits 1 (2 means it couldn't run).

- **`accessibility`** — axe-core (WCAG 2.0–2.2 A+AA) over six pages of the PR's own build, desktop/light and mobile/dark. CI serves `apps/web/dist` with `vite preview` and answers the SPA's `/api` GETs from production (`QA_API_ORIGIN`), so search and artist pages render real data; every other `/api` method gets an empty 204, so a run never writes. A page that never goes quiet (search's cross-origin embed) is audited after 20s rather than failed. The build reads the public Supabase URL and publishable key from the repository variables `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`; without them `/login` renders "Auth not configured". axe and Playwright are pinned dev dependencies: bumping axe can add findings, so do it in its own PR.
- **`performance`** — `npm run build`, then gzipped budgets: 170 KB for the initial JS+CSS `index.html` loads, 140 KB for any lazy chunk. It also builds the PR's base commit and fails when the PR adds 5 KB gz or more to the initial load; to accept that, raise `GROWTH_MIN_KB` in the same PR and say why. Plus `<img>` tags without sizing (CLS).
- **`security`** — gitleaks over the PR's commits only; `npm audit` (prod deps, high/critical) only when the PR changes a `package.json` or the lockfile, and then only advisories the base commit doesn't already have; `unsafe-eval` or a missing CSP in `netlify.toml`. Advisories published against already-merged code, and lockfile age, are the weekly run's job, not a PR's: run `npm run qa:security` with no `QA_BASE_SHA` for that.

**These jobs, `verify` and `edge-typecheck` are required to merge** (ruleset "main: required checks"; Brandon can override). Renaming a job drops it from the gate silently, so update the ruleset in the same change. The ruleset's only other bypass is deploy keys, for `schedule-social-posts.yml`'s weekly push (`docs/engineering-history.md`).

**`baseline.txt` is a human decision.** A key there is printed as `KNOWN` and stops failing. An agent may propose an entry in a PR with the reason, never add one to get its own PR through, and never loosen a budget to pass. Remove the entry once the issue is fixed.

## Upkeep automation (moved from the Mac Studio, 2026-12)

These jobs ran as Hermes crons and a webhook listener on Brandon's Mac Studio until December 2026. Every model call goes to the Inference Co-op's `greenpt/glm-5.3-flash` with the repo secret `INFERENCE_COOP_KEY`: one-shot calls through `scripts/ai/coop-chat.ts`, agent runs (opencode) through `scripts/ai/run-agent.sh`. The prompts are `scripts/ai/prompts/*.md`.

- **`scheduled-checks.yml`** (daily 07:30 UTC) — `scripts/qa/site-health.ts` against production (sitemap pages: status, title, description, og:image, `<h1>` count, `<img>` alt, broken same-site links, the extension store link), and a check that the Co-op key still works.
- **`weekly-quality.yml`** (Sundays) — the four passes in standing mode against production and `main`; the model writes a plain-language report onto one open issue labeled `weekly-quality`, closed the first clean week. Fixes are not automatic.
- **`ai-review.yml`** (every PR from a branch here, by a person) — one review comment per head commit, or none when clean; when it finds something, an agent fixes it on the PR branch, `npm run verify` must pass before the push, and the loop stops after two fix commits.
- **`dependabot-automerge.yml`** — auto-merge for Dependabot patch and minor bumps once the required checks pass. **`dependency-fix.yml`** — when CI or QA fails on a Dependabot PR, an agent tries to adapt the code or bump the partner packages, and opens a replacement PR that supersedes it. Never pushes to Dependabot's branch.

Rules for all of them:

- **The model's output is never trusted as clean by default.** An empty or truncated reply is an error (`coop-chat.ts` exits 1), not "no findings". GLM-5.3-flash reasons before answering and the reasoning counts against `max_tokens`; at high effort a 20 KB diff spent the whole budget thinking, hence `COOP_REASONING_EFFORT=low`.
- **Agent pushes use `AUTOFIX_TOKEN`, not the workflow token.** A push or PR made with the workflow token starts no workflows, so CI, QA and the re-review would never run on it and the required checks would never report.
- **The runner that runs an agent never holds a token that can push.** A runner gives every step passwordless sudo, so code the agent runs (or an upgraded package's install script) could replace `git` or `gh` for any later step. The fix jobs hand a verified patch to a second job on a fresh runner, which applies it, refuses one that touches `.github/`, and pushes with `AUTOFIX_TOKEN` without running anything from the PR. In the agent job, `npm ci` runs with no secret and only the agent step gets the Co-op key.
- **Fork PRs and bot PRs are not reviewed.** The repo is public; a fork's diff is untrusted text, and `pull_request` gives forks no secrets anyway.
- **healthchecks.io** gets a ping from each scheduled job (`HEALTHCHECKS_PING_KEY`, slug-per-job, created on first ping), so a schedule GitHub drops is noticed.
- **Not here, on purpose:** the weekly Unstream digest stays on the Mac ("No weekly digest in this repo", below), and so do the Sentry recap and the jobs for Brandon's other sites.

## Social posts

`schedule-social-posts.yml` runs `scripts/generate-social-posts.ts` every Monday, scheduling the following week to Buffer. The copy lives in `scripts/social-post-templates.ts` (pure, tested in `apps/web/tests/unit/`); the generator picks artists, reads each verified artist's links and release catalogue from the public `/api/artist-page` (the Action has no Supabase secrets — verified artists and retired-slug aliases come from the public `/api/artist-directory` and its `scope=aliases`; `/api/artist-releases` is owner-only), and talks to Buffer. Each day's Threads and Bluesky posts go out as one Buffer **content item** (`createContentItem`, an early-preview API); single posts use `createPost`. On indie days the Instagram post is created on its own and then added to that item (`addPostToContentItem`): a content item is all-or-nothing, and its failure payload doesn't say whether the other variants were created, so a rejected Instagram variant inside it would cost the Threads post too and couldn't safely be retried. Every post and content item carries one `unstream: …` Buffer tag for its kind (`TAGS` in the generator, created on first use), so Buffer's analytics can compare them. The rules, measured in `docs/engineering-history.md`:

- **Spotlights are written for the artist to repost**, because reposts by indie artists are the only distribution that has worked. Prominent artists get one post a week, untagged.
- **Tag on Threads only with a handle from the artist's own Threads link.** An Instagram handle that Threads can't resolve is published with its @ stripped.
- **Payouts come from `platform-registry.ts`**, never a local table; the purchase math uses the low end of a range.
- **A prominent artist's Bandcamp link counts only if the subdomain is their name** (`bandcampMatchesArtist`). The generated artist files matched those links by name, and 159 of 791 are someone else's page ("venomnoise" for Venom).
- **Instagram gets indie spotlights only, as cards Unstream draws** — never a press photo on its own, which Instagram stopped recommending (`docs/specs/instagram-original-posts-spec.md`). The generator draws each slide when it schedules the week, from the facts the caption was written from and for claimed artists only (`scripts/social-cards.ts`), uploads it to the public R2 bucket `unstream-social-cards` under a key hashed from the PNG, and hands Buffer that URL only after fetching it back as a PNG; a card that doesn't draw, upload or answer is dropped. A scheduling run with an Instagram channel stops before generating anything if an R2 setting is missing. It fetches images only from the platforms' image CDNs (`isCardImageHost`). `npm run render:social-cards -- <slug>` draws one artist's cards into `data/social-posts/preview/` without Buffer or R2. At most three hashtags, never `#newmusic` or `#newrelease`; the artist is tagged on the first card only from their own Instagram link. Instagram posts before `INSTAGRAM_DRAFTS_BEFORE` go to Buffer as drafts. `/api/social-card` (`api/functions/social-card.ts`), which drew cards on request, stays only for posts scheduled before the switch; its header says when it goes.
- **An artist's stored photo is checked before a post carries it** (`livePhotoUrl`, `scripts/social-post-photos.ts`), because Buffer fetches it on publish day and a missing one fails the post. Only a 404 or 410 drops it. A timeout, a 5xx or a generic content type (Mirlo serves WebP as `application/octet-stream`) keeps it. 12 of 139 verified artists' photos had gone stale by October 2026. The catalogue pass now repairs those (see "Keeping catalogues fresh"), but a photo can still be deleted between passes.
- **The renderer runs in the generator, not the site** (`scripts/social-card-render.ts`, fonts and their OFL licences in `scripts/social-card-fonts/`). A photo slide takes ~130ms of CPU, past an edge function's 50ms; drawing at scheduling also freezes each card with its caption, and leaves the site no endpoint that fetches remote images. It finds its fonts through `import.meta.url`. The old endpoint is bundled as CommonJS, where `import.meta` is empty, so it hands the renderer the same files through `loadCardAssetsWith` until it's removed.
- The LinkedIn page gets two posts a week; Brandon's personal LinkedIn is never posted to.

"Keeping catalogues fresh" is in `api/functions/CLAUDE.md`.

## The PR watcher

`watch-pr.sh` polls an open PR once a minute and exits on the first human review, conversation comment, inline comment, or state change, excluding bots (netlify, github-actions). It is the script the root `CLAUDE.md`, "Branches and pull requests", makes standard after every PR: run it in the background and handle the review when its output arrives. Bots are excluded because their feedback is triaged on the spot, not later.

## The Dispatch

A weekly music-industry briefing. **The workflow changed on 2026-04-17:** it is delivered to the `#unstream-dispatch` Discord channel by a scheduled agent, and RSS publishing was retired — nothing new is written to `data/dispatch/`. What remains is the archive plus `scripts/generate-dispatch-feed.ts`, which still runs at build time so `/dispatch.xml` renders the historical feed.

The old "commit dispatch work directly to `main`" instruction is dead — do not follow it.

## No weekly digest in this repo

Brandon's weekly Unstream analysis runs on his Mac Studio (a Hermes cron) and is served from there, not from unstream.stream. Both repo-hosted versions were removed on 2026-10-25: the Ollama-compiled industry digest (`industry-digest.yml`, `scripts/industry-digest/`, `digest-feed.ts`, #672) and its short-lived replacement relay (`dispatch-feed.ts` at `/digest/dispatch.xml`, #671), along with the `industry-digest` branch they read. **Don't bring a digest back into this repo:** the repo is public, so anything on any branch is readable by anyone, and the analysis draws on Brandon's private notes. The code is in git history.

## Rules written up in other files

- `scripts/tsconfig.json` and `npm run typecheck:scripts`: `api/CLAUDE.md`, "Typecheck coverage".
- `generate-artist-data.ts` does its own search Phase 2 merge and needs the Bandcamp-account check: `api/functions/CLAUDE.md`, "Search flow".
- `ingest-releases.ts` (`npm run ingest:try`), `dedupe-releases.ts`, `catalog-artist.ts` and `merge-override.ts`: `api/functions/CLAUDE.md`, "Releases and the catalogue" and "Admin tools".
- `preview-release-page.ts` (`npm run preview:release`): `api/edge/CLAUDE.md`, "Seeing the release page locally".
- Any Supabase read that can pass 1,000 rows has to page: `api/functions/CLAUDE.md`, "Reading the database".
