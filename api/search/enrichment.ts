// Shared enrichment functions for MusicBrainz data extraction
// These functions are used both by the MusicBrainz Netlify function and search-sources.ts

import { cacheGetOrFetch } from '../functions/cache';
import { isUrlHostnameAllowed } from '../functions/middleware';
import { safeFetch } from '../functions/safe-fetch';
import { findBandcampArtist } from './bandcamp-probe';
import { acidNationArtistSlug, parseBandcampBio, parseBandcampImage } from '../functions/search-parsers';
import { bandcampSubdomainOf } from '../shared/bandcamp-identity';

// Social platform types
export type SocialPlatform =
  | 'instagram' | 'facebook' | 'tiktok' | 'youtube'
  | 'threads' | 'bluesky'
  | 'mastodon' | 'peertube' | 'patreon' | 'kofi' | 'buymeacoffee';

export interface SocialLink {
  platform: SocialPlatform;
  url: string;
}

// Discovered music platform types (found when scraping official websites)
export type DiscoveredPlatform = 'ampwall' | 'artcore' | 'subvert' | 'audius' | 'acidnation';

export interface DiscoveredPlatformLink {
  platform: DiscoveredPlatform;
  url: string;
}

/**
 * A location as it is displayed, not a full address. Every client renders it the same
 * two-slot way — `city`, then `country ?? countryCode` — so the fields mean:
 *
 *   city        the most specific place we know. A state or province lands here when
 *               that is all a source gave us ("Michigan, United States").
 *   country     the broader label rendered after the city. That is a country name when
 *               we know one, but it is a state or province when the source only offered
 *               a city-and-region ("Portland, Oregon"). Do not read it as an actual
 *               country — nothing does.
 *   countryCode ISO 3166-1 alpha-2, used only as the `country` fallback in display.
 *
 * The one hard rule: all three fields come from a *single* source. See pickLocation.
 */
export interface ArtistLocation {
  city?: string;
  country?: string;
  countryCode?: string;
}

// Known Mastodon/Fediverse instances (non-exhaustive, but covers popular ones)
const KNOWN_MASTODON_INSTANCES = [
  'mastodon.social', 'mastodon.online', 'mastodon.art', 'mastodon.world',
  'mstdn.social', 'mstdn.jp', 'fosstodon.org', 'hachyderm.io',
  'plush.city', 'tech.lgbt', 'wandering.shop', 'musician.social',
  'metalhead.club', 'social.coop', 'aus.social', 'infosec.exchange',
  'sfba.social', 'universeodon.com', 'c.im', 'toot.cafe',
];

// The hostname of a URL, or null when it isn't parseable as one.
function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// True when the URL's host IS the instance (or a subdomain of it). Must compare
// hostnames, not substrings of the whole URL: the instance list contains short
// domains like "c.im", and a substring check matched it inside the URL-encoded
// query string of a Wix asset URL ("...%2C.imageEncoding..."), shipping that
// asset URL as an artist's "Mastodon profile".
function hostMatchesInstance(url: string, instances: string[]): boolean {
  const host = hostnameOf(url);
  if (!host) return false;
  return instances.some(instance => host === instance || host.endsWith(`.${instance}`));
}

/**
 * Is this an http(s) address on one of these domains, or a subdomain of one?
 *
 * Every "which platform is this link" question in this file and in musicbrainz-enrichment.ts
 * goes through here. They used to ask `url.includes('patreon.com')`, which is also true of
 * `https://attacker.example/pay?x=patreon.com`: a link on a page we scrape (an artist's site, a
 * Linktree, a MusicBrainz relation anyone can add) could put a stranger's page on an artist's
 * card as their Patreon or Ko-fi, payout percentage and all (2026-12-03 audit).
 */
export function isOnDomain(url: string, domains: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

// Audius's own top-level pages, which share the one-segment shape of a profile (audius.co/<handle>).
const AUDIUS_SITE_PAGES = new Set([
  'trending', 'explore', 'search', 'feed', 'library', 'upload', 'signin', 'signup', 'settings',
  'messages', 'notifications', 'download', 'legal', 'help', 'app', 'oauth', 'rewards', 'wallet',
  'coins', 'premium', 'about', 'privacy', 'terms',
]);

/** Is this an Audius profile page (audius.co/<handle>) rather than a track or a site page? */
export function isAudiusProfileUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const match = parsed.pathname.match(/^\/([A-Za-z0-9_.-]+)\/?$/);
  return !!match && !AUDIUS_SITE_PAGES.has(match[1].toLowerCase());
}

// Check if a URL belongs to a known Mastodon instance
export function isMastodonInstance(url: string): boolean {
  return hostMatchesInstance(url, KNOWN_MASTODON_INSTANCES);
}

