// API endpoint: GET /api/artist-page?slug=...
// Returns an artist's page payload as JSON — the rich profile for a claimed artist, the links
// and releases for an unclaimed one.
// This is the data source for the React SPA artist page (UNS-102).

import { getArtistProfileBySlug, getArtistReleasesBySlug, getClient, resolveArtistSlugAlias } from './db';
import { checkSentryDedup } from './ratelimit';
import { Sentry, withSentry } from '../lib/sentry';
import { isPublishedArtistSlug } from '../shared/published-artist-slugs';
import { PLATFORMS } from '../shared/platform-registry';
import { isBandcampFriday } from '../shared/bandcamp-friday';
import { openLicenseTag } from '../shared/license';
import { leadingOfferSummary, orderedSourcePlatforms } from '../shared/release-display';
import { mainLinkDividerIndexes } from '../shared/link-dividers';
import { sanitizeEmbed } from './artist-profile';
import { getGoals, getTipsLiveSlugs } from './tips-db';
import { hasFanList } from './artist-plan-db';
import { getPageStyle } from './page-style-db';
import type { PageStyle } from '../shared/page-style';
import { groupLinksIntoSections, resolveSectionOrder, type PageSectionKey } from '../shared/page-sections';
import { SearchTimer } from './search-timing';
import { endpoint, type PlainResult } from './http/endpoint';

/**
 * One artist's page payload. The endpoint below is this behind its rate limit; the MCP tool
 * `get_artist` (api/lib/tools/) calls it directly, behind its own.
 *
 * `timer` collects per-phase wall-clock time, sent as a Server-Timing header so a slow uncached
 * load says where its time went (browser devtools → the request's Timing tab). The CDN replays
 * the header of the request that filled the cache, so read it on a cache miss.
 */
