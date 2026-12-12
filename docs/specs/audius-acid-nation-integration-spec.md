# Spec: Audius + Acid Nation platform integration

**Date:** 2026-12-12
**Follows:** `docs/research/2026-12-12-tsmn-bandcamp-alternatives-viability.md` (Brandon approved both platforms)
**Scope:** What it takes to add Audius (audius.co) and Acid Nation (acidnation.com) as supported platforms, based on the current codebase. No platform code has been written.

## 1. Research answers: AI policies and payouts

### Audius

**Payout: 90% on sales, verified.** "When you sell music on Audius, the network takes a 10% fee while the remaining 90% of the revenue is available to withdraw instantly" — [Costs and Fees on Audius](https://help.audius.co/product/costs-and-fees) (updated 2026-04-30). The 10% goes to the on-chain community treasury. Streaming itself is free and monetizes through AUDIO token rewards / USDC tips — variable, not a percentage, so the honest `payoutPercent` is the sales figure: **`'~90%'`**.

**AI policy: none, and a removed feature.**
- Audius's Terms of Use don't mention AI at all (audited Oct 2026 by songtested.com against Audius's own pages and code).
- The CEO's public stance (blog, 2025-08-05) is "AI is a tool; the bright line is training-data consent" — an opinion, not a policy.
- An AI-attribution feature (artist opt-in, shipped 2023) was **removed on 2025-10-27** — the "Drop ai-attribution" change deleted the attribution UI and the "Generated with AI" section; only legacy API fields (`allow_ai_attribution`) remain. AI music is allowed and unlabeled today.

**Recommendation:** omit `aiPolicy` and `aiPolicyUrl` from the registry entry. The field means "the platform has a formal policy" (Bandcamp, Mirlo, Ampwall, Subvert, Qobuz, Beatport, Bandwagon, Ko-fi all point at real policy pages); Audius doesn't, and the registry's own convention is to leave a fact absent rather than guess. Consequence to accept: on the Platforms page, Audius will be one of the few marketplaces with no AI-policy entry — visible, and honest. Flag if you'd rather not ship a marketplace with a blank AI column; that would be a reason to reconsider, not to fudge the field.

### Acid Nation

**Payout: 100% on sales, $0.01/stream, verified.** "You earn $0.01 per stream on eligible music. You also keep 100% of revenue from digital downloads, vinyl, and merchandise sales. Payouts are processed weekly" — [Terms & Conditions of Publishing Music](https://hello.acidnation.support/article/72-terms-conditions-of-publishing-music-on-acid-nation) (updated 2025-06-08). Nuance: streaming payouts require the $10/mo Premium Artist Plan (labels: $30/mo for the whole roster); the business model is subscriptions + vinyl fulfillment margins, "We do not take any percentage of your digital or physical sales" ([How does Acid Nation make money?](https://hello.acidnation.support/article/73-how-does-acid-nation-make-money)). Registry value: **`'100%'`** — it is the honest headline and matches Subvert's "0% platform fees" positioning.

**AI policy: an explicit no-training answer.** "Does Acid Nation use my music to train AI? No. Your content is never used to train AI models or shared with any third-party AI systems without your explicit permission" — same article 72. Caveat: it's a help-center FAQ answer, not a standalone published policy page like Bandcamp's or Mirlo's. **Recommendation:** `aiPolicy: 'formal'` with `aiPolicyUrl` pointing at article 72 — it is a clear, public, dated statement from the platform, which is more than several `formal` entries have. If you'd rather hold the bar at "dedicated policy page," leave the field absent; either is defensible, but decide before the Platforms page renders the column.

## 2. What every platform addition touches (both platforms)

Established by the registry docs (`api/CLAUDE.md`, "Platform registry") and pinned by `apps/web/tests/unit/platform-registry-copies.test.ts`:

1. **`api/shared/platform-registry.ts`** — the entry (see §3.1 / §4.1 for proposed values).
2. **Hand-kept copies, same change in each:**
   - `apps/web/src/services/sources.ts` — full entry: `id`, `name`, `description`, `color`, `icon`, `category`, `hasEmbed`, `searchUrlTemplate`, `homepageUrl`, `artistPayoutPercent` (must equal the registry's `payoutPercent` exactly — the test fails otherwise).
   - `apps/extension/lib/constants.js` — icon/name entry + `PAYOUT_PERCENTAGES` (icon set is emoji; Mac uses SF Symbols).
   - `apps/mac/Unstream/Models/PlatformCatalog.swift` — `PlatformConfig(...)` line **and** the `marketplacePlatformIds` set (line ~80); reaches users only with the next Mac release.
   - `api/functions/platforms-list.ts` — the v1 `/api/v1/platforms` list: curated-set entry + display-name map.
3. **`SourceId` union, twice:** `api/functions/search-utils.ts:16` and `apps/web/src/types/index.ts:16`; plus the `sourceIdFromUrl` host mapping (`search-utils.ts:~200`) — Audius needs `audius.com`/`audius.co`, Acid Nation `acidnation.com`.
4. **Platform counts ("17+" → "19+")** wherever the number is spelled out: root `CLAUDE.md`, `README.md`, `apps/web/index.html` meta, extension manifest descriptions, `data/guides/*`, `scripts/generate-social-posts.ts`. Then `grep -r "PLATFORM_INFO" api/edge/ apps/web/src/` for stale copies (registry header rule).
5. **Enrichment discovery (recommended, cheap):** `api/search/enrichment.ts:~470` pattern — an `isOnDomain(url, ['audius.com'])` / `['acidnation.com']` branch adds found-on-artist-site links as `DiscoveredPlatform` entries, so both platforms display links (with payout %) even before search integration ships. Note: **Artcore already exists in exactly this half-state** — discovered by enrichment, listed in v1 `platforms-list.ts`, but absent from the registry (it slipped past `platform-registry-copies.test.ts`, which only checks ids present in *both* the registry and `sources.ts`). Don't repeat that shape: each platform lands in the registry and all four copies in the same change.
6. **MCP:** nothing to add — `list_platforms` and the search tools serve the registry/results generically. Per "MCP first," no new endpoint is created; both platforms are new sources behind the existing search capability.

## 3. Audius — Phase 1 fetcher (the EVEN pattern)

Audius is the easier of the two: a documented, keyless, robots-sanctioned public API, verified live on 2026-12-12:

```
GET https://api.audius.co/v1/users/search?query=<name>&app_name=unstream
→ { "data": [ { "name": "...", "handle": "...", "track_count": n, "bio": "...",
    "is_deactivated": false, ... } ] }
```

(Works without `app_name`; send it anyway — it's their attribution convention. Response includes `allow_ai_attribution`, a legacy field — do not surface it.)

**Implementation, modeled on `searchEven()` (`api/functions/search-sources.ts:775`):**

1. **`searchAudius(query, prefetched)`** in `search-sources.ts`:
   - `cacheGetOrFetch` with `artistCacheKey('audius', query)`, `shouldCache = () => !fetchFailed`, `PLATFORM_CACHE_TTL` + `PLATFORM_FAILURE_CACHE_TTL` — the exact EVEN shape, whose comments exist precisely because a failure must never cache as "not on Audius."
   - Parse `data[]`, apply the strict name match EVEN uses (`normalizeForComparison`, exact / query-prefix / numeric-suffix), emit `NameOnlyEntry { url: 'https://audius.com/<handle>', displayName: name }`. Name-only first, like EVEN/Beatport/Patreon — the API also returns bio and profile photos, so a richer `PlatformResult` (like Mirlo's) is a natural follow-up, not part of this change.
2. **Wire into the fan-out** (`searchAllPlatforms`, `search-sources.ts:1420`): add to the `Promise.allSettled` list, `platformSettledResults` (so an outage lands in `failedSources` and the empty-results banner stays honest), and the name-only merge pipeline.
3. **Redis budget:** add `artistCacheKey('audius', query)` to the `cachePrefetch` MGET list (`search-sources.ts:1442`) — batched, so **zero additional Upstash commands** per search.
4. **SSRF:** add `'api.audius.co'` (and `audius.com`/`audius.co` for link verification) to `ALLOWED_OUTBOUND_HOSTNAMES` (`api/functions/middleware.ts:409`). Fixed host, so `fetchWithTimeout` directly — the EVEN precedent — no `safeFetch` needed for a hardcoded URL.
5. **Registry entry (proposed):** `category: 'marketplace'` (it's a store to fans, even though the protocol is decentralized; `decentralized` is the alternative if you want Audius grouped with Funkwhale — pick one, the artist-page section follows it), `payoutPercent: '~90%'`, `digitalOnly: true` (sells downloads/streaming access, nothing physical), `homepageUrl: 'https://audius.co'`, `searchOnly: false`, no `aiPolicy` (§1).
6. **Client:** `searchUrlTemplate: 'https://audius.co/search/{query}'` (verified live) in `sources.ts`.
7. **Tests:** parser + strict-match unit test in `api/functions/__tests__/` (follow the existing cache-behavior tests); add Audius entries to `apps/web/tests/fixtures/expected-results.json` for the live-API integration suite (separate from CI). `npm run verify` must pass; the copies test enforces all four tables.
8. **No env vars, no secrets** — the API is public. Sentry: use the existing per-platform failure capture (already generic via `platformSettledResults`), no new dedup key.

Dedup/merging needs no new work: an Audius result merges with a Bandcamp/MusicBrainz card only through the shared evidence rules (`sameArtistByEvidence`), and `sourceIdFromUrl` mapping makes `audius.com/<handle>` links comparable by host.

**Estimate:** ~a day including all copies, counts, and tests. No schema, no flags, no workflows.

## 4. Acid Nation — sitemap catalog ingestion (the `mb_artist_index` pattern)

Acid Nation has **no public search endpoint**: `/search?q=…` is a 404 and the Discover UI is a JS shell (verified 2026-12-12). What it does have, robots-permitted (`User-agent: * / Allow: /`), is a sharded sitemap: `https://acidnation.com/sitemap/artists/0…4` = **4,095 artist pages**, with artist pages server-rendered (title carries the artist name). That makes it a catalog-ingestion platform, and the codebase already has the exact shape twice:

- **`mb_artist_index`** — full-index table, flag-gated read, GitHub Actions refresh (`20261201160000_mb-artist-index.sql`, `musicbrainz-index.ts`, `mb-index-refresh.yml`, the `mbIndex` flag in `feature-flags.ts:65`).
- **`bandcamp_slug_probes`** — server-only table, RLS enabled with no policies + a comment saying that's deliberate, negative-outcome caching.

**Implementation:**

1. **Migration** `supabase/migrations/<ts>_acidnation-artists.sql`: table `acidnation_artists` — `slug` (PK), `name`, `url`, `first_seen`, `last_seen`. RLS enabled, **no policies**, with the comment explaining the service-role-only design. Ship from `main` only — remember the poisoned-migration incident; if built on a branch, merge promptly and confirm the workflow goes green.
2. **Ingestion script** `scripts/acidnation-index-refresh.ts`, modeled on `scripts/mb-index-*.ts`: fetch the sitemap index → artist shards → each artist page for its name (title is SSR'd), throttled politely (~4.1k pages; a few hundred ms apart keeps the run under ~20 minutes). Write with `upsert`, `last_seen` on every pass. Weekly `GitHub Actions` workflow alongside the existing `schedule-*` set; pushes to `main` deploy but this touches only `scripts/` + `.github/`, so the build itself is the ordinary path.
3. **Phase 1 read:** `searchAcidNation(query)` behind a new `acidnationIndex` flag (`feature-flags.ts`, following `mbIndex`: no admin exception — search is anonymous, on means on; turn it on only once the first refresh has loaded the table, which the flag's comment should say). It reads the table (paging rules apply if it ever exceeds 1,000 rows — it will not at 4.1k), applies the same strict name match as EVEN, and emits `NameOnlyEntry { url: 'https://acidnation.com/artist/<slug>', displayName: name }` into the same name-only pipeline. It costs **no Redis commands** (like `search-stored`, it's a database read, not a cached fetch).
4. **SSRF:** add `'acidnation.com'` to `ALLOWED_OUTBOUND_HOSTNAMES` (the script and any later live-verification fetch).
5. **Registry entry (proposed):** `category: 'marketplace'`, `payoutPercent: '100%'`, `aiPolicy: 'formal'` + `aiPolicyUrl` → article 72 (§1, pending your call), `homepageUrl: 'https://acidnation.com'`, `searchOnly: false`, and **no `digitalOnly`** — Acid Nation genuinely presses and ships vinyl, so it stays unflagged like Bandcamp and Discogs (the field's comment: "not established" ≠ "sells physical").
6. **Client:** `searchUrlTemplate: 'https://duckduckgo.com/?q=site:acidnation.com+{query}'` (they have no on-site search URL to template — the Ko-fi fallback pattern).
7. **Staleness (deliberately deferred):** the index can trail reality by up to a week; the Bandcamp-probe precedent (verify the page live before trusting it) is worth adding later for claimed/verified cards, not in the first pass. "Never cache uncertainty" applies to the *ingest* too: a shard fetch that fails must abort the run loudly (Sentry + a failed workflow run), not write a partial catalog with a fresh `last_seen`.

**Estimate:** ~2–3 days — migration + script + workflow + flag + fetcher + copies. The ingestion plumbing is the real cost; the search read itself is small.

## 5. Suggested order

1. **Phase 0 (both, ~half a day):** registry entries + all four hand-kept copies + `SourceId` + `sourceIdFromUrl` + enrichment-discovery branches + count bumps. After this, an artist who links their Audius or Acid Nation page anywhere we enrich already gets the chip, payout %, and AI-policy display. Everything is covered by `platform-registry-copies.test.ts`.
2. **Audius fetcher (~1 day):** the EVEN clone, no infra.
3. **Acid Nation ingestion (~2–3 days):** migration, script, workflow, flag.

Phase 0 alone is shippable, reversible, and gives fans something to see while the search integrations land.

## 6. Open decisions (Brandon)

1. **Audius with no `aiPolicy` entry** — accept the blank AI column on the Platforms page, or reconsider? (Recommended: accept; it's true.)
2. **Acid Nation `aiPolicy: 'formal'` pointing at a help-center FAQ** rather than a dedicated policy page — accept, or leave absent? (Recommended: accept; the statement is explicit, public, and dated.)
3. **Audius registry category:** `marketplace` (grouped with Bandcamp/Mirlo on the artist page's marketplaces section — recommended) vs `decentralized` (grouped with Funkwhale).
4. **Audius `payoutPercent: '~90%'** — sales figure only; streaming pays in tokens and has no percentage. Display nuance, if any, is a Platforms-page copy question, not a registry one.
5. Acid Nation's **$0.01/stream-gated-by-$10/mo nuance**: `payoutPercent: '100%'` headlines sales only. If you want the stream rate visible somewhere, that's a description string in `sources.ts`, not `payoutPercent`.

*Point-in-time: API verified live and policies cited 2026-12-12. Acid Nation's catalog (~4.1k artists) and Audius's API shape were both re-checked the same day.*

## 7. Decisions and what shipped (2026-12-12)

Brandon took the recommendation on every open question: Audius has no `aiPolicy`; Acid Nation's FAQ answer counts as `formal`; Audius is a `marketplace`; payout figures are sales only, with Acid Nation's stream rate in its `sources.ts` description.

Where the build departed from this spec, and why:

- **No `acidnationIndex` flag.** Search already reads the flag store once per request, and a second flag would cost every search another Upstash command. Before the first refresh the table is empty, so search simply finds nobody on Acid Nation, and nothing is cached in the meantime.
- **Acid Nation can create a card; Audius can't.** Name-only hits only join existing cards unless the platform is in `CURATED_PLATFORMS`. Acid Nation is (every row is an artist page on a music store, often an artist found nowhere else), so its match is stricter: the exact name or the name plus digits, never a shorter name the query starts with. Audius stays like EVEN.
- **Audius substance check.** Accounts with no tracks or albums, deactivated or unavailable accounts are dropped; among same-name accounts the verified one wins, then the most-followed.
- **The refresh reads pages only for new or changed artists** (the sitemap's `<lastmod>`), so after the first run (~45 minutes) a weekly run reads a handful. It deletes artists who left the sitemap, aborts on a failed shard or a sitemap under half the table, and fails the run (opening an issue) if any page couldn't be read.
- **Not done:** the "19+" count bump (the "17+" copy is deliberately conservative and still true, see `PressPage.tsx`), Acid Nation's logo (it publishes no brand kit or usage policy, so ask them first, as with Subvert's; it keeps its 🧪 emoji until then; Audius's glyph is in, from its open-source code under its brand guidelines), `IDENTITY_PLATFORMS` (would need the trigram index's predicate widened in a migration), and the dev-only `apps/web/server` shim.