// Known PeerTube instances (non-exhaustive, covers popular + music-focused ones)
const KNOWN_PEERTUBE_INSTANCES = [
  'tilvids.com', 'diode.zone', 'spectra.video', 'makertube.net',
  'tube.shanti.cafe', 'dalek.zone', 'videos.trom.tf', 'peertube.wtf',
  'peertube.stream', 'lostpod.space', 'fedi.video', 'videovortex.tv',
  'tube.anjara.eu', 'peertube.be', 'p.eertu.be', 'peertube.dk',
  'vod.newellijay.tv', 'video.mxtthxw.art', 'video.sorokin.music',
  'peertube.ignifi.me', 'clip.place', 'peerate.fr', 'gnulinux.tube',
  'tube.grin.hu', 'audio.freediverse.com',
  'communitymedia.video', 'tv.gravitons.org', 'fair.tube',
];

// Check if a URL belongs to a known PeerTube instance
export function isPeerTubeInstance(url: string): boolean {
  return hostMatchesInstance(url, KNOWN_PEERTUBE_INSTANCES);
}

// Convert a Mastodon handle (@user@server) to a URL
export function convertMastodonHandleToUrl(handle: string): string | null {
  // Handle formats: "@username@server.tld" or "username@server.tld"
  const match = handle.match(/@?([^@]+)@(.+)/);
  if (match) {
    return `https://${match[2]}/@${match[1]}`;
  }
  return null;
}

// Parse a URL to determine which social platform it belongs to
export function parseSocialUrl(url: string): SocialLink | null {
  const urlLower = url.toLowerCase();

  if (isOnDomain(url, ['instagram.com'])) {
    return { platform: 'instagram', url };
  }
  if (isOnDomain(url, ['facebook.com'])) {
    return { platform: 'facebook', url };
  }
  if (isOnDomain(url, ['tiktok.com'])) {
    return { platform: 'tiktok', url };
  }
  if (isOnDomain(url, ['youtube.com', 'youtu.be'])) {
    return { platform: 'youtube', url };
  }
  if (isOnDomain(url, ['threads.net', 'threads.com'])) {
    return { platform: 'threads', url };
  }
  if (isOnDomain(url, ['bsky.app', 'bsky.social'])) {
    return { platform: 'bluesky', url };
  }
  // Patronage platforms
  if (isOnDomain(url, ['patreon.com'])) {
    return { platform: 'patreon', url };
  }
  if (isOnDomain(url, ['ko-fi.com'])) {
    return { platform: 'kofi', url };
  }
  if (isOnDomain(url, ['buymeacoffee.com'])) {
    return { platform: 'buymeacoffee', url };
  }

  // Mastodon - check known instances (fediverse:creator meta tag handled separately)
  if (isMastodonInstance(urlLower)) {
    return { platform: 'mastodon', url };
  }

  // PeerTube - check known instances
  if (isPeerTubeInstance(urlLower)) {
    return { platform: 'peertube', url };
  }

  return null;
}

/**
 * The outcome of looking up an artist's Wikipedia summary.
 *
 * 'none' and 'failed' are different answers and must stay different: 'none' (no article,
 * a disambiguation page) is safe to cache; 'failed' (timeout, network error, 5xx) is not —
 * caching it would hide the bio for the whole TTL over one hiccup.
 */
export type WikipediaLookup =
  | { status: 'found'; extract: string; pageUrl: string }
  | { status: 'none' }
  | { status: 'failed' };

const WIKIMEDIA_HEADERS = { 'User-Agent': 'Unstream/1.0 (https://unstream.stream)' };

// Fetch a short bio summary from the Wikipedia REST API
export async function fetchWikipediaSummary(wikipediaUrl: string): Promise<WikipediaLookup> {
  const match = wikipediaUrl.match(/\/wiki\/(.+)$/);
  if (!match) return { status: 'none' };
  try {
    // The path segment is already percent-encoded in a MusicBrainz or Wikidata URL.
    // Decoding first keeps encodeURIComponent from double-encoding it ("%2527").
    const title = decodeURIComponent(match[1]);
    const response = await globalThis.fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`,
      { headers: WIKIMEDIA_HEADERS, signal: AbortSignal.timeout(5000) },
    );
    if (response.status === 404) return { status: 'none' };
    if (!response.ok) return { status: 'failed' };
    const data = await response.json() as {
      type?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    };
    if (data.type === 'disambiguation' || !data.extract) return { status: 'none' };
    return {
      status: 'found',
      extract: data.extract,
      pageUrl: data.content_urls?.desktop?.page || wikipediaUrl,
    };
  } catch {
    return { status: 'failed' };
  }
}

/**
 * Resolve a Wikidata item to its English Wikipedia article.
 *
 * MusicBrainz moved from direct Wikipedia relations to Wikidata ones years ago, so for most
 * well-documented artists this is the only route to their article — without it the Wikipedia
 * summary quietly never fired. Uses wbgetentities filtered to the one enwiki sitelink, a few
 * hundred bytes, rather than the full entity (which runs to hundreds of KB for a big artist).
 * Wikimedia's API is governed by its API etiquette (a descriptive User-Agent, serial
 * requests), not robots.txt, which addresses crawlers of rendered pages — the same basis the
 * REST summary call above has always relied on.
 */
export async function fetchWikipediaUrlFromWikidata(
  wikidataUrl: string,
): Promise<{ status: 'found'; url: string } | { status: 'none' } | { status: 'failed' }> {
  const qid = wikidataUrl.match(/\/(Q\d+)(?:[/?#]|$)/)?.[1];
  if (!qid) return { status: 'none' };
  try {
    const response = await globalThis.fetch(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=sitelinks/urls&sitefilter=enwiki&format=json`,
      { headers: WIKIMEDIA_HEADERS, signal: AbortSignal.timeout(2500) },
    );
    if (!response.ok) return { status: 'failed' };
    const data = await response.json() as {
      entities?: Record<string, { sitelinks?: { enwiki?: { url?: string } } }>;
    };
    const url = data.entities?.[qid]?.sitelinks?.enwiki?.url;
    return url ? { status: 'found', url } : { status: 'none' };
  } catch {
    return { status: 'failed' };
  }
}

