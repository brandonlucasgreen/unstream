import { withSentry } from '../lib/sentry';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { isDirectLink, readAllPages } from './db';
import { cacheGetOrFetch } from './cache';
import { PLATFORMS } from '../shared/platform-registry';
import { endpoint, type PlainResult } from './http/endpoint';
import { ARTIST_DIRECTORY_CACHE_TAG, ARTIST_DIRECTORY_CLAIMED_KEY } from './purge-cache';

/**
 * Platforms where a fan's money reaches the artist, derived from the registry rather than listed
 * here so a new platform is covered by adding it there. `library` (Hoopla, Freegal), `official`
 * and `social` are excluded: they are places to hear or read about an artist, not to buy from.
 */
const BUYABLE_PLATFORMS = new Set(
  Object.entries(PLATFORMS)
    .filter(([, meta]) => ['marketplace', 'decentralized', 'patronage'].includes(meta.category))
    .map(([id]) => id)
);

interface KnownArtistRow {
  slug: string;
  name: string;
  image_url: string | null;
  died_on?: string | null;
  artist_links: { platform: string; url: string }[] | null;
}

// Tried in order. The second drops `died_on`: migration 20260804130000 adds that column, and a push
// to main deploys the Netlify functions and runs supabase-migrate concurrently — they are not
// ordered, so there is a window where this function is live and the column is not. Falling back
// leaves the index briefly unfiltered rather than 500ing. Delete the second entry once the column
// has shipped.
const KNOWN_SELECTS = [
  'slug, name, image_url, died_on, artist_links(platform, url)',
  'slug, name, image_url, artist_links(platform, url)',
];

/** Every verified artist with its links, or null if even the fallback select failed. */
async function readVerifiedArtists(supabase: SupabaseClient): Promise<KnownArtistRow[] | null> {
  for (const columns of KNOWN_SELECTS) {
    const result = await readAllPages<KnownArtistRow>(
      (from, to) =>
        supabase
          .from('artists')
          .select(columns)
          .eq('match_confidence', 'verified')
          .range(from, to),
      'verified artists'
    );
    if (result.ok) return result.rows;
  }
  return null;
}

interface DirectoryArtist {
  slug: string;
  name: string;
  imageUrl: string | null;
}

interface ClaimedProfileRow {
  custom_image_url: string | null;
  artists: { slug: string; name: string; image_url: string | null } | null;
}

/**
 * Every claimed (verified-profile) artist, in one embedded read rather than profiles first and
 * then their artists by id: that was two database round trips in a row on every uncached visit.
 * Null when the read failed, which is never the same as "nobody has claimed a page".
 */
