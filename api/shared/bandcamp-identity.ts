// Whether two same-name artists are one: shared by the search backend and the web client,
// which both have to tell same-name artists apart when merging MusicBrainz data or stored
// profiles in. Pure, no imports, so it runs in Node and in the browser alike.


/**
 * The subdomain of a `*.bandcamp.com` URL, or null for anything else.
 *
 * Custom domains deliberately return null: `artist.com` may well be a Bandcamp site,
 * but we cannot tell from the URL, and guessing would make the identity comparison
 * below produce false conflicts.
 */
export function bandcampSubdomainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { hostname } = new URL(url);
    if (!hostname.endsWith('.bandcamp.com')) return null;
    return hostname.slice(0, -'.bandcamp.com'.length).toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Whether MusicBrainz and the subdomain probe disagree about which Bandcamp account
 * belongs to an artist.
 *
 * The probe matches on name, so a homonym passes it: searching "Honeycrush" accepts
 * `honeycrush.bandcamp.com`, a real and unrelated Orlando band called "Honey Crush",
 * because the names normalize identically and the account has releases. Both of the
 * probe's checks did their job; neither can see that this is someone else.
 *
 * MusicBrainz can. When MB names a specific Bandcamp subdomain for the artist and the
 * probe matched a different one, they are two different accounts, and the MB artist's
 * location, socials and Wikipedia entry do not belong on the probe's result. This holds
 * even when MB's own link is retired — the claim identifies the artist, the HTTP status
 * only says whether the page still loads.
 *
 * Returns false unless both sides actually named a subdomain. Absence is not conflict.
 */
export function bandcampSubdomainConflicts(
  mbSubdomain: string | null | undefined,
  resultUrl: string | null | undefined,
): boolean {
  const probed = bandcampSubdomainOf(resultUrl);
  if (!mbSubdomain || !probed) return false;
  return mbSubdomain.toLowerCase() !== probed;
}

/** What one side of a same-name comparison can be checked on: its links and its release titles. */
export interface IdentityEvidence {
  urls: readonly (string | null | undefined)[];
  releaseTitles?: readonly (string | null | undefined)[] | null;
}

/**
 * Whether two same-name artists — a search card and MusicBrainz's artist, a stored or claimed
 * profile and a live card — are the same artist. **A shared name is never enough on its own**
 * (Brandon, 2026-11-30): they must share at least one link or one release title.
 *
 * The cases behind it: Honeycrush (Brooklyn) and Honey Crush (Orlando) normalize to one name,
 * and merging on it put Brooklyn's site, socials and bio on Orlando's Bandcamp card. Paracosm is
 * a hyperpop artist in Los Angeles, a punk band in Orlando and a rock band in Sofia; merging by
 * name put Orlando's site and city on the Sofia band's card. Without evidence, each artist keeps
 * a card of their own — two cards for one artist is a nuisance, one card for two is a wrong
 * person's payment links.
 *
 * Two different Bandcamp accounts veto the match even when something else is shared.
 */
export function sameArtistByEvidence(name: string, a: IdentityEvidence, b: IdentityEvidence): boolean {
  const accountsA = bandcampAccounts(a.urls);
  const accountsB = bandcampAccounts(b.urls);
  if (accountsA.size > 0 && accountsB.size > 0 && ![...accountsA].some(s => accountsB.has(s))) return false;

  const linksB = new Set(b.urls.map(profileKey).filter((k): k is string => k !== null));
  if (a.urls.some(u => { const k = profileKey(u); return k !== null && linksB.has(k); })) return true;

  const nameKey = titleKey(name);
  const titlesB = new Set((b.releaseTitles ?? []).flatMap(t => titleVariants(titleKey(t), nameKey)));
  return (a.releaseTitles ?? []).some(t => titleVariants(titleKey(t), nameKey).some(k => titlesB.has(k)));
}

/** The parts of a search card that count as evidence (server and web result shapes alike). */
export interface EvidenceCard {
  platforms: readonly {
    url: string;
    allReleaseTitles?: readonly string[];
    latestRelease?: { title?: string | null } | null;
    /** A Bandcamp platform's sidebar links (the artist's site, socials): evidence, never shown. */
    bandLinks?: readonly string[];
  }[];
}