/** Wikipedia summary for an artist, via a direct relation if MusicBrainz has one, else Wikidata. */
export async function lookupWikipedia(
  wikipediaUrl: string | null,
  wikidataUrl: string | null,
): Promise<WikipediaLookup> {
  if (wikipediaUrl) return fetchWikipediaSummary(wikipediaUrl);
  if (!wikidataUrl) return { status: 'none' };
  const resolved = await fetchWikipediaUrlFromWikidata(wikidataUrl);
  if (resolved.status !== 'found') return resolved;
  return fetchWikipediaSummary(resolved.url);
}

// Fetch and parse links from a Linktree page
export interface LinktreeResult {
  socialLinks: SocialLink[];
  /** Every Bandcamp link on the page, unfiltered — see pickArtistBandcampUrl. */
  bandcampUrls: string[];
}

export async function fetchLinktreeLinks(linktreeUrl: string): Promise<LinktreeResult> {
  const socialLinks: SocialLink[] = [];
  const seenPlatforms = new Set<SocialPlatform>();
  const bandcampUrls: string[] = [];

  try {
    // The URL comes from MusicBrainz (anyone can edit it) or from scraped markup, so it
    // goes through safeFetch: no internal or private-network targets, on any redirect hop.
    const response = await safeFetch(linktreeUrl, 5000);

    if (!response?.ok) {
      console.log('Linktree fetch failed:', response?.status ?? 'refused');
      return { socialLinks, bandcampUrls };
    }

    const html = await response.text();

    // Linktree uses data-testid="LinkButton" for link buttons
    // The actual URLs are in anchor tags with href attributes
    // Match pattern: <a ... href="https://..." ... data-testid="LinkButton" ...>
    // or: <a ... data-testid="LinkButton" ... href="https://..." ...>
    const linkMatches = html.matchAll(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>/gi);

    for (const match of linkMatches) {
      const url = match[1];
      // Skip Linktree internal links and non-http URLs
      if (!url.startsWith('http') || isOnDomain(url, ['linktr.ee'])) continue;

      if (bandcampSubdomainOf(url)) {
        if (!bandcampUrls.includes(url)) bandcampUrls.push(url);
        continue;
      }

      const socialLink = parseSocialUrl(url);
      if (socialLink && !seenPlatforms.has(socialLink.platform)) {
        seenPlatforms.add(socialLink.platform);
        socialLinks.push(socialLink);
      }
    }

    console.log(`[Linktree] Found ${socialLinks.length} social links from ${linktreeUrl}`);
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Linktree fetch error:', err.message);
  }

  return { socialLinks, bandcampUrls };
}

// Extract Discogs artist ID from URL (e.g., https://www.discogs.com/artist/3840 -> 3840)
export function extractDiscogsArtistId(discogsUrl: string): string | null {
  const match = discogsUrl.match(/\/artist\/(\d+)/);
  return match ? match[1] : null;
}

/** What one Discogs artist API response yields. */
export interface DiscogsArtistData {
  socialLinks: SocialLink[];
  /** The Discogs bio, still in Discogs markup — see cleanDiscogsProfile. */
  profile: string | null;
  /** Discogs didn't answer (non-2xx, network). Not the same as "no profile". */
  failed: boolean;
}

/**
 * One entry of a Discogs artist's `urls`, as a usable address, or null. The field is free text
 * that anyone can edit, so entries arrive as "Facebook - https://www.facebook.com/x/",
 * "Instagram: https://...", or a bare "instagram.com/x". Stored as-is, those became links that a
 * browser reads as relative paths: 16 such rows were on artist pages by 2026-11-13.
 */