async function readClaimedArtists(supabase: SupabaseClient): Promise<DirectoryArtist[] | null> {
  const result = await readAllPages<ClaimedProfileRow>(
    (from, to) =>
      supabase
        .from('artist_profiles')
        .select('custom_image_url, artists!inner(slug, name, image_url)')
        .not('verified_at', 'is', null)
        .range(from, to),
    'claimed artist profiles'
  );
  if (!result.ok) return null;

  return result.rows
    .filter(row => row.artists)
    .map(row => ({
      slug: row.artists!.slug,
      name: row.artists!.name,
      imageUrl: row.custom_image_url || row.artists!.image_url || null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Browsers keep an answer five minutes. The CDN keeps it an hour, in Netlify's durable cache
 * (one copy shared by every region, instead of one per region: at our traffic most visits used
 * to land on a region with nothing cached and wait 1-1.5s for the database), and serves a stale
 * copy instantly for a day while one background request refreshes it. The writes that change
 * the claimed list purge the tag (invalidateArtistDirectory in purge-cache.ts); the known list
 * tolerates the hour, as its Redis entry already does.
 *
 * `durable` is a Netlify directive, so this one is the Netlify-specific header; the edge
 * functions' plain `CDN-Cache-Control` doesn't need it.
 */
const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=300',
  'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=3600, stale-while-revalidate=86400',
  'Cache-Tag': ARTIST_DIRECTORY_CACHE_TAG,
};

/** The aliases list is read once a week by an Action: the old five-minute window is plenty. */
const ALIAS_CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=300, s-maxage=300',
};

/**
 * The artist directory for one scope: claimed (the default), `known`, or `aliases`. The endpoint
 * below is this behind its rate limit; the MCP tool `browse_artists` (api/lib/tools/) calls it
 * directly, behind its own, and reads the same Redis entries.
 */
export async function artistDirectory(scope: string | undefined): Promise<PlainResult> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return { status: 500, body: { error: 'Server configuration error' } };
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  // scope=known lists unclaimed-but-verified artists — the pre-generated
  // /artist/ pages backfilled from data/artists-manifest.json (#384/#385).
  // match_confidence is a single, mutually-exclusive column, so this needs
  // no join against artist_profiles the way the claimed path below does.
  //
  // Paged, not a bare .select(): 958 verified artists as of 2026-08-04, and at 1,000 PostgREST
  // starts dropping the rest silently — no error, just a shorter index than the real one.
  //
  // Two groups are then filtered out rather than deleted, because the /artist/ pages behind them
  // are accurate and worth keeping — it is only this index that would misrepresent them. The page
  // promises "artists you know have music available for direct purchase", so it must list only
  // artists that claim is true of:
  //
  //   * artists with no buyable link — 3 had nothing but Instagram and a search placeholder, so
  //     the index was overclaiming outright;
  //   * artists who have died — 107 of them, whose estates do still sell the music, but who the
  //     surrounding copy addresses as though they were here to be supported.
  // scope=aliases maps retired slugs (accent re-slugs, merges) to the artist's current slug.
  // Public on purpose: every alias is already a working redirect, so this says nothing a visitor
  // can't learn by following one. It exists so the weekly social-posts Action can post canonical
  // URLs without holding the service key (`artist_slug_aliases` is server-only under RLS).
  // Read once a week, so no Redis entry: the CDN window above is plenty.
  if (scope === 'aliases') {
    const result = await readAllPages<{ alias: string; artists: { slug: string } | null }>(
      (from, to) =>
        supabase
          .from('artist_slug_aliases')
          .select('alias, artists!inner(slug)')
          .range(from, to),
      'artist slug aliases'
    );
    if (!result.ok) {
      return { status: 500, body: { error: 'Failed to fetch aliases' } };
    }
    const aliases = result.rows
      .filter(row => row.alias && row.artists?.slug)
      .map(row => ({ alias: row.alias, slug: row.artists!.slug }));
    return { status: 200, body: { aliases }, headers: ALIAS_CACHE_HEADERS };
  }

  if (scope === 'known') {
    // Redis-cached: this is the single largest-volume read in the codebase — every verified
    // artist WITH their links embedded, ~3 paged requests of 1,000 rows each — behind only a
    // 5-minute CDN window on a crawlable page. The index changes when an artist gains a
    // buyable link or a page is verified, both of which tolerate an hour of lag. A failed
    // read is never cached (the null check below 500s instead, and 5xx isn't CDN-cached
    // either — same reasoning as the claimed path).
    const { data: artists } = await cacheGetOrFetch(
      'artist-directory:known',
      async () => {
        const rows = await readVerifiedArtists(supabase);
        if (!rows) return null;
        return rows
          .filter(a => !a.died_on)
          .filter(a =>
            (a.artist_links || []).some(l => BUYABLE_PLATFORMS.has(l.platform) && isDirectLink(l.url))
          )
          .map(a => ({ slug: a.slug, name: a.name, imageUrl: a.image_url || null }))
          .sort((a, b) => a.name.localeCompare(b.name));
      },
      3600,
      result => result !== null
    );

    if (!artists) {
      return { status: 500, body: { error: 'Failed to fetch artists' } };
    }

    return { status: 200, body: { artists }, headers: CACHE_HEADERS };
  }

  // The default scope: claimed artists, behind /artists. Redis-cached for the same reasons as the
  // known list, and cleared by every write that changes it (invalidateArtistDirectory), so the
  // hour is only a ceiling. A failed read is never cached: it answers 500, which neither Redis
  // nor the CDN keeps, and ArtistIndexPage retries it. It used to answer 200 with an empty list,
  // which pinned a blank directory long after the error cleared.
  const { data: artists } = await cacheGetOrFetch(
    ARTIST_DIRECTORY_CLAIMED_KEY,
    () => readClaimedArtists(supabase),
    3600,
    result => result !== null
  );

  if (!artists) {
    return { status: 500, body: { error: 'Failed to fetch artists' } };
  }

  return { status: 200, body: { artists }, headers: CACHE_HEADERS };
}

export const handler = withSentry(endpoint({
  cors: 'none',
  methods: ['GET'],
  auth: 'none',
  // Its answers are CDN-cached for five minutes, but by URL, and a made-up query parameter is a
  // new URL: without a limit every such request was several unbounded database reads.
  rateLimit: 'lenient',
  jsonBody: false,
}, async ({ query }) => artistDirectory(query.scope)));
