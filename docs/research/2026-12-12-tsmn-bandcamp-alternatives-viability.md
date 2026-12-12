# Viability analysis: TSMN's "Big Ol List of Bandcamp Alternatives & Lookalikes"

**Date:** 2026-12-12
**Source list:** [Big Ol List of Bandcamp Alternatives & Lookalikes](https://the.socialmusic.network/t/big-ol-list-of-bandcamp-alternatives-lookalikes/851) — a community-maintained wiki on The Social Music Network (TSMN), captured December 2026. Unstream is itself a TSMN member, as are several of the platforms on the list.
**Purpose:** Assess every platform on the list that Unstream does not already support, as a candidate for the platform registry, across four dimensions: ease of integration, size of artist pool, overlap vs net-new artists, and prominence. This is analysis only — no platform code was written.

## Method

- The list names 27 platforms. Seven are already in `api/shared/platform-registry.ts`: **Ampwall, Bandwagon, EVEN (even.biz), Faircamp, Jam.coop, Mirlo, Subvert**. (Bandcamp itself isn't on the list — it's the reference point.) One more, **Audius**, already exists in the codebase as a playback-detection target in the extension manifests, but not as a supported platform.
- That left **20 platforms**, all researched below. Every robots.txt, sitemap, homepage and catalog-page claim marked "verified" was fetched directly on 2026-12-12; press and traffic figures come from web search and are cited.
- Integration difficulty is rated in Unstream's terms, where a platform can enter at one of three levels:
  1. **Active search** — a Phase 1 fetcher in `search-sources.ts` querying a live search endpoint or API (today: Bandcamp, Mirlo, Bandwagon, Ampwall, Subvert, Jam.coop, Faircamp, Beatport, EVEN, Qobuz, Discogs, Patreon, Ko-fi).
  2. **Catalog ingestion** — a full index built from a robots-permitted sitemap, searched locally. Precedent: `mb_artist_index` is exactly this shape (~3M artists from MusicBrainz's dump, two SQL functions, flag-gated).
  3. **Link display only** — registry entry plus a `searchUrlTemplate`, presence found through MusicBrainz/enrichment rather than our own search.
- Unstream's standing rules apply to any future work: honor robots.txt, prefer documented APIs, SSRF protection via `safeFetch`, and no caching of uncertain lookups. A platform whose pages are only reachable by violating robots.txt or by headless-browser scraping was rated accordingly.

## Summary

| Platform | Integration | Artist pool | Overlap vs net-new | Prominence | Verdict |
|---|---|---|---|---|---|
| Audius | **Good** (documented public API) | Large (~250k artists, 1M+ tracks) | Net-new (electronic/hip-hop, crypto scene) | High (7.5M MAU claimed, declining web traffic) | **Build now** — pending a values call on crypto |
| Acid Nation | **Good** (sitemap catalog; live search unverified) | Medium (~4.1k artists, growing) | Mostly net-new (underground techno/acid) | Moderate (AC55ID rebrand, DJ Mag) | **Shortlist** |
| Insound | **Good** (clean robots, sitemap, /explore, /search) | Tiny (4 live artists) | High (UK Bandcamp-exodus crowd) | Minimal (solo founder, honest journal) | **Watch** — revisit in 6–12 months |
| Ratio | Fair (robots-permitted sitemap crawl; /api/ disallowed) | Medium on paper (9.3k+ pages), tiny in practice (70–103 artists paid monthly) | Mixed (Midwest indie, geographically net-new) | Minimal (single founder, Mar 2026 beta) | **Watch** |
| Lume | Fair (sitemap of ~150 release URLs; no API/search) | Small (~150 curated releases) | Net-new (established NZ/AU acts) | Moderate for its size (RNZ, Music Ally, The Spinoff) | **Watch** |
| Fairground | Fair (SSR app pages crawlable, no sitemap) | Tiny (dozens of artists) | High (UK DIY), but net-new venue/scene layer | Early but credible (Music Ally, Hypebot, £175k) | **Watch** |
| Tone (tone.audio) | **None** (invite-only alpha, no public site) | Unknown | High (indie co-op community) | Minimal | **Watch** — revisit at public launch |
| Sonica | Poor (SPA; sitemap lists homepage only) | Unknown | Likely high (artist-kept 100%) | Low (Hypebot Dec 2025, single Detroit dev) | **Watch** — needs crawlable pages |
| Distrosub | Fair on paper (robots allows /artists/, /search; sitemap ~140k artists) but the site hard-blocks server-side fetches | Uncertain (140k pages unverified — possibly pre-seeded claimable profiles) | Unknown | Low (local AU press, Nov 2025) | **Watch** — verify via TSMN outreach |
| Patrontape | Fair (robots open, no sitemap; uploads visible) | Tiny | High (UK grassroots) | Minimal (non-profit, active mailer Dec 2026) | **Watch** |
| Artcore | Good mechanically (sitemap: 5.9k sellers, 27k tracks) | Medium catalog, but much looks seeded/empty | Mixed (electronic/DJ) | Minimal (no press found) | **Skip** — due-diligence concern |
| Bandzoogle | **None** (website builder; custom domains only, no directory/API) | Large (70k+ musicians) | High (career DIY musicians) | Moderate (20+ years, DistroKid-owned) | **Skip** as searchable platform |
| ReverbNation | Poor (no directory, no API, JS-only) | Large on paper (~4M, mostly stale) | Net-new but abandoned profiles | Declining (762k visits/mo, −13% MoM; 1.7–2.1★) | **Skip** — values conflict |
| Sleeve.FM | **None** (website builder; sitemap is 87 marketing pages) | Unknown | High | Minimal–low (Danish press) | **Skip** as searchable platform |
| Musicly.space | Poor (sitemap has zero artist pages; no discovery at all) | Effectively zero | N/A | Minimal (solo founder, beta) | **Skip** |
| Share Stream | Poor (sitemap = 5 URLs pointing at share.formless.xyz; profiles under /@*) | Unknown | Unknown (web3-adjacent) | Minimal | **Skip** |
| Serenada | Poor (no sitemap/robots; site shows placeholder demo artists) | Unknown, likely tiny | Likely high | Minimal (iOS app exists) | **Skip** for now |
| Djpool | Poor (JS-only pages, no robots.txt; © 2024) | Tiny | Mixed (Montreal local/hip-hop) | Minimal | **Skip** |
| Vyb | Poor (client-side rendered artist lists; no API/sitemap) | Tiny (low hundreds) | Mixed (hip-hop/producer acts) | Minimal | **Skip** |
| Lyda | Poor (SPA, nothing server-rendered, no API docs found) | Unknown | Unknown | Minimal (fediverse-active) | **Skip** for now |

---

## Build now

### Audius — audius.co

**What it is.** Crypto-token (AUDIO) streaming platform on the "Open Audio Protocol," founded 2018. Free streaming; artists monetize via USDC payments, AUDIO tips and premium tiers. The TSMN list itself flags it "crypto."

**Integration: the best on the list.** A fully documented public REST API (`https://api.audius.co/v1`, docs at docs.audius.org — verified live) with `/users/search`, `/tracks/search`, trending and resolve-by-URL endpoints, usable read-only without credentials. That puts it in the same class as our existing Qobuz/Beatport/Discogs API integrations: a Phase 1 fetcher, no scraping. robots.txt (verified): `User-agent: * / Allow: /` plus four sitemaps, including a user index — so a catalog-ingestion fallback also exists.

**Artist pool.** Self-reported 250,000+ artists, 1M+ tracks, ~7.5M monthly users. Even discounted, this is by far the largest pool on the list.

**Overlap vs net-new.** Mostly **net-new**. Verified trending charts are techno/electronic/hip-hop grassroots — a SoundCloud-adjacent web3 community, largely distinct from the Bandcamp/Mirlo indie-rock/folk base. Some unsigned electronic artists dual-post, but the center of gravity is elsewhere.

**Prominence.** The clearest survivor of web3 music: ~195K–320K monthly web visits (Similarweb Oct 2026: 194.6K, declining ~21%), AUDIO token ~95% off its 2021 peak. Real users, real artists, uncertain long-term economics.

**Verdict: build now — with a product decision attached.** Technically it is the only platform here with a first-party, robots-sanctioned search API, and it would add a genuinely distinct artist pool. The open question is values positioning, not engineering: Unstream's "artists first" framing has so far stayed away from crypto platforms, and the TSMN community itself tags Audius with caution. That call is Brandon's; if the answer is yes, integration cost is low and the pattern (API fetcher + registry entry + the hand-kept copies) is already established.

## Shortlist — good fits, not yet big enough or blocked on one thing

### Acid Nation — acidnation.com

**What it is.** Electronic-music marketplace and streaming platform — the September 2025 rebrand of AC55ID (DJ Mag, 2025-09-16). Pays a fixed $0.01 per stream; 0% commission on digital and physical sales; sells and fulfills vinyl and merch (verified on their about page).

**Integration.** robots.txt allows all general crawlers and blocks only AI-training bots (verified). Sitemap index exposes sharded, robots-permitted catalogs (verified): **4,095 artist pages**, plus shards for releases, creators, labels, mixes and podcasts. No documented API; a live search endpoint probably exists behind the "Discover/Explore" UI but is unverified. Natural route: catalog ingestion (build an index from the artist sitemap, same shape as `mb_artist_index`), falling back to a Phase 1 fetcher if a search endpoint pans out.

**Artist pool.** ~4.1k artists, actively growing — sample slugs are real underground-scene names (Sunil Sharpe, Mahony). Live-stream events running as of December 2026 (verified on the homepage).

**Overlap vs net-new.** Mostly **net-new**: underground techno/house/acid — a SoundCloud/Beatport-adjacent pool. Partial overlap with the electronic artists we already reach through Beatport, but a different (and more artist-direct) proposition.

**Prominence.** Moderate for its size: DJ Mag coverage of the rebrand, a known name in the acid/techno scene, LinkedIn presence. Vinyl pressing and physical retail give it a real business.

**Verdict: shortlist.** Genuinely artist-supportive economics (0% commission, per-stream payments), a robots-friendly catalog, and a distinct scene. Worth confirming whether a public search endpoint exists; if not, the sitemap supports an index build.

### Insound — getinsound.com

UK direct-to-fan marketplace, launched May 2026 by a solo founder (Daniel Wilson). 10% + card fees, daily payouts via Stripe Connect, human-made music only. Technically one of the easiest possible integrations: robots.txt is clean (verified), public sitemap, `/explore`, `/search`, genre and artist pages, transparent changelog. The problem is size: the founder's own November 2026 update — "12 artists and labels have signed up, 4 have put music up, 3 sales so far." High overlap (UK Bandcamp-exodus artists), values alignment near-perfect. **Revisit in ~6–12 months**; a platform slot before there are ~50 live artists would return empty results for almost every search.

### Ratio — ratio.fm

Cincinnati-born (Radio Artifact), beta March 2026: fans subscribe (~$10/mo self-set) and the pot splits among artists **by exact minutes listened**; Ratio takes nothing from subscriptions, 4% + $0.50/ticket on shows. robots.txt allows everything except `/api/` and dashboard routes; the sitemap lists **9,281+ artist pages** (verified) plus albums and venues. But the transparency page shows the reality: 70–103 artists paid monthly, $24–$88 in total monthly payouts, ~$150–190/mo in subscriptions. Overlap is high in type (Midwest indie, many also on Bandcamp) though geographically net-new. A robots-compliant sitemap crawl is straightforward; the question is whether ~9k mostly-dormant pages are worth indexing. **Watch** — the model is interesting and the crawl is cheap; worth a slot when its payouts grow.

### Lume — lumemusic.com

NZ "buy-to-own" album marketplace (an album plus artist-chosen extras, ~NZ$24.99, own forever; artists keep 80% of net), worldwide launch 2026-07-17 with real press (RNZ, Music Ally, The Spinoff). robots.txt allows search crawlers, disallows `/api/` and blocks AI bots; sitemap (verified, daily-updated) lists ~150 clean `/lume/<slug>` release URLs. Curated NZ/AU-heavy roster — Bic Runga, Fat Freddy's Drop, Tiki Taane, The Bats — which is actually **net-new** territory for us: established Australasian artists who aren't part of the Bandcamp-indie circuit we already reach. No API or search endpoint; a release→artist mapping from the sitemap is trivial. Small but real. **Watch** — a good candidate for the next wave.

### Fairground — fairground.music

UK scene-based marketplace (artists, labels, venues, promoters) launched August 2026 by Lloyd Young (Permanent Creeps). The marketing site is thin, but `app.fairground.music` serves SSR, public, crawlable pages (verified): `/artists/<slug>`, `/music/track/<uuid>`, `/search`, `/venues/<slug>`, `/scenes/<slug>`. No sitemap — discovery would mean crawling `/search` or scene pages. Pool is dozens of artists (flagship scene: 636 members), high overlap with the UK DIY/Bandcamp circuit — but the **venue/promoter/scene layer is genuinely net-new data** Unstream doesn't currently surface. Credible for its age: Music Ally and Hypebot coverage, £175k raised. (The list's "they sell your data" claim could not be verified either way.) **Watch.**

### Tone — tone.audio

Cooperative, artist- and listener-owned streaming service from Sone (Portland 501(c)(3), Kevin Duquette of Topshelf Records), pay-what-you-can, open source at launch. Still **invite-only alpha**: the live site is a prelaunch page with a signup form; no artist pages, no API, nothing to integrate. On ethos it's exactly our community (high overlap with Bandcamp/Mirlo artists), and co-ops usually mean open discovery later. **Revisit at public launch** — likely an easy integration then.

### Sonica — sonica.music

Solo-developer platform from Detroit, launched Nov/Dec 2025 (Hypebot, 2025-12-02): artists keep 100%, selling is free, fans pay extra only if they choose. robots.txt allows everything and declares a sitemap — but the sitemap contains **only the homepage** (verified), and the site is a JS-rendered SPA with nothing server-rendered to fetch. There is currently no way to discover or verify an artist presence from a server. **Watch** — if they ship SSR artist pages or a directory, integration becomes trivial and the values fit is perfect.

### Distrosub — distrosub.com

Brisbane subscription platform from a venue/festival family ("direct-to-artist streaming"), local press Nov 2025. The most contradictory profile on the list:

- **robots.txt is generous** (verified): explicitly allows `/artists/`, `/label/`, `/mixtapes/`, `/search`, `/events/` — they *want* to be crawled.
- **Sitemap shards list ~140,000 artist pages** (verified count across 9 shards) plus albums, mixtapes, labels, venues, events and a forum — far more than a startup's organic signups. Sample slugs are real-sounding names (some verifiably real artists), and robots disallows a `/claim/` route, which suggests **pre-seeded profiles awaiting artist claims**. Unverified: every attempt to fetch an actual artist page or search returned HTTP 429, even 25 seconds apart, while sitemaps (static/cached) served fine.
- **That rate limiting is the integration blocker**: Unstream's functions fetch from Netlify datacenter IPs, so a Phase 1 live-search fetcher would likely be 429'd the same way my fetches were. Catalog ingestion from the sitemap would work, but with ~140k unverified pages we'd be indexing uncertainty.

Distrosub is a TSMN member project, so this is answerable with one conversation: what the 140k pages are, and whether they'd allowlist our fetcher or expose an API. **Watch — verify before building anything.**

### Patrontape — patrontape.com / patrontape.co.uk

A non-profit (company limited by guarantee, no. 17131346) grassroots UK platform — the list's "Is this still active?" is answered: **yes**, with a mailer cadence of Aug, Sep and Dec 2026 and a whitepaper. robots.txt allows general crawlers. The pool is grassroots-small; no sitemap (404), uploads visible on the homepage. Values-aligned to a degree almost nothing else on the list matches, but there isn't enough artist presence to return useful results yet. **Watch.**

---

## Skip — not viable for Unstream now

### Artcore — artcore.com

Mechanically well-built: sitemap shards expose 5,938 sellers, 7,918 releases and 27,048 tracks (verified counts), robots allows crawlers, and at least some release content is real — I verified a genuine Keep On Techno X label release with full metadata and label description. But the seller directory is full of empty "Coming soon" profiles, the homepage features placeholder-looking content ("random 2 r4nd0m1z4," "Tanja and the Teardrops"), and there is no press coverage anywhere of "Artcore Interactive Ltd" (© 2023). The catalog looks substantially seeded or bulk-generated. Beyond the due-diligence concern, the community fit is DJ/electronic-generic. **Skip** unless a closer look shows the active-selling core is real and sizable. (Correction, 2026-12-12: Artcore is not entirely absent from Unstream today — `api/search/enrichment.ts` already discovers `artcore.com` links on artists' own sites and displays them, and it sits in the v1 platforms list, though it has no registry entry. The "skip" verdict applies to *search* integration; the existing link-display half-state is a separate wart — see the warning in `docs/specs/audius-acid-nation-integration-spec.md` §2.5.)

### Bandzoogle — bandzoogle.com

The oldest name on the list (2003) and a large one — "over 70,000 musicians" on the homepage, ~$16.4M commission-free sales in 2023, acquired by DistroKid in 2023. But it's a **website builder**: artists get custom domains, not bandzoogle.com pages. No API, no artist directory, no badge — I verified Jon Gomm's Bandzoogle-built site and found no "Powered by Bandzoogle" marker; the only fingerprint is CDN-level (assets on `zoogletools.com`/`bndzgl.com`), which would mean cross-domain probing of arbitrary artist sites — fragile, low-recall, and not something a fan-facing search can rely on. **Skip as a searchable platform.** If it ever matters, the honest route is link-inference: artists' "official site" links that happen to be Bandzoogle-built, which our enrichment layer can already hold without a registry entry. DistroKid ownership also softens the "artists first" fit.

### ReverbNation — reverbnation.com

Founded 2006, claimed ~4M users, acquired by BandLab (Aug 2023). Today it's the clearest **values conflict** on the list: pay-to-play "Opportunities" and subscription upsells, Trustpilot ~1.7–2.1★ dominated by shake-down complaints, traffic down from 3.3–3.8M/mo to ~762K (Nov 2026, −13% MoM). Technically it's also a dead end: robots.txt is empty (no rules, no sitemap), the old discovery paths 404, charts are JS-only, and the only public surface is catch-all `reverbnation.com/<slug>` profiles with no directory to search. Its stale 2010s local-band pool is nominally net-new, but it's abandoned profiles, not active sellers. **Skip.**

### Sleeve.FM — sleeve.fm

Danish artist-website builder (founder Anna Lidell, Danish Musiker Forbund coverage, co-founders joined 2025) with EPK/press-kit focus — positioned directly against Bandzoogle/Linktree (their own comparison pages). The sitemap is 87 marketing pages (verified); artist sites live on artists' own domains, so there is no searchable index on sleeve.fm. Same verdict and same reasoning as Bandzoogle: **skip as a searchable platform.** (Its robots.txt notably welcomes AI crawlers, but that doesn't help discovery.)

### Musicly.space — musicly.space

Italian solo-founder direct-to-fan store (QR-at-gigs angle), public beta. robots.txt is clean and a sitemap is declared — but the sitemap contains **zero artist pages** (verified): homepage, pricing, signup, blog only. Their own comparison post says "Discovery/marketplace: No." The demo store on the homepage is fictional. Nothing to integrate against. **Skip** until it ships an artist directory.

### Share Stream — share.stream

"SHARE" by Formless (formless.xyz), which markets "decentralized music distribution" — web3-adjacent. Profiles appear to live under `/@*`, but the sitemap is 5 URLs, all of them pointing at `share.formless.xyz` (verified) — no artist index exists. The 2-tracks/month upload cap caps the pool too. **Skip.**

### Serenada — serenada.music

Independent streaming platform with an iOS app, "you keep 100% ownership," social features. No robots.txt, no sitemap, no directory — `/artists` is artist-facing marketing, and the site's showcased artists ("Dame") read as placeholder demo content. Too early to integrate or to judge the pool. **Skip** for now; check back if they publish a real directory.

### Djpool — djpool.club

Montreal platform by HITstory (Youri Dominique, built with a nine-DJ collective), C$5/track, local-music focus. JS-only pages, no robots.txt, © 2024, no visible catalog in any fetched page. **Skip.**

### Vyb — vyb.co

Direct-to-fan platform (Salt Lake City, 2024, ex-Sorenson CTO; 80% of tips/tickets, 90% of merch to artists). Values are fine, but `/artists` is client-side rendered (fetch returns a shell), no API or sitemap, and the featured pool is low hundreds, hip-hop-leaning. **Skip** until it ships server-rendered pages or an API.

### Lyda — lyda.app

A streaming app ("Stream the music you love") with an active fediverse/Bluesky presence. The site is a pure SPA — no server-rendered pages, no API docs found, unknown pool. **Skip** for now; its robots.txt blocks AI crawlers but permits search indexing, so revisit if it grows public pages.

---

## Recommendations

1. **Audius is the only "build now" candidate** — a documented public API, the largest and most distinct artist pool, and a robots posture that invites it. The decision is product/values (crypto), not engineering.
2. **Acid Nation is the strongest non-crypto candidate**: robots-permitted sitemap catalog, ~4.1k real underground artists, artist-friendly economics, DJ Mag-visible. First step if pursued: confirm whether a public search endpoint exists; otherwise ingest the artist sitemap into an index.
3. **The "watch" tier (Insound, Ratio, Lume, Fairground, Tone, Sonica, Distrosub, Patrontape) is a calendar, not a backlog** — each is blocked on one specific thing (pool size, a public site, crawlable pages, or an answered question), and each is cheap to re-check quarterly.
4. **TSMN outreach is the cheapest accelerant available.** Distrosub, Fairground (via Permanent Creeps' TSMN presence), Tone, Patrontape, Insound and Acid Nation are all one or two degrees from the community Unstream already belongs to. For Distrosub specifically, the 140k-page question and the rate-limit question are both one forum post away from an answer — likely also true of an API or allowlist for several others.
5. **Beyond this table:** the wiki's comments have since added **Ritmo** (ritmo-app.com — social/streaming, solo dev, TSMN member) as an entry. It was not in the analyzed list; worth folding into the next pass.

*Everything above is point-in-time (2026-12-12); several of these platforms change monthly. No platform code, registry entries or migrations were written as part of this analysis.*
