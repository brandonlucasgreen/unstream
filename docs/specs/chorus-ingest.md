# Reading Chorus feeds: release ingest and artist-published links

**Date:** 2026-12-13
**Status:** Parked. Nothing publishes Chorus yet. Revisit when a platform Unstream already
catalogues, or a meaningful number of artists' own sites, ships a Chorus feed (see "When to pick
this up").

## Decision

Unstream **reads** Chorus and does not publish it (Brandon, 2026-12-13). Unstream is an
aggregator and a service provider for musicians, not a publisher of music, so no artist page,
artist plan feature or API endpoint should emit a Chorus document. Two uses are in scope:

1. **Release ingest from a Chorus feed**, in place of scraping where a feed exists.
2. **Artist-published links**: the feed's `support` and `purchase` links, shown as coming from
   the artist.

## What Chorus is

An open, draft format for publishing a music catalogue as one static JSON document, so that
streaming apps, radio and aggregators can read it without a platform in the middle. It comes from
the MecaGorp group, which includes Fun Music Place (the makers of Mirlo), FairPlayer, and fluffy
(Sockpuppet).

- Overview: https://mecagorp.com/chorus/ · FAQ: https://mecagorp.com/chorus/faq
- Spec read for this note: v0.3.2, posted 2026-08-15, https://mecagorp.com/chorus/0.3.2
- Repo: https://github.com/PlaidWeb/Chorus

What matters for us, from v0.3.2:

- **Discovery.** A page carries `<link rel="alternate" type="application/Chorus+json" href="…">`
  in its `<head>`, or the same link in an HTTP `Link:` header.
- **No API, no auth, no identity.** The whole collection is one JSON file at a URL.
- **Entities.** `collection` (root) → `label`, `artist`, `release`, `track`, linked by nesting in
  `$items` or by `$ref` to an `$id` elsewhere in the same document. Every entity except the
  collection has a stable `$id` that "must not change when attributes change" (UUID-4
  recommended).