export async function artistPage(slug: string | undefined, timer: SearchTimer = new SearchTimer()): Promise<PlainResult> {
  if (!slug) {
    return { status: 400, body: { error: 'slug parameter is required' } };
  }

  // Everything keyed by the slug in the URL starts at once, rather than one after another: the
  // artist row with its profile and links (one query), the releases (found by slug, so they
  // don't wait for the row's id), and the tips state. An uncached page used to wait on three
  // database round trips in a row before it could answer, five with tips on; it now waits on
  // one, two with tips on (the goals need the artist's id).
  //
  // A failed tips read shows no Tip button (reported inside getTipsLiveSlugs) rather than failing
  // the page.
  const readTipsLive = (forSlug: string, phase: string) =>
    timer.time(phase, getTipsLiveSlugs([forSlug]));

  let releasesRead = timer.time('releases', getArtistReleasesBySlug(slug, 60));
  let tipsLiveRead = readTipsLive(slug, 'tips');
  let { bundle, failed } = await timer.time('artist', getArtistProfileBySlug(slug));

  // A retired slug still resolves: the artist was merged into another row, or re-slugged when
  // accent folding was fixed (`trentem-ller` -> `trentemoller`). Only on a miss, so a live slug
  // always wins and the normal path pays nothing; and never after `failed`, because an outage is
  // not evidence that a slug was retired.
  //
  // This endpoint is why the alias table exists and was somehow the one caller that never
  // consulted it. It shipped in #272, before the aliases of #410, so the accent-folding fix
  // re-slugged five artists we publish and left every human following their old URL on the
  // not-found card while crawlers got a clean 301 from artist-page-static. Adding a URL-serving
  // reader of `artists.slug` means adding it here too.
  //
  // The reads started above were for the retired slug, so they start again for the live one.
  if (!bundle && !failed) {
    const { canonical, failed: aliasFailed } = await timer.time('alias', resolveArtistSlugAlias(slug));
    // The alias lookup breaking is an outage too, not evidence the slug is gone — same 503
    // as the branch below, never a 404 that reads as "this artist doesn't exist".
    if (aliasFailed) {
      failed = true;
    } else if (canonical) {
      releasesRead = timer.time('alias-releases', getArtistReleasesBySlug(canonical, 60));
      tipsLiveRead = readTipsLive(canonical, 'alias-tips');
      ({ bundle, failed } = await timer.time('alias-artist', getArtistProfileBySlug(canonical)));
    }
  }

  // The lookup itself broke. Say so with a 503 instead of claiming the artist doesn't exist —
  // a Supabase outage would otherwise render as every artist page 404ing convincingly.
  if (failed) {
    Sentry.captureMessage('[artist-page] artist lookup failed', {
      level: 'error',
      tags: { slug },
      extra: { context: 'artist-page.lookupFailed' },
    });
    return {
      status: 503,
      body: { error: 'Artist lookup temporarily unavailable' },
      headers: { 'Cache-Control': 'no-store', 'Server-Timing': timer.toServerTiming() },
    };
  }

  if (!bundle) {
    // A 404 for a slug we publish in data/artists-manifest.json is our bug: that manifest feeds
    // the sitemap and the social posts, so the URL is one we've handed out. A 404 for anything
    // else is just a fan or a crawler guessing, and reporting those would bury the real signal.
    //
    // Deduped per slug for 24h. That bound matters right now: at the time of writing only 55 of
    // the 791 published slugs have an `artists` row, so this fires for the rest until that gap is
    // closed (populate the rows, or stop publishing slugs with no data). One event per slug per
    // day keeps that backlog readable instead of one per request.
    if (isPublishedArtistSlug(slug) && await checkSentryDedup(`artist-page-404:${slug}`, 86400)) {
      Sentry.captureMessage('[artist-page] 404 for a published artist slug', {
        level: 'warning',
        tags: { slug },
        extra: { context: 'artist-page.publishedSlug404' },
      });
    }
    return {
      status: 404,
      body: { error: 'Artist not found' },
      headers: { 'Server-Timing': timer.toServerTiming() },
    };
  }

  const { artist: artistRow, profile, links: rawLinks } = bundle;

  // Filter out junk links (same logic as the edge function)
  const allLinks = rawLinks.filter(l => {
    const u = l.url.toLowerCase();
    return !u.includes('duckduckgo.com')
      && !u.includes('google.com/search')
      && !u.includes('searchstyle=search');
  });

  const bcFriday = isBandcampFriday();

  // Build the sectioned link payload (UNS-221). One pass over the artist's ordered links:
  // every link lands in its section (patronage / marketplaces / official / social) by way of
  // the platform registry's sectionCategory — a platform the registry doesn't know rides in
  // `marketplaces`, never dropped — and the artist's stored dividers become per-section
  // rules. This replaces the old two-bucket split (main links + social): the same links,
  // grouped the way the page now renders them, so the SPA can draw section headings in the
  // artist's own section order without re-deriving any of it client-side.
  const categoryOf = (l: { platform: string }) => PLATFORMS[l.platform]?.sectionCategory;
  // The legacy fields' split: socials vs everything else, by the same category that puts a
  // link in the `social` section.
  const isMainLink = (l: { platform: string }) => categoryOf(l) !== 'social';
  const mainLinks = allLinks.filter(isMainLink);

  // One link as the page payload carries it, sectioned or legacy.
  const toPayloadLink = (l: (typeof allLinks)[number]) => {
    const info = PLATFORMS[l.platform];
    const isBCFriday = l.platform === 'bandcamp' && bcFriday;
    const payoutPercent = isBCFriday ? '~97%' : (info?.payoutPercent ?? null);
    const displayName = (l.platform === 'other' || l.platform.startsWith('other_'))
      ? (l.display_name || null)
      : (l.display_name || info?.name || null);

    return {
      platform: l.platform,
      url: l.url,
      displayName,
      payoutPercent,
      bandcampFriday: isBCFriday,
    };
  };
  const linkGroups = groupLinksIntoSections(allLinks, categoryOf, profile?.link_dividers).map(group => ({
    section: group.key,
    links: group.items.map(toPayloadLink),
    // Divider positions, reindexed into this section's own link list (dividers the artist
    // placed between sections that are now separately grouped ride along here rather than
    // disappearing — a rule with one link on each side of a section boundary still draws).
    dividerIndexes: group.ruleIndexes,
  }));

  // The artist's saved section order, defaulting to patronage → bio → featured →
  // marketplaces → social. `official` is not artist-orderable and follows marketplaces
  // wherever that lands (see api/shared/page-sections.ts).
  const sectionOrder: PageSectionKey[] = resolveSectionOrder(profile?.section_order);

  // Same claimed test the artist-page-static edge function applies, so the two renderers of
  // this URL agree on which card a fan sees: a profile row alone isn't enough, the artist row
  // has to be claimed too.
  const isClaimed = artistRow.match_confidence === 'claimed' && !!profile?.verified_at;

  // Sanitize the featured embed
  const featuredEmbed = sanitizeEmbed(profile?.featured_embed ?? null);

  // Build the image URL: custom > artist row > null
  const imageUrl = (isClaimed && profile?.custom_image_url) || artistRow.image_url || null;

  // Releases. The page paginates these ten at a time rather than listing them all, so the cap
  // (60, above) bounds the payload, not what a fan can reach: six pages, which covers every
  // catalogue measured so far (16 for Sufjan Stevens, 13 for Explosions in the Sky, 33 for the
  // largest live Mirlo artist). Beyond it the list says how many more exist rather than
  // fetching them.
  const [{ releases, total: releaseCount }, tipsLive] = await Promise.all([releasesRead, tipsLiveRead]);
  const tipsEnabled = tipsLive?.has(artistRow.slug) ?? false;
  const [goals, fanList, style] = await Promise.all([
    tipsEnabled ? timer.time('goals', readOpenGoals(artistRow.id)) : Promise.resolve([]),
    isClaimed ? timer.time('plan', readFanListOpen(artistRow.id)) : Promise.resolve(false),
    isClaimed ? timer.time('style', readStyle(artistRow.id)) : Promise.resolve(null),
  ]);

  // "from $8 · ≈$6.80 to artist", and the platforms ordered artist-paying-first.
  //
  // Computed here rather than shipped as raw offers for the client to price up, for the same
  // reason `/api/release` computes `payoutPercent` server-side: the payout figures live in the
  // registry, and every hand-kept copy of them is a drift risk (the Discord bot quoted an
  // unsourced Jam.coop rate for months from exactly such a copy). The web page can already do
  // this arithmetic from its own mirror of the registry; the Mac app and the extension cannot,
  // and shouldn't learn to.
  //
  // Same two fields, same names, as a release alert from `check-releases` — a release row
  // should read identically wherever a client renders one.
  const releasesWithSummary = releases.map(release => ({
    ...release,
    offerSummary: leadingOfferSummary(release.sources),
    platforms: orderedSourcePlatforms(release.sources),
    // "CC BY-NC", only for an open license. For the Mac app and the extension, which would
    // otherwise each need a copy of the license rules.
    licenseTag: openLicenseTag(release.license),
  }));

  const payload = {
    artist: {
      id: artistRow.id,
      slug: artistRow.slug,
      name: artistRow.name,
      imageUrl,
      matchConfidence: artistRow.match_confidence as 'verified' | 'unverified' | 'claimed',
      country: artistRow.country,
      countryCode: artistRow.country_code,
      city: artistRow.city,
    },
    profile: profile ? {
      bio: profile.bio,
      customImageUrl: profile.custom_image_url,
      // Shown under the photo: whoever took it, as the artist wrote it.
      imageCredit: isClaimed ? profile.image_credit?.trim() || null : null,
      featuredEmbed,
      // The SPA picks RichArtistProfile vs UnclaimedQuietCard off this field.
      verifiedAt: isClaimed ? profile.verified_at : null,
    } : null,
    // UNS-221 sectioned links, in the artist's own order. Legacy `links` + `socialLinks`
    // stay on the payload in parallel for clients that haven't learned the sections yet
    // (the social post generator reads both and concatenates them); they are derived from
    // the same stored links, so the shapes cannot disagree.
    linkGroups,
    sectionOrder,
    // Legacy: every non-social link in stored order. Socials live only in `socialLinks` —
    // a client that renders both (the generator, older SPA bundles) would otherwise show
    // each social link twice.
    links: mainLinks.map(toPayloadLink),
    // Legacy: indexes into `links` above which a horizontal divider is drawn.
    linkDividers: mainLinkDividerIndexes(allLinks, isMainLink, profile?.link_dividers),
    socialLinks: allLinks.filter(l => !isMainLink(l)).map(l => ({
      platform: l.platform,
      url: l.url,
      displayName: toPayloadLink(l).displayName,
    })),
    releases: releasesWithSummary,
    releaseCount,
    bandcampFriday: bcFriday,
    // Tip links to /tip/{slug} when true. Goals only while taking tips.
    tips: { enabled: tipsEnabled, goals },
    // The fan list form (docs/specs/artist-plan-spec.md): only on the later $5 plan, so until
    // that exists, only on the admin's own artists. The webhook purges this page's cache when that changes.
    fanList,
    // The artist's own accent color, or null for the default.
    style,
  };

  return {
    status: 200,
    body: payload,
    headers: {
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'CDN-Cache-Control': 's-maxage=300, stale-while-revalidate=86400',
      // The canonical slug, not the requested one, so an alias URL's cached copy is purged
      // by the same call as the artist's own.
      'Cache-Tag': `artist-page-${artistRow.slug}`,
      'Server-Timing': timer.toServerTiming(),
    },
  };
}

/** Whether the fan list form shows. Decoration: a failed read leaves it off. */
async function readFanListOpen(artistId: string): Promise<boolean> {
  const client = getClient();
  if (!client) return false;
  try {
    return await hasFanList(client, artistId);
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'artist-page.fanList' } });
    return false;
  }
}

/** The artist's accent color. Decoration too: a failed read shows the default. */
async function readStyle(artistId: string): Promise<PageStyle | null> {
  const client = getClient();
  if (!client) return null;
  try {
    return await getPageStyle(client, artistId);
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'artist-page.style' } });
    return null;
  }
}

/** Open goals for the page. Decoration: a failed read shows none rather than failing the page. */
async function readOpenGoals(artistId: string) {
  const client = getClient();
  if (!client) return [];
  try {
    return await getGoals(client, artistId, { openOnly: true });
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'artist-page.goals' } });
    return [];
  }
}

export const handler = withSentry(endpoint({
  cors: 'public',
  methods: ['GET'],
  auth: 'none',
  rateLimit: 'standard',
  jsonBody: false,
}, async ({ query, rateLimitMs }) => {
  const timer = new SearchTimer();
  timer.record('ratelimit', rateLimitMs);
  return artistPage(query.slug, timer);
}));