export function cleanDiscogsUrl(raw: string): string | null {
  const text = raw.trim();
  const embedded = text.match(/https?:\/\/\S+/i);
  if (embedded) return embedded[0];
  // A bare address: one word with a dot in its host, like "instagram.com/x".
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(text)) return `https://${text}`;
  return null;
}

// Fetch social links and the bio from the Discogs API — one request answers both.
export async function fetchDiscogsArtist(discogsUrl: string): Promise<DiscogsArtistData> {
  const socialLinks: SocialLink[] = [];
  const artistId = extractDiscogsArtistId(discogsUrl);

  if (!artistId) return { socialLinks, profile: null, failed: false };

  try {
    const response = await globalThis.fetch(`https://api.discogs.com/artists/${artistId}`, {
      headers: {
        'User-Agent': 'Unstream/1.0 (https://unstream.stream - ethical music finder)',
      },
    });

    if (!response.ok) {
      console.log('Discogs API failed:', response.status);
      // A 404 is a real answer (the artist was removed); anything else is "didn't answer".
      return { socialLinks, profile: null, failed: response.status !== 404 };
    }

    const data = await response.json() as { urls?: string[]; profile?: string };
    const urls = data.urls || [];

    for (const raw of urls) {
      const url = cleanDiscogsUrl(raw);
      const socialLink = url ? parseSocialUrl(url) : null;
      if (socialLink) {
        socialLinks.push(socialLink);
      }
    }
    return { socialLinks, profile: data.profile?.trim() || null, failed: false };
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Discogs fetch error:', err.message);
    return { socialLinks, profile: null, failed: true };
  }
}

// Result type for official site scraping (includes discovered Linktree URL and music platforms)
export interface OfficialSiteResult {
  socialLinks: SocialLink[];
  linktreeUrl: string | null;
  discoveredPlatforms: DiscoveredPlatformLink[];
  /** Every Bandcamp link on the page, unfiltered — see pickArtistBandcampUrl. */
  bandcampUrls: string[];
}