/**
 * A card's evidence: every link it carries, the links its Bandcamp sidebar lists, and every
 * release title its platforms read.
 */
export function cardEvidence(card: EvidenceCard): IdentityEvidence {
  return {
    urls: card.platforms.flatMap(p => [p.url, ...(p.bandLinks ?? [])]),
    releaseTitles: card.platforms.flatMap(p => [...(p.allReleaseTitles ?? []), p.latestRelease?.title]),
  };
}

/** The parts of a MusicBrainz enrichment (server, Phase 2 response or homonym) that count. */
export interface EvidenceMusicBrainz {
  bandcampUrl?: string | null;
  bandcampSubdomain?: string | null;
  officialUrl?: string | null;
  discogsUrl?: string | null;
  qobuzUrl?: string | null;
  wikipediaUrl?: string | null;
  platformUrls?: readonly string[] | null;
  socialLinks?: readonly { url: string }[] | null;
  /** Every URL MusicBrainz relates to the artist, whatever the relation type. */
  relationUrls?: readonly string[] | null;
  releaseTitles?: readonly string[] | null;
}

/**
 * MusicBrainz's evidence: every link it names for the artist and their release titles. The
 * Bandcamp account it claims counts even when retired: it still says which account is theirs,
 * so a card on a different account is someone else (bandcampSubdomainConflicts).
 */
export function musicBrainzEvidence(mb: EvidenceMusicBrainz): IdentityEvidence {
  return {
    urls: [
      mb.bandcampUrl, mb.bandcampSubdomain ? `https://${mb.bandcampSubdomain}.bandcamp.com/` : null,
      mb.officialUrl, mb.discogsUrl, mb.qobuzUrl, mb.wikipediaUrl,
      ...(mb.platformUrls ?? []), ...(mb.socialLinks ?? []).map(s => s.url), ...(mb.relationUrls ?? []),
    ],
    releaseTitles: mb.releaseTitles ?? [],
  };
}

function bandcampAccounts(urls: readonly (string | null | undefined)[]): Set<string> {
  return new Set(urls.map(bandcampSubdomainOf).filter((s): s is string => s !== null));
}

/**
 * A link reduced to the page it names: a Bandcamp account by subdomain (`/music` and the root are
 * one account), anything else by host (no `www.`) and path. Null for what says nothing about who
 * an artist is: search links (Ampwall, Subvert, Ko-fi via DuckDuckGo, Hoopla, a `?q=` of any kind
 * — they carry the very name being compared) and Buy Me a Coffee's fixed directory page.
 */
function profileKey(url: string | null | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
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

function titleKey(title: string | null | undefined): string {
  return (title ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

// Titles two unrelated artists plausibly share, which therefore prove nothing.
const GENERIC_TITLES = new Set([
  'demo', 'demos', 'untitled', 'single', 'singles', 'ep', 'lp', 'live', 'intro', 'outro', 'st',
  'selftitled', 'unreleased', 'bsides', 'rarities', 'covers', 'remixes', 'compilation', 'mixtape',
  'instrumentals', 'acoustic', 'home', 'love',
]);

/** A title that says something: not generic, not a bare number or year, not the artist's own name. */
function isTellingTitle(key: string, nameKey: string): boolean {
  return key.length >= 3 && key !== nameKey && !GENERIC_TITLES.has(key) && !/^\d+$/.test(key);
}

// Bandcamp writes a release's format into its title ("Salt & Sugar - EP"), MusicBrainz doesn't.
const FORMAT_SUFFIXES = ['deluxeedition', 'remastered', 'remaster', 'deluxe', 'single', 'ep', 'lp'];

/** A title's key, and the same with a trailing format word dropped — whichever of them say something. */
function titleVariants(key: string, nameKey: string): string[] {
  const variants = [key];
  for (const suffix of FORMAT_SUFFIXES) {
    if (key.endsWith(suffix) && key.length - suffix.length >= 4) variants.push(key.slice(0, -suffix.length));
  }
  return variants.filter(v => isTellingTitle(v, nameKey));
}
