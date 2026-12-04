# Artist directory: fast, searchable `/artists`

Status: built 2026-12-03. Covers `/artists` (claimed artists) and `/known-artists`, which share one component.

## Problem

`/artists` lists ~155 claimed artists and feels slow. Measured on production, 2026-12-03:

- **The data request.** A CDN miss on `/api/artist-directory` takes 0.9–1.6 s. The response carries a 5-minute `s-maxage`, but Netlify's edge cache is per region, so at our traffic most visits miss it. Each miss makes two database reads in a row (verified profiles, then their artists by id) and nothing is held in Redis, unlike `?scope=known`, which has a 1-hour entry.
- **The photos.** All ~145 load at once, with no lazy loading: about 4.4 MB. 1.9 MB of that is 13 YouTube avatars requested at 900 px to fill a 36 px circle.
- **Finding someone.** The only way to find an artist is to scroll or use the letter bar. There is no search.

Building and grouping the list in the browser is not a real cost at this size (sorting and grouping 155 names takes well under a millisecond), so it isn't changed beyond tidying.

## What we build

### 1. The endpoint answers from cache, almost always

- **One query, not two.** Read `artist_profiles` with the artist embedded (`artists!inner(slug, name, image_url)`), still paged with `readAllPages`.
- **Redis entry** `artist-directory:claimed`, one hour, the same shape as the known-artists entry. A failed read is never cached and still answers 500.
- **Durable, long CDN caching.** `Netlify-CDN-Cache-Control: public, durable, s-maxage=3600, stale-while-revalidate=86400` with a `Cache-Tag: artist-directory`. "Durable" shares one cached copy across all of Netlify's regions instead of one per region, and stale-while-revalidate means a visitor after expiry gets the old copy instantly while one background request refreshes it. Browsers keep the existing 5-minute `Cache-Control`.
- **Freshness through invalidation, not short TTLs.** When an artist is verified (instant link-back in `claim-artist.ts`, admin approval in `admin-verify.ts`) or changes their photo (`artist-profile.ts`), one helper deletes the Redis entry and purges the `artist-directory` tag. A new artist shows up within seconds rather than within the hour. `?scope=known` gets the same CDN headers and tag; its cache already tolerates an hour of lag, so nothing purges it.

Cost: one Redis command per uncached function run (now rare) and one Redis delete plus one Netlify purge per verification or photo change. No new tables or migrations.

### 2. The page loads photos only as they scroll in, at the size shown

- `loading="lazy"`, `decoding="async"`, and explicit `width`/`height` on every photo, so off-screen photos aren't fetched and the layout doesn't jump.
- A small helper asks for the size drawn, where the host puts the size in the address: YouTube at 72 px (`=s72`, twice the 36 px circle, ~4 KB instead of ~140 KB at 900 px), and Bandcamp's 100 px square (`_3`, ~2.6 KB instead of ~18 KB for `_23`). Every live Bandcamp photo in the list has a `_3`; the six that don't are already dead at their stored size. Mirlo's `-x600.webp` becomes `-x120.webp` (one was 394 KB, now 27 KB). Our own uploads pass through untouched. The API keeps returning the original `imageUrl` (the Mac app reads it), and the rewrite happens where the image is drawn.

### 3. Search

- A search field at the top of the list, labelled "Find an artist in this index", filtering as you type. Not "Search artists": that is the header search's placeholder, and the claim invitation tells artists to "search above", which has to keep meaning the header (this field only finds artists who have already claimed).
- Matching ignores case, accents and punctuation, and a leading "The", so "bjork", "Björk" and "the beths" / "Beths" all find their artist. Matches anywhere in the name, but not across the gap between words ("the" doesn't find "Eth Eonel").
- The query is kept in the URL (`/artists?q=beths`), replacing history rather than adding an entry per keystroke, so a search can be shared and survives Back.
- While searching, the letter bar and letter headings hide and the matches show as one list, with a live count ("3 artists match") for screen readers.
- No match: a panel saying no artist in the index matches, with a link to run the full Unstream search for that name (`/?q=`), since the artist may still be on Bandcamp and the rest.
- Client-side on purpose. The whole list is already in the response: 17 KB for `/artists`, and 100 KB compressed for `/known-artists`, which lists 5,543 artists. A server search endpoint would add a request per keystroke to save nothing.
- Built for the big list: each name's search key is worked out once, the list follows the field with `useDeferredValue` so typing never waits on drawing, and a search draws its first 100 matches with a "Show all N matches" button. On a phone-speed CPU (4x throttled), typing three letters into `/known-artists` went from ~3 s to ~0.9 s.

### 4. Layout

Unchanged in shape: the rows with a round photo, name and chevron, grouped by letter. A grid of large photos was considered and left out, since it would mean larger images per artist and the list's job is finding a name.

## Out of scope

- Server-rendering `/artists` for crawlers. It has been SPA-only since UNS-98, and every listed artist already has its own crawlable page in the sitemap.
- Filters (location, platform, genre). No data a fan can filter on reliably exists yet for claimed artists.
- Virtualising `/known-artists`. Its first render still draws all 5,543 rows: about 3.7 s on a phone-speed CPU, ~1.5 s on a laptop. `content-visibility: auto` on the letter groups was tried and removed, because it broke the letter bar (jumps landed thousands of pixels off as skipped groups took their real height). The real fix is a windowed list or paging by letter; it's a follow-up, since `/artists` (154 artists) is fine.

## Results (measured locally, 2026-12-03)

| | Before (production) | After |
|---|---|---|
| `/artists` photos on first view | 133, 4.4 MB | ~44, ~190 KB |
| Typing 3 letters, `/known-artists`, phone-speed CPU | ~3 s | ~0.9 s |
| Uncached `/api/artist-directory` | two database reads, 0.9–1.6 s at most visits | one read, then Redis and a durable CDN copy (not measurable locally: check `cache-status` on production after deploy) |

## Checks

- API tests: one query for the claimed path, the Redis entry used and never filled by a failure, the CDN headers and tag on both scopes.
- Web tests: search by accent-free and "The"-less names, the URL query, the no-match state, lazy attributes, the YouTube rewrite.
- Reviewed in the browser under `npm run dev` at 375 px and desktop, both themes.