// Fetch social links from an artist's official website
export async function fetchOfficialSiteSocialLinks(officialUrl: string): Promise<OfficialSiteResult> {
  const socialLinks: SocialLink[] = [];
  const seenPlatforms = new Set<SocialPlatform>();
  const discoveredPlatforms: DiscoveredPlatformLink[] = [];
  const seenDiscoveredPlatforms = new Set<DiscoveredPlatform>();
  let linktreeUrl: string | null = null;
  const bandcampUrls: string[] = [];

  try {
    // The URL comes from MusicBrainz (anyone can edit it) or from scraped markup, so it
    // goes through safeFetch: no internal or private-network targets, on any redirect hop.
    const response = await safeFetch(officialUrl, 5000);

    if (!response?.ok) {
      console.log('Official site fetch failed:', response?.status ?? 'refused');
      return { socialLinks, linktreeUrl, discoveredPlatforms, bandcampUrls };
    }

    const html = await response.text();

    // 1. Parse fediverse:creator meta tag for Mastodon (most reliable method)
    // Matches: <meta property="fediverse:creator" content="@user@server.tld">
    const fediverseMatch = html.match(/<meta\s+[^>]*property=["']fediverse:creator["'][^>]*content=["']([^"']+)["']/i)
      || html.match(/<meta\s+[^>]*content=["']([^"']+)["'][^>]*property=["']fediverse:creator["']/i);
    if (fediverseMatch) {
      const handle = fediverseMatch[1];
      const mastodonUrl = convertMastodonHandleToUrl(handle);
      if (mastodonUrl && !seenPlatforms.has('mastodon')) {
        seenPlatforms.add('mastodon');
        socialLinks.push({ platform: 'mastodon', url: mastodonUrl });
      }
    }

    // 2. Parse rel="me" links (used for Mastodon verification)
    // Matches: <link rel="me" href="https://mastodon.social/@user">
    // Also matches <a rel="me" href="..."> which is common on personal sites
    const relMeMatches = html.matchAll(/<(?:link|a)\s+[^>]*rel=["']me["'][^>]*href=["']([^"']+)["']/gi);
    for (const match of relMeMatches) {
      const url = match[1];
      if (url.startsWith('http') && isMastodonInstance(url.toLowerCase()) && !seenPlatforms.has('mastodon')) {
        seenPlatforms.add('mastodon');
        socialLinks.push({ platform: 'mastodon', url });
        break; // Only need one Mastodon link
      }
    }

    // 3. Extract all href attributes from the page (existing logic, now with expanded platforms)
    const hrefMatches = html.matchAll(/href=["']([^"']+)["']/gi);

    for (const match of hrefMatches) {
      const url = match[1];
      // Skip relative URLs and non-http URLs
      if (!url.startsWith('http')) continue;

      // Check for Linktree URL (only capture first one found)
      if (isOnDomain(url, ['linktr.ee']) && !linktreeUrl) {
        linktreeUrl = url;
        console.log(`[Official Site] Found Linktree: ${linktreeUrl}`);
        continue;
      }

      // Bandcamp links are collected, not trusted: a site links labels and collaborators
      // too, so the caller keeps only an account carrying the artist's name.
      if (bandcampSubdomainOf(url)) {
        if (!bandcampUrls.includes(url)) bandcampUrls.push(url);
        continue;
      }

      // Check for Ampwall artist page
      if (isOnDomain(url, ['ampwall.com']) && !seenDiscoveredPlatforms.has('ampwall')) {
        seenDiscoveredPlatforms.add('ampwall');
        discoveredPlatforms.push({ platform: 'ampwall', url });
        console.log(`[Official Site] Found Ampwall: ${url}`);
        continue;
      }

      // Check for Artcore artist page
      if (isOnDomain(url, ['artcore.com']) && !seenDiscoveredPlatforms.has('artcore')) {
        seenDiscoveredPlatforms.add('artcore');
        discoveredPlatforms.push({ platform: 'artcore', url });
        console.log(`[Official Site] Found Artcore: ${url}`);
        continue;
      }

      // Check for Subvert artist page
      if (isOnDomain(url, ['subvert.fm']) && !seenDiscoveredPlatforms.has('subvert')) {
        seenDiscoveredPlatforms.add('subvert');
        discoveredPlatforms.push({ platform: 'subvert', url });
        console.log(`[Official Site] Found Subvert: ${url}`);
        continue;
      }

      // Audius and Acid Nation artist pages: one path segment, the handle or the artist slug.
      // Anything deeper is a track or release page, which isn't the artist's page.
      if (isOnDomain(url, ['audius.co', 'audius.com']) && isAudiusProfileUrl(url)
        && !seenDiscoveredPlatforms.has('audius')) {
        seenDiscoveredPlatforms.add('audius');
        discoveredPlatforms.push({ platform: 'audius', url });
        console.log(`[Official Site] Found Audius: ${url}`);
        continue;
      }

      if (isOnDomain(url, ['acidnation.com']) && acidNationArtistSlug(url)
        && !seenDiscoveredPlatforms.has('acidnation')) {
        seenDiscoveredPlatforms.add('acidnation');
        discoveredPlatforms.push({ platform: 'acidnation', url });
        console.log(`[Official Site] Found Acid Nation: ${url}`);
        continue;
      }

      const socialLink = parseSocialUrl(url);
      // Only add one link per platform (first one wins)
      if (socialLink && !seenPlatforms.has(socialLink.platform)) {
        seenPlatforms.add(socialLink.platform);
        socialLinks.push(socialLink);
      }
    }
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Official site fetch error:', err.message);
  }

  return { socialLinks, linktreeUrl, discoveredPlatforms, bandcampUrls };
}

// Merge social links from multiple sources, deduplicating by platform
export function mergeSocialLinks(...linkArrays: SocialLink[][]): SocialLink[] {
  const seenPlatforms = new Set<SocialPlatform>();
  const merged: SocialLink[] = [];

  for (const links of linkArrays) {
    for (const link of links) {
      if (!seenPlatforms.has(link.platform)) {
        seenPlatforms.add(link.platform);
        merged.push(link);
      }
    }
  }

  return merged;
}

// Search PeerTube via Sepia Search API for artist video channels
export async function searchPeerTubeChannels(artistName: string): Promise<SocialLink | null> {
  try {
    const searchUrl = `https://sepiasearch.org/api/v1/search/video-channels?search=${encodeURIComponent(artistName)}&count=5`;

    const response = await globalThis.fetch(searchUrl, {
      headers: {
        'User-Agent': 'Unstream/1.0 (https://unstream.stream - ethical music finder)',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      console.log('Sepia Search failed:', response.status);
      return null;
    }

    const data = await response.json() as {
      total: number;
      data: {
        name: string;
        displayName: string;
        host: string;
        url: string;
        videosCount: number;
        ownerAccount?: { name: string; displayName: string };
      }[];
    };

    if (!data.data || data.data.length === 0) return null;

    // Normalize artist name for matching
    const normalizedQuery = artistName.toLowerCase().replace(/[^a-z0-9]/g, '');

    // Find a channel whose displayName or ownerAccount name closely matches the artist
    for (const channel of data.data) {
      // Skip channels with no videos
      if (channel.videosCount === 0) continue;

      const normalizedDisplay = channel.displayName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const normalizedChannelName = channel.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const normalizedOwner = channel.ownerAccount?.displayName?.toLowerCase().replace(/[^a-z0-9]/g, '') || '';
      const normalizedOwnerName = channel.ownerAccount?.name?.toLowerCase().replace(/[^a-z0-9]/g, '') || '';

      const isMatch =
        normalizedDisplay === normalizedQuery ||
        normalizedChannelName === normalizedQuery ||
        normalizedOwner === normalizedQuery ||
        normalizedOwnerName === normalizedQuery ||
        // Allow partial matches where one contains the other (for names like "Lime Bar Videos" matching "Lime Bar")
        (normalizedDisplay.includes(normalizedQuery) && normalizedQuery.length > normalizedDisplay.length * 0.5) ||
        (normalizedQuery.includes(normalizedDisplay) && normalizedDisplay.length > normalizedQuery.length * 0.5);

      if (isMatch) {
        console.log(`[Sepia Search] Found PeerTube channel on ${channel.host} (${channel.videosCount} videos)`);
        return { platform: 'peertube', url: channel.url };
      }
    }

    console.log(`[Sepia Search] No matching PeerTube channel (${data.total} total results)`);
    return null;
  } catch (error: unknown) {
    const err = error as { message?: string };
    console.error('Sepia Search error:', err.message);
    return null;
  }
}

// Parse a raw location string that may be "City, Country" or just "Country".
// Returns an ArtistLocation with city and/or country split out.
export function parseLocationString(raw: string): ArtistLocation {
  const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { city: parts.slice(0, -1).join(', '), country: parts[parts.length - 1] };
  }
  return { country: parts[0] };
}

/**
 * A MusicBrainz `area` / `begin-area` entity, trimmed to the fields we read.
 *
 * `type` is null on most community-entered areas, so it is not a usable discriminator.
 * The ISO code arrays are: `iso-3166-1-codes` means the area *is* a country,
 * `iso-3166-2-codes` means it is a state/province/subdivision. Neither means a city.
 */
export interface MusicBrainzArea {
  name: string;
  type?: string | null;
  'iso-3166-1-codes'?: string[];
  'iso-3166-2-codes'?: string[];
}

function classifyArea(area: MusicBrainzArea): 'country' | 'subdivision' | 'city' {
  if (area['iso-3166-1-codes']?.length || area.type === 'Country') return 'country';
  if (area['iso-3166-2-codes']?.length || area.type === 'Subdivision') return 'subdivision';
  return 'city';
}

/**
 * Build a location from a MusicBrainz artist's `area`, `begin-area` and country code.
 *
 * `area` is the place MusicBrainz says the artist is identified with, and the top-level
 * country code is derived from it. `begin-area` is where they were born or formed. They
 * are two independent places, so the specific slot comes from **one** of them, never a
 * city from one beside a region from the other — the same rule pickLocation applies across
 * sources. Zoë Keating's area is Vermont and her begin-area is Guelph (Ontario, where she
 * was born); splicing them rendered "Guelph, Vermont".
 *
 * So an `area` more specific than a country is used alone. Only when `area` is a country
 * (or absent) may `begin-area` add the specific slot: Foo Fighters are area "United States",
 * begin-area "Seattle". A begin-area subdivision must carry that country's ISO prefix
 * (Citizen's "US-MI"); a begin-area city carries no code, so its country cannot be checked
 * and is taken on trust.
 *
 * Classify by ISO codes, not `type`: Foo Fighters' area is "United States" with `type: null`,
 * which an earlier version filed as a city.
 */
export function parseMusicBrainzArea(
  area: MusicBrainzArea | null | undefined,
  beginArea: MusicBrainzArea | null | undefined,
  topLevelCountryCode?: string,
): ArtistLocation | undefined {
  const current = area?.name ? area : undefined;
  const origin = beginArea?.name ? beginArea : undefined;

  let specific: MusicBrainzArea | undefined;
  let countryArea: MusicBrainzArea | undefined;
  if (current && classifyArea(current) !== 'country') {
    specific = current;
  } else {
    countryArea = current;
    if (origin && classifyArea(origin) === 'country') {
      countryArea ??= origin;
    } else if (origin) {
      const code = countryArea?.['iso-3166-1-codes']?.[0] ?? topLevelCountryCode;
      if (isWithinCountry(origin, code)) specific = origin;
    }
  }

  const countryCode = countryArea?.['iso-3166-1-codes']?.[0] ?? topLevelCountryCode;
  // Most artists' only country signal is the top-level code, with no country area to
  // name it — MusicBrainz files Destroy Boys under area "Sacramento", country "US".
  // Without this the page reads "Sacramento, US".
  const countryName = countryArea?.name ?? countryNameFor(countryCode);

  if (specific) return trimLocation({ city: specific.name, country: countryName, countryCode });
  if (countryName || countryCode) return trimLocation({ country: countryName, countryCode });
  return undefined;
}

// Whether a city or subdivision can sit beside this country. Only a subdivision's ISO
// 3166-2 code ("US-MI") names its country; a city has no code, so it is accepted.
function isWithinCountry(place: MusicBrainzArea, countryCode: string | undefined): boolean {
  const subdivisionCode = place['iso-3166-2-codes']?.[0];
  if (!subdivisionCode || !countryCode) return true;
  return subdivisionCode.toUpperCase().startsWith(`${countryCode.toUpperCase()}-`);
}

// ISO 3166-1 alpha-2 -> English country name. Intl is in both runtimes we deploy to, so
// this needs no table of its own; an unrecognised code just stays a code.
let regionNames: Intl.DisplayNames | undefined;
function countryNameFor(code: string | undefined): string | undefined {
  if (!code) return undefined;
  try {
    regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' });
    const name = regionNames.of(code.toUpperCase());
    return name === code.toUpperCase() ? undefined : name;
  } catch {
    return undefined;
  }
}

function trimLocation(location: ArtistLocation): ArtistLocation {
  return {
    ...(location.city ? { city: location.city } : {}),
    ...(location.country ? { country: location.country } : {}),
    ...(location.countryCode ? { countryCode: location.countryCode } : {}),
  };
}

/**
 * Choose one source's location outright.
 *
 * Locations are never assembled field by field across sources. MusicBrainz says Foo
 * Fighters formed in Seattle; their Bandcamp page says "California". Filling the empty
 * country slot from the second source produced "Seattle, California", a place that does
 * not exist. Each source is internally consistent; the combination of two is not.
 *
 * Selection is by *precision tier*, then by argument order within a tier: the first source
 * naming a city wins, else the first naming a country, else the first that answered at all.
 * So callers pass sources most-trusted first — a country-only answer from a trusted source
 * still loses to a city from a less trusted one, which is what keeps an artist who is only
 * on Bandcamp from collapsing to a bare country.
 */
export function pickLocation(...sources: (ArtistLocation | null | undefined)[]): ArtistLocation | undefined {
  const answered = sources.filter((s): s is ArtistLocation => !!s && !!(s.city || s.country || s.countryCode));
  return answered.find(s => s.city) ?? answered.find(s => s.country) ?? answered[0];
}

/**
 * Whether a Bandcamp subdomain still hosts an account.
 *
 * `unknown` is a first-class answer, not a synonym for `live`. Callers must not
 * treat it as either verdict — see the tri-state rule in CLAUDE.md.
 */
export type BandcampSubdomainStatus = 'live' | 'dead' | 'unknown';

/** Retired subdomains stay retired; a live one rarely vanishes. Both are safe to hold for a week. */
const SUBDOMAIN_STATUS_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Check whether a Bandcamp artist URL still resolves to a real account.
 *
 * A retired subdomain does not 404 — it answers `303` with
 * `Location: https://bandcamp.com/signup?new_domain=<slug>`, so an unchecked link
 * drops the fan on a signup form. MusicBrainz relations outlive the accounts they
 * point at, which is exactly how the Honeycrush report happened: MB still lists
 * `honeyyycrush.bandcamp.com`, retired some time ago.
 *
 * Only that one redirect counts as `dead`. A 200, any other redirect, a non-2xx, a
 * timeout or a network error all return `live`/`unknown` and leave the link alone —
 * a Bandcamp outage must degrade to "show the link anyway", never to stripping good
 * links off every result.
 *
 * One HEAD, no body: measured at ~200ms for a dead subdomain and ~300-450ms for a live
 * one. Verdicts are cached per URL (not per query) because this is a property of the
 * subdomain; `unknown` is deliberately never cached.
 */
export async function checkBandcampSubdomain(
  bandcampUrl: string,
  timeoutMs = 2500,
): Promise<BandcampSubdomainStatus> {
  if (!isUrlHostnameAllowed(bandcampUrl)) return 'unknown';
  // The address comes from MusicBrainz or a scraped page, and the allowlist alone would also
  // pass any host with a `faircamp` label. This asks one question about a Bandcamp subdomain, so
  // nothing else is requested at all.
  if (!bandcampSubdomainOf(bandcampUrl)) return 'unknown';

  const key = `bandcamp-subdomain:${bandcampUrl.replace(/\/+$/, '').toLowerCase()}`;
  const { data } = await cacheGetOrFetch<BandcampSubdomainStatus>(
    key,
    async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await globalThis.fetch(bandcampUrl, {
          method: 'HEAD',
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'User-Agent': 'Unstream/1.0 (+https://unstream.stream)' },
        });
        const location = response.headers.get('location') ?? '';
        // The one signal that means "this account is gone".
        if (location.startsWith('https://bandcamp.com/signup')) return 'dead';
        // A 2xx, or a redirect to anywhere else on Bandcamp, means the account is there.
        if (response.ok) return 'live';
        if (response.status >= 300 && response.status < 400) return 'live';
        // 429, 5xx, bot challenge: Bandcamp did not answer the question we asked.
        return 'unknown';
      } catch {
        // Timeout or network error. We did not find out.
        return 'unknown';
      } finally {
        clearTimeout(timeout);
      }
    },
    SUBDOMAIN_STATUS_TTL_SECONDS,
    status => status !== 'unknown',
  );

  return data;
}

/** What a Bandcamp artist page yields beyond its links. */
export interface BandcampPageData {
  location: ArtistLocation | null;
  /** The artist's sidebar bio, raw text; '' when the page shows none. */
  bio: string;
  /** The artist's photo (og:image), or null when the page shows none. */
  imageUrl: string | null;
}

// Fetch location, bio and photo from a Bandcamp artist's /music page — one request.
// Validated against the SSRF allowlist as defense-in-depth.
// Default cap of 2.5s: this is one page fetch, measured at ~670ms, and it sits on a
// sequential path inside a function with a 10s ceiling.
//
// /music, not the URL as given: an account's bare address can redirect to its newest release,
// whose og:image is that release's cover art (paracosm.bandcamp.com → /album/--2), while /music
// always carries the artist's own photo. The subdomain probe reads /music for the same reason.
export async function fetchBandcampPage(bandcampUrl: string, timeoutMs = 2500): Promise<BandcampPageData | null> {
  if (!isUrlHostnameAllowed(bandcampUrl)) return null;
  try {
    // safeFetch, not fetch: the address is whatever MusicBrainz lists as the artist's Bandcamp
    // (anyone can edit that), and a Bandcamp Pro account redirects to a custom domain its owner
    // points wherever they like. A plain fetch followed that redirect unchecked; this validates
    // every hop and refuses one that resolves to a private address.
    const response = await safeFetch(`${new URL(bandcampUrl).origin}/music`, timeoutMs);
    if (!response || !response.ok) return null;
    const html = await response.text();
    const bio = parseBandcampBio(html);
    const imageUrl = parseBandcampImage(html);

    // Iterate all JSON-LD blocks; find the MusicGroup entry which carries the artist location
    const jsonLdPattern = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
    let jsonLdMatch: RegExpExecArray | null;
    while ((jsonLdMatch = jsonLdPattern.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(jsonLdMatch[1]);
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        for (const entry of entries) {
          if (entry?.['@type'] === 'MusicGroup') {
            const raw = entry?.foundingLocation?.name || entry?.location?.name;
            if (raw) return { location: parseLocationString(raw), bio, imageUrl };
          }
        }
      } catch { /* skip malformed blocks */ }
    }

    // Fall back to location element in artist header (Bandcamp uses <p class="location ...">)
    const locationMatch = html.match(/<(?:p|div|span)[^>]+class="[^"]*\blocation\b[^"]*"[^>]*>([^<]+)<\/(?:p|div|span)>/);
    if (locationMatch) return { location: parseLocationString(locationMatch[1].trim()), bio, imageUrl };

    return { location: null, bio, imageUrl };
  } catch {
    return null;
  }
}

// Spike: fetch artist location from Mirlo REST API.
// Constructs URL internally from artist slug — no user input involved.
export async function fetchMirloLocation(artistSlug: string, timeoutMs = 4000): Promise<ArtistLocation | null> {
  if (!artistSlug) return null;
  try {
    // Must be the by-slug endpoint. The list form (`/v1/artists?urlSlug=…`) silently
    // IGNORES the filter and returns the first page of all artists, so reading
    // results[0] handed every artist on the site the same location — "Holyoke, MA",
    // whoever happens to be first. This endpoint 404s when the artist isn't on Mirlo.
    const apiUrl = `https://api.mirlo.space/v1/artists/${encodeURIComponent(artistSlug)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const response = await globalThis.fetch(apiUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Unstream/1.0 (https://unstream.stream)' },
    });
    clearTimeout(timeout);
    if (!response.ok) return null;
    const data = await response.json() as { result?: { urlSlug?: string; location?: string } };
    // Belt and braces: only trust the location if the slug really came back to us.
    if (!data.result || data.result.urlSlug !== artistSlug) return null;
    const raw = data.result.location;
    if (raw) return parseLocationString(raw);
    return null;
  } catch {
    return null;
  }
}

// Fallback enrichment when MusicBrainz has no match: look up location via Bandcamp and Mirlo.
// Both run in parallel with a 3s cap, so this adds at most ~3s to Phase 2 — the Bandcamp
// side used to be two sequential requests, but the probe now reads location out of the
// /music page it already fetched.
export async function enrichLocationFallback(query: string): Promise<ArtistLocation | undefined> {
  const mirloSlug = query.toLowerCase().replace(/\s+/g, '');
  const FALLBACK_TIMEOUT = 3000;

  const [bandcampMatch, mirloLocation] = await Promise.all([
    findBandcampArtist(query, FALLBACK_TIMEOUT),
    fetchMirloLocation(mirloSlug, FALLBACK_TIMEOUT),
  ]);

  const bandcampLocation = bandcampMatch?.location
    ? parseLocationString(bandcampMatch.location)
    : null;

  return pickLocation(bandcampLocation, mirloLocation);
}