- **Deletions.** `$deleted` lists `$id`s that were published before and are now withdrawn.
- **Releases** carry `releaseDate` (partial precision allowed: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`,
  or a full time; no timezone means UTC), `label`, `artist`, `genre`, `license`. **Tracks** carry
  `duration` (seconds), `discNum`, `trackNum` and `media` (`contentType`, `src`, `size`).
- **Images**: `thumb`, `main`, `poster`, each a list of `{ src, alt, width, height, contentType }`.
- **Links** have a `rel`: `this`, `alternate`, `support` (where a listener can pay the artist),
  `purchase` (where to buy a copy), `video`.
- **Updates.** A collection may name a WebSub hub (`rel: "websub"`) that pushes changes.
- **Descriptions** are sanitized HTML from an allowlist; lyrics are plain text or limited
  Markdown. URLs may be relative to the document.
- Unknown attributes must be ignored, and `$version` says which spec a document follows.

**Known rough edges in v0.3.2.** The spec's examples use `disc`, `track` and `timestamp` where its
field definitions say `discNum`, `trackNum` and `startTime`. No license and no JSON Schema URL are
stated on the site. Read the latest spec before building; don't build from this summary.

## 1. Release ingest

### Why it would help

Today's sources each cost something (`api/functions/release-ingest.ts`):

- **Faircamp** has no API and no reliable date or price, so ingest guesses release links from the
  homepage and produces only identity and artwork. A Chorus feed from a Faircamp site would give
  real dates, stable IDs and deletions.
- **Bandcamp** needs a grid page plus a page per release for dates and prices, behind Fastly's bot
  challenge.
- **Mirlo** already has a REST API Unstream has permission to poll (2026-08-05), with prices. A
  Mirlo Chorus feed would mostly add stable `$id`s and `$deleted`. It would **not** replace the
  Mirlo API as long as that API carries prices, since Chorus has no price field.

A Chorus feed is also what "Respect other people's servers" asks for: one file the artist
published for exactly this purpose, instead of a crawl.

### Shape

Follow the existing split: the mapping is pure and tested, the fetching and writing live
elsewhere.

- **`ingestChorusDocument(json, documentUrl, now)`** in `release-ingest.ts` (or its own
  `chorus-ingest.ts` if it grows), returning the same outcome shape as the other sources: releases
  to persist, or a named failure. It resolves `$ref`s, walks `$items`, resolves relative URLs
  against `documentUrl`, and maps each `release` to a row.
- **Identity.** Use the `$id` as the source's external ID, so `findReleaseBySource` recognises the
  release on every later pass whatever its title becomes. That is the main dedup gain: the phantom
  rows from retitled listings (#554) can't happen for a Chorus source.
- **Dates.** Map `releaseDate` precision onto `date_precision` (`year`, `month`, `day`). A missing
  date stays unknown; don't guess.
- **Deletions.** An `$id` in `$deleted` that matches a stored source removes **that source**, not
  the release: the same record may still be on Bandcamp. A release left with no source follows
  the same rule as today.
- **Release type.** Chorus has none. Infer it as today (track count, title suffixes), and remember
  release type is not release identity (`api/functions/CLAUDE.md`).
- **Ignore the audio.** `media` is for players. Unstream doesn't stream, so track `src` URLs are
  never fetched or stored.

### Where the feed comes from

1. **Discovery on pages we already fetch.** Faircamp homepages, Mirlo artist pages and artists'
   official sites are already fetched or stored. Look for the `<link rel="alternate"
   type="application/Chorus+json">` tag and record the feed URL on the artist. No new crawling.
2. **An artist adds it.** A claimed artist pastes their feed URL in their settings. Their claim
   is what makes it trusted (see section 2).

Don't guess well-known paths like `/chorus.json` across hosts: that is a speculative crawl.

### Rules that apply

- **Never cache uncertainty.** A timeout, a 5xx, a challenge page, invalid JSON, or a valid
  document with no `release` entities where there were some last time is a **failure**, recorded in
  `release_catalog_state` and reported to Sentry. It is never "this artist has no releases". An
  explicitly empty collection with a `$deleted` list is the one real "nothing here".
- **SSRF.** The feed URL comes from scraped markup or an artist's input, so every fetch goes
  through `safeFetch`. Artists' own domains can't be on `ALLOWED_OUTBOUND_HOSTNAMES` one by one;
  decide at build time whether Chorus fetches get the same treatment as Faircamp's arbitrary hosts,
  and write down why.
- **Size and shape.** Cap the response size and the entity count before parsing (Faircamp's
  `FAIRCAMP_MAX_CANDIDATES` is the precedent). Check `$version`'s major number and skip documents
  from a major version we don't understand, with a Sentry note rather than a silent skip.
- **Demand gating is unchanged.** Add `chorus` to `CATALOGUEABLE_PLATFORMS` (and the placeholder
  rule's SQL twin in `stale_catalog_candidates`, if it applies) so the sweep treats it like any other
  source. A feed is never a reason to catalogue an artist nobody follows.
- **robots.txt.** Check the host's robots.txt before fetching, as for any source.
- **WebSub is a later phase.** Subscribing means a public callback endpoint, a verification
  handshake and lease renewals. Start with the sweep's normal polling; add WebSub only if feeds turn
  out to change often enough to matter.

## 2. Artist-published links

The feed's `support` and `purchase` links come straight from whoever published the feed. That
makes them better than links matched from search, **if the feed is the artist's**.

- **Trusted** when the feed was added by a claimed artist (`verified_at` set) or discovered on a
  host already tied to that artist: their claimed official site, or the platform page stored on
  their profile.
- **Not trusted** when the feed was found anywhere else. Show nothing from it, because a feed can
  name any artist.
- **What to show.** A link whose host maps to a platform in the registry merges into that
  platform's existing result, keeping the platform's payout figure. A `support` link to an unknown
  host shows as a generic "Support directly" link, with its hostname visible. Never invent a payout
  percentage for an unknown host.
- **Escaping.** Every name, URL and description from a feed is untrusted text: `escapeHtml` on
  every server-rendered interpolation, and only `http(s)` URLs.
- **Credit the source.** Where a link came from a Chorus feed, say so in the UI ("From the artist's
  own feed"). That's the transparency value, and it tells the artist where to fix a bad link.

## MCP

Ingest runs in background jobs, not behind an endpoint, so it adds no tool. If the settings field
for a feed URL becomes an endpoint, it either backs a tool or carries an `mcp` exclusion with a
reason (`api/lib/tools/CLAUDE.md`).

## When to pick this up

Any one of:

- Faircamp ships Chorus output. That has the biggest payoff, since Faircamp ingest is the weakest
  today.
- Mirlo ships a Chorus feed and its API stops being enough, or permission to poll it changes.
- Artists start asking to connect a feed, or a noticeable share of claimed artists' official sites
  carry the discovery tag.

Before building, re-read the current spec (the version in this note will be stale), and consider
contacting the authors: an aggregator that reads `support` and `purchase` links is the kind of
reader the FAQ says it wants, and early feedback could fix the example and field mismatches.
