// Does the website a claimant verified with belong to the artist, by a source other than them?
//
// The link-back check alone proves only that the claimant controls *some* page that names the
// artist and links to unstream.stream/a/<slug> — any free host does. Verifying on that alone
// let anyone claim an unclaimed artist and replace their Bandcamp/Patreon/Ko-fi links with
// their own. So a claim is approved instantly only when the website is one we already hold for
// the artist from somewhere else (MusicBrainz's official homepage, a Bandcamp account found by
// search); everything else becomes a manual-review request at /admin/verify.
//
// Residual trust: those stored links come from MusicBrainz, which anyone can edit, or from a
// Bandcamp subdomain that matched the artist's name. Much harder to plant than a page on a
// free host, but not impossible; a reviewer is the backstop.

/** The stored link platforms that identify the artist's own site. */
const IDENTIFYING_PLATFORMS = new Set(['officialsite', 'bandcamp']);

// Hosts shared by many accounts, where identity lives in the path rather than the hostname.
// linktr.ee/someone-else must not match linktr.ee/the-artist. A link we hold that is only the
// bare host (linktr.ee/) identifies nobody.
const SHARED_HOSTS = new Set([
  'linktr.ee',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'soundcloud.com',
  'tiktok.com',
  'bandcamp.com',
  'sites.google.com',
  'myspace.com',
  'patreon.com',
  'ko-fi.com',
  'beacons.ai',
  'campsite.bio',
  'tumblr.com',
  'lnk.bio',
  'bio.link',
  'solo.to',
  'about.me',
  'vk.com',
  'mixcloud.com',
  'reverbnation.com',
  'github.com',
  't.me',
  'carrd.co',
  'threads.net',
  'bsky.app',
  'linkedin.com',
  'medium.com',
  'substack.com',
  'wordpress.com',
  'blogspot.com',
  'wixsite.com',
  'weebly.com',
  'neocities.org',
]);

export interface StoredLink {
  platform: string;
  url: string;
  source: string | null;
}

interface Site {
  /** Hostname, lower-cased, without a leading `www.`. */
  host: string;
  /** The path's segments, lower-cased. Empty for the site's root. */
  segments: string[];
}

function parseSite(url: string): Site | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  return {
    host: parsed.hostname.toLowerCase().replace(/^www\./, ''),
    segments: parsed.pathname.toLowerCase().split('/').filter(Boolean),
  };
}

/** `<account>.bandcamp.com`: the whole subdomain is one account, whatever the path. */
function isBandcampAccount(host: string): boolean {
  return host.endsWith('.bandcamp.com');
}

/** A shared host, or any other subdomain of one (m.facebook.com, music.youtube.com). */
function isSharedHost(host: string): boolean {
  if (SHARED_HOSTS.has(host)) return true;
  for (const shared of SHARED_HOSTS) {
    if (host.endsWith('.' + shared)) return true;
  }
  return false;
}

/**
 * Is the claimed page part of the site this stored link points at?
 *
 * The host must be the same. Then the path of the link we hold decides how much of the host is
 * the artist's:
 *   - a Bandcamp subdomain is one account, so all of it;
 *   - a link to a site's root (artist.com/) means the whole site, unless the host is a shared
 *     one, whose root is nobody's;
 *   - a link with a path (tumblr.com/the-artist, sites.google.com/view/the-artist,
 *     youtube.com/channel/UC123) means that path and what is under it. The whole path, not its
 *     first segment: every Google Site starts /view/ and every YouTube channel id /channel/, so
 *     the first segment alone made strangers on those hosts the same "site".
 *
 * The last rule is deliberately applied to every host, listed above or not, since no list of
 * shared hosts is ever complete. Its cost is that a claimant who verifies on artist.com/ when we
 * hold artist.com/en/ goes to manual review instead of being approved at once.
 */
function claimedPageIsOnStoredSite(claimed: Site, stored: Site): boolean {
  if (claimed.host !== stored.host) return false;
  if (isBandcampAccount(stored.host)) return true;
  if (stored.segments.length === 0) return !isSharedHost(stored.host);
  return stored.segments.every((segment, i) => claimed.segments[i] === segment);
}

export function websiteMatchesKnownLink(websiteUrl: string, links: StoredLink[]): boolean {
  const claimed = parseSite(websiteUrl);
  if (!claimed) return false;
  return links.some(link => {
    if (!IDENTIFYING_PLATFORMS.has(link.platform)) return false;
    // A link the claimant (or an earlier claimant) added proves nothing about this claim.
    if (link.source === 'claimed') return false;
    const stored = parseSite(link.url);
    return stored !== null && claimedPageIsOnStoredSite(claimed, stored);
  });
}

/** How the claimant's page points back at the artist's Unstream page. */
export type LinkBack =
  /** A real link: an `<a href>` to exactly https://unstream.stream/a/<slug>. */
  | 'link'
  /** The address appears in the page, but not as a link to exactly that page. */
  | 'text'
  | null;

/**
 * Look for the link-back in a scraped page.
 *
 * Only `'link'` verifies a claim on the spot. The address as plain text is still worth knowing
 * about (some site builders render links with scripts), but text is also what a page that echoes
 * its visitor's input contains: a site search for "unstream.stream/a/<slug>", or a fan's review
 * on a Bandcamp album. Counting that as proof let a claimant verify on the artist's real site
 * without being able to change a word of it (2026-12-03 audit), so text alone goes to a person.
 *
 * `hrefs` are the page's href values as written. A relative one can't name unstream.stream, so
 * only absolute ones are parsed.
 */
export function findLinkBack(hrefs: string[], html: string, slug: string): LinkBack {
  const wantedPath = `/a/${slug}`;
  const linked = hrefs.some(href => {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return false;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    if (host !== 'unstream.stream' && host !== 'www.unstream.stream') return false;
    return url.pathname.replace(/\/+$/, '') === wantedPath;
  });
  if (linked) return 'link';
  return html.includes(`unstream.stream${wantedPath}`) ? 'text' : null;
}

/**
 * Does the address the claimant gave carry a query string? A page that takes one usually prints
 * it back (search results, "page not found: …"), which is the easiest way to get chosen text, or
 * a chosen link, onto someone else's site. Such an address never verifies a claim on the spot.
 */
export function websiteUrlHasQuery(websiteUrl: string): boolean {
  try {
    return new URL(websiteUrl).search !== '';
  } catch {
    return true;
  }
}
