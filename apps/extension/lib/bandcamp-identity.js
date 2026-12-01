// Whether two same-name artists are one: which Bandcamp account each is, and what they share.
//
// Mirrors api/shared/bandcamp-identity.ts, which the backend and the web app share; the extension
// ships plain JS and can't import it. apps/web/tests/unit/bandcamp-identity-copies.test.ts runs
// both over the same cases, so the copies can't drift apart.
//
// The case behind it: Honeycrush (Brooklyn) and Honey Crush (Orlando) normalize to the same name.
// The popup's MusicBrainz enrichment (/api/search/musicbrainz) describes whoever MusicBrainz
// matched, so without this check Brooklyn's bio and socials were shown — and saved — under
// Orlando's Bandcamp link.

/** The subdomain of a `*.bandcamp.com` URL, or null for anything else (custom domains included). */
export function bandcampSubdomainOf(url) {
  if (!url) return null;
  try {
    const { hostname } = new URL(url);
    if (!hostname.endsWith('.bandcamp.com')) return null;
    return hostname.slice(0, -'.bandcamp.com'.length).toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Both sides name a Bandcamp subdomain and they differ. Absence is not conflict. */
export function bandcampSubdomainConflicts(mbSubdomain, resultUrl) {
  const probed = bandcampSubdomainOf(resultUrl);
  if (!mbSubdomain || !probed) return false;
  return mbSubdomain.toLowerCase() !== probed;
}

/** What one side of a same-name comparison can be checked on: { urls, releaseTitles }. */

/**
 * Whether two same-name artists are the same artist. A shared name is never enough on its own
 * (Brandon, 2026-11-30): they must share at least one link or one release title, and two
 * different Bandcamp accounts veto the match even then. See sameArtistByEvidence in
 * api/shared/bandcamp-identity.ts for the cases behind it.
 */
export function sameArtistByEvidence(name, a, b) {
  const accountsA = bandcampAccounts(a.urls);
  const accountsB = bandcampAccounts(b.urls);
  if (accountsA.size > 0 && accountsB.size > 0 && ![...accountsA].some(s => accountsB.has(s))) return false;

  const linksB = new Set(b.urls.map(profileKey).filter(k => k !== null));
  if (a.urls.some(u => { const k = profileKey(u); return k !== null && linksB.has(k); })) return true;

  const nameKey = titleKey(name);
  const titlesB = new Set((b.releaseTitles ?? []).flatMap(t => titleVariants(titleKey(t), nameKey)));
  return (a.releaseTitles ?? []).some(t => titleVariants(titleKey(t), nameKey).some(k => titlesB.has(k)));
}

/** A card's evidence: its links, its Bandcamp sidebar's links, and its platforms' release titles. */
export function cardEvidence(card) {
  return {
    urls: card.platforms.flatMap(p => [p.url, ...(p.bandLinks ?? [])]),
    releaseTitles: card.platforms.flatMap(p => [...(p.allReleaseTitles ?? []), p.latestRelease?.title]),
  };
}

/** MusicBrainz's evidence: every link it names, its claimed Bandcamp account (even retired), its titles. */
export function musicBrainzEvidence(mb) {
  return {
    urls: [
      mb.bandcampUrl, mb.bandcampSubdomain ? `https://${mb.bandcampSubdomain}.bandcamp.com/` : null,
      mb.officialUrl, mb.discogsUrl, mb.qobuzUrl, mb.wikipediaUrl,
      ...(mb.platformUrls ?? []), ...(mb.socialLinks ?? []).map(s => s.url), ...(mb.relationUrls ?? []),
    ],
    releaseTitles: mb.releaseTitles ?? [],
  };
}

function bandcampAccounts(urls) {
  return new Set(urls.map(bandcampSubdomainOf).filter(s => s !== null));
}

// A link reduced to the page it names; null for search links and Buy Me a Coffee's directory.
function profileKey(url) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.search) return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'buymeacoffee.com' && parsed.pathname.startsWith('/explore')) return null;
  const subdomain = bandcampSubdomainOf(url);
  if (subdomain) return `bandcamp:${subdomain}`;
  return `${host}${parsed.pathname.replace(/\/+$/, '').toLowerCase()}`;
}

function titleKey(title) {
  return (title ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const GENERIC_TITLES = new Set([
  'demo', 'demos', 'untitled', 'single', 'singles', 'ep', 'lp', 'live', 'intro', 'outro', 'st',
  'selftitled', 'unreleased', 'bsides', 'rarities', 'covers', 'remixes', 'compilation', 'mixtape',
  'instrumentals', 'acoustic', 'home', 'love',
]);

function isTellingTitle(key, nameKey) {
  return key.length >= 3 && key !== nameKey && !GENERIC_TITLES.has(key) && !/^\d+$/.test(key);
}

// Bandcamp writes a release's format into its title ("Salt & Sugar - EP"), MusicBrainz doesn't.
const FORMAT_SUFFIXES = ['deluxeedition', 'remastered', 'remaster', 'deluxe', 'single', 'ep', 'lp'];

function titleVariants(key, nameKey) {
  const variants = [key];
  for (const suffix of FORMAT_SUFFIXES) {
    if (key.endsWith(suffix) && key.length - suffix.length >= 4) variants.push(key.slice(0, -suffix.length));
  }
  return variants.filter(v => isTellingTitle(v, nameKey));
}

/**
 * Whether Phase 2's enrichment describes a different artist from the one the popup shows.
 *
 * The popup shows the first link per platform among the results (renderResults), so those
 * links, and the release titles their platforms read, are what the enrichment must share
 * something with. Without a shared link or title it isn't shown: the name alone isn't evidence.
 */
export function enrichmentIsAnotherArtist(results, enrichment) {
  if (!enrichment) return false;
  const shown = new Map();
  for (const platform of (results || []).flatMap(r => r.platforms || [])) {
    if (!shown.has(platform.sourceId)) shown.set(platform.sourceId, platform);
  }
  const name = enrichment.artistName ?? (results || [])[0]?.name ?? '';
  return !sameArtistByEvidence(name, cardEvidence({ platforms: [...shown.values()] }), musicBrainzEvidence(enrichment));
}
