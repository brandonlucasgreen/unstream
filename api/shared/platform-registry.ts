/**
 * Shared platform registry — single source of truth for platform metadata.
 *
 * Used by:
 * - apps/web/src/services/sources.ts (client-side source config)
 * - api/edge/*.ts (SSR/SEO edge functions)
 *
 * When adding or updating a platform, edit ONLY this file.
 * Then run: grep -r "PLATFORM_INFO" api/edge/ apps/web/src/ to find stale copies.
 */

export interface PlatformMeta {
  name: string;
  color: string;
  icon: string;
  category: string;
  /**
   * Which artist-page section (UNS-221, api/shared/page-sections.ts) a claimed artist's link
   * in this platform renders in. Absent = `marketplaces` — the catch-all that keeps library,
   * decentralized and custom "other" links on the page through any recategorisation gap.
   * Only patronage / official / social differ from the default.
   */
  sectionCategory?: 'patronage' | 'official' | 'social';
  payoutPercent?: string;
  searchOnly?: boolean;
  homepageUrl?: string;
  aiPolicy?: 'formal' | 'discouraged';
  aiPolicyUrl?: string;
  /**
   * The platform sells downloads and nothing physical.
   *
   * Read by `releaseTypeLabel` to say "Digital" about a release whose *kind* (album/EP/single)
   * the upstream never told us — which is the normal case on exactly these platforms, since none
   * of them expose a type field. Absent means "not established", not "sells physical": Bandcamp
   * and Discogs are deliberately unflagged because they genuinely sell vinyl, cassettes and CDs,
   * and so is anything we haven't verified. An unflagged platform simply produces no label, which
   * is the honest outcome — this field exists to state a fact about a shop, so a guess here would
   * put a wrong claim about a physical product on a release page.
   */
  digitalOnly?: true;
}

export const PLATFORMS: Record<string, PlatformMeta> = {
  // Marketplaces
  bandcamp: {
    name: 'Bandcamp',
    color: '#1da0c3',
    icon: '🎵',
    category: 'marketplace',
    payoutPercent: '80-85%',
    searchOnly: true,
    homepageUrl: 'https://bandcamp.com',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://blog.bandcamp.com/2026/01/13/keeping-bandcamp-human/',
  },
  mirlo: {
    name: 'Mirlo',
    color: '#BE3455',
    icon: '🐦‍⬛',
    category: 'marketplace',
    payoutPercent: '86-90%',
    // Verified live 2026-08-05: every trackGroup is a download. Artists can link a merch store
    // (`merchStoreURL`), but that is off-platform and never a release row.
    digitalOnly: true,
    homepageUrl: 'https://mirlo.space',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://mirlo.space/pages/content-policy',
  },
  ampwall: {
    name: 'Ampwall',
    color: '#1E1E24',
    icon: '🔊',
    category: 'marketplace',
    payoutPercent: '92-95%',
    searchOnly: true,
    homepageUrl: 'https://ampwall.com',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://ampwall.com/content-policy',
  },
  subvert: {
    name: 'Subvert',
    color: '#D9DBDD',
    icon: '🌐',
    category: 'marketplace',
    payoutPercent: '97%',
    searchOnly: true,
    homepageUrl: 'https://www.subvert.fm',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://www.subvert.fm/pages/ai-policy',
  },
  qobuz: {
    name: 'Qobuz',
    color: '#0070f3',
    icon: '💿',
    category: 'marketplace',
    payoutPercent: '~70%',
    homepageUrl: 'https://www.qobuz.com',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://community.qobuz.com/ai-charter',
  },
  beatport: {
    name: 'Beatport',
    color: '#01FF95',
    icon: '🎛️',
    category: 'marketplace',
    payoutPercent: '55-70%',
    homepageUrl: 'https://www.beatport.com',
    // Formal ban on fully/majority AI-generated tracks (Aug 2026): withheld at ingestion,
    // rights holders notified. AI-assisted tracks (mixing/mastering/stem separation) are
    // still allowed but tagged as such. Detection via Beatdapp.
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://support.beatport.com/hc/en-us/articles/52381231418004-Beatport-s-Stance-on-Artificial-Intelligence',
  },
  even: {
    name: 'EVEN',
    color: '#000000',
    icon: '🎤',
    category: 'marketplace',
    payoutPercent: '~80%',
    homepageUrl: 'https://even.biz',
  },
  audius: {
    name: 'Audius',
    color: '#CC0FE0',
    icon: '🎶',
    category: 'marketplace',
    // Sales only: "the network takes a 10% fee while the remaining 90% ... is available to
    // withdraw instantly" (https://help.audius.co/product/costs-and-fees, 2026-04-30). Streaming
    // pays in AUDIO token rewards and USDC tips, which have no percentage to state.
    payoutPercent: '~90%',
    // Sells downloads and stream access; nothing physical.
    digitalOnly: true,
    homepageUrl: 'https://audius.co',
    // No aiPolicy, on purpose (Brandon, 2026-12-12): Audius's terms don't mention AI, and it
    // removed its AI-attribution label on 2025-10-27. Absent means "no formal policy", which is
    // true; docs/specs/audius-acid-nation-integration-spec.md has the research.
  },
  acidnation: {
    name: 'Acid Nation',
    color: '#B8F000',
    icon: '🧪',
    category: 'marketplace',
    // "You also keep 100% of revenue from digital downloads, vinyl, and merchandise sales"
    // (help article 72, 2025-06-08). Sales only: the $0.01/stream rate needs the artist's paid
    // plan, so it lives in the description in sources.ts rather than here.
    payoutPercent: '100%',
    // No digitalOnly: Acid Nation presses and ships vinyl.
    homepageUrl: 'https://acidnation.com',
    // A help-center FAQ answer, not a standalone policy page, but explicit, public and dated:
    // "Your content is never used to train AI models" (Brandon accepted it as formal, 2026-12-12).
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://hello.acidnation.support/article/72-terms-conditions-of-publishing-music-on-acid-nation',
  },
  jamcoop: {
    name: 'Jam.coop',
    color: '#D97706',
    icon: '🎸',
    category: 'marketplace',
    // A range, not a flat 85%: the co-op takes 15% "minimum 20p" per sale
    // (https://jam.coop/docs/about). The 20p floor is what bites on cheap releases —
    // on a £1.00 sale the fee is 20p (20%), not 15p — and plenty of Jam.coop releases
    // sell for £0.75–£3.00, so the effective payout at the low end is under 85%.
    payoutPercent: '82-85%',
    // Every album page states "Digital download. MP3 and FLAC"; there is no physical stock,
    // which is also why `ingestJamcoopAlbumPage` types every offer 'digital'.
    digitalOnly: true,
    homepageUrl: 'https://jam.coop',
  },
  discogs: {
    name: 'Discogs',
    color: '#333333',
    icon: '💿',
    category: 'marketplace',
    homepageUrl: 'https://www.discogs.com',
  },

  // Marketplace (UNS-222: bandwagon is a buy-music storefront, not self-hosted/decentralized)
  bandwagon: {
    name: 'Bandwagon',
    color: '#8b5cf6',
    icon: '🚐',
    category: 'marketplace',
    homepageUrl: 'https://bandwagon.fm',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://bandwagon.fm/acceptable-use',
  },
  // The artist's own shop for records and merch (<shop>.bigcartel.com). Big Cartel charges a
  // monthly plan rather than a cut of each sale, but its pricing page doesn't say so outright,
  // so no payout figure. A profile link only: there's no search.
  bigcartel: {
    name: 'Big Cartel',
    color: '#222222',
    icon: '🛒',
    category: 'marketplace',
    homepageUrl: 'https://www.bigcartel.com',
  },
  faircamp: {
    name: 'Faircamp',
    color: '#22c55e',
    icon: '⛺️',
    // The artist's self-hosted page IS their official page (UNS-221) — the same role
    // officialsite plays for a hosted site.
    category: 'official',
    sectionCategory: 'official',
    payoutPercent: '90-97%',
    // A static-site generator for selling downloads. No cart, no stock, no shipping.
    digitalOnly: true,
    homepageUrl: 'https://simonrepp.com/faircamp',
  },

  // Patronage
  patreon: {
    name: 'Patreon',
    color: '#ff424d',
    icon: '🎨',
    category: 'patronage',
    sectionCategory: 'patronage',
    payoutPercent: '86-90%',
    homepageUrl: 'https://www.patreon.com',
  },
  buymeacoffee: {
    name: 'Buy Me a Coffee',
    color: '#ffdd00',
    icon: '☕',
    category: 'patronage',
    sectionCategory: 'patronage',
    payoutPercent: '~92%',
    searchOnly: true,
    homepageUrl: 'https://buymeacoffee.com',
  },
  kofi: {
    name: 'Ko-fi',
    color: '#29abe0',
    icon: '🍵',
    category: 'patronage',
    sectionCategory: 'patronage',
    payoutPercent: '92-97%',
    searchOnly: true,
    homepageUrl: 'https://ko-fi.com',
    aiPolicy: 'formal',
    aiPolicyUrl: 'https://help.ko-fi.com/hc/en-us/articles/19789627403293-Ko-fi-s-stance-on-AI',
  },
  liberapay: {
    name: 'Liberapay',
    color: '#F6C915',
    icon: '🤝',
    category: 'patronage',
    sectionCategory: 'patronage',
    // Liberapay takes no cut; only the card processor's fee comes off, which Liberapay puts at
    // ~3% on average for Stripe (https://liberapay.com/about/faq).
    payoutPercent: '~97%',
    homepageUrl: 'https://liberapay.com',
  },
  // Profile-link-only patronage options: artists paste their own payment links on the edit page
  // (UNS-217). No payout figure — personal payments carry no platform fee, and neither company
  // publishes an artist share, so `payoutPercent` stays absent rather than guessed.
  venmo: {
    name: 'Venmo',
    color: '#3D95CE',
    icon: '💵',
    category: 'patronage',
    sectionCategory: 'patronage',
    homepageUrl: 'https://venmo.com',
  },
  paypal: {
    name: 'PayPal',
    color: '#0070BA',
    icon: '🅿️',
    category: 'patronage',
    sectionCategory: 'patronage',
    homepageUrl: 'https://www.paypal.com',
  },
  cashapp: {
    name: 'Cash App',
    color: '#00C244',
    icon: '💲',
    category: 'patronage',
    sectionCategory: 'patronage',
    homepageUrl: 'https://cash.app',
  },
  // Steady (Germany) and Tipeee (France): membership and tip platforms with no public search,
  // so they're profile links too. No payout figure yet. Steady's own pricing page says 10% plus
  // a variable payment-provider fee, so there's no single number to show; Tipeee's help centre
  // refuses non-browser requests and third-party sources disagree (5% vs 8%).
  steady: {
    name: 'Steady',
    color: '#954FCF',
    icon: '💜',
    category: 'patronage',
    sectionCategory: 'patronage',
    homepageUrl: 'https://steady.page',
  },
  tipeee: {
    name: 'Tipeee',
    color: '#D84556',
    icon: '🎁',
    category: 'patronage',
    sectionCategory: 'patronage',
    homepageUrl: 'https://tipeee.com',
  },

  // Library
  hoopla: {
    name: 'Hoopla',
    color: '#9333ea',
    icon: '🎧',
    category: 'library',
    homepageUrl: 'https://www.hoopladigital.com',
  },
  freegal: {
    name: 'Freegal',
    color: '#e91e63',
    icon: '🎵',
    category: 'library',
    homepageUrl: 'https://www.freegalmusic.com',
  },

  // Official
  officialsite: {
    name: 'Official Site',
    color: '#71717a',
    icon: '⭐',
    category: 'official',
    sectionCategory: 'official',
    homepageUrl: '',
  },
  wikipedia: {
    name: 'Wikipedia',
    color: '#636466',
    icon: '📖',
    category: 'official',
    sectionCategory: 'official',
    homepageUrl: 'https://en.wikipedia.org',
  },

  // Social
  instagram: {
    name: 'Instagram',
    color: '#E4405F',
    icon: 'instagram',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://www.instagram.com',
  },
  facebook: {
    name: 'Facebook',
    color: '#1877F2',
    icon: 'facebook',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://www.facebook.com',
  },
  tiktok: {
    name: 'TikTok',
    color: '#E0E0E0',
    icon: 'tiktok',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://www.tiktok.com',
  },
  youtube: {
    name: 'YouTube',
    color: '#FF0000',
    icon: 'youtube',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://www.youtube.com',
  },
  threads: {
    name: 'Threads',
    color: '#E0E0E0',
    icon: 'threads',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://www.threads.net',
  },
  bluesky: {
    name: 'Bluesky',
    color: '#0085FF',
    icon: 'bluesky',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://bsky.app',
  },
  mastodon: {
    name: 'Mastodon',
    color: '#6364FF',
    icon: 'mastodon',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://mastodon.social',
  },
  peertube: {
    name: 'PeerTube',
    color: '#F1680D',
    icon: 'peertube',
    category: 'social',
    sectionCategory: 'social',
    homepageUrl: 'https://joinpeertube.org',
  },
  newsletter: {
    name: 'Newsletter',
    color: '#666',
    icon: '📧',
    // The artist's own mailings are an official channel, not social (UNS-221).
    category: 'official',
    sectionCategory: 'official',
    homepageUrl: '',
  },

  // Legacy/edge-only platforms (appear in MusicBrainz enrichment but not main search)
  funkwhale: {
    name: 'Funkwhale',
    color: '#0084c7',
    icon: '🐋',
    category: 'decentralized',
  },
  internetarchive: {
    name: 'Internet Archive',
    color: '#428bca',
    icon: '🏛️',
    category: 'library',
  },
};

/** Category display order and labels */
export const CATEGORY_ORDER: { key: string; name: string; description: string }[] = [
  { key: 'marketplace', name: 'Music Marketplaces', description: 'Buy music directly from artists' },
  { key: 'patronage', name: 'Patronage Platforms', description: 'Support artists directly' },
  { key: 'decentralized', name: 'Self-hosted & Decentralized', description: 'ActivityPub and self-hosted platforms' },
  { key: 'library', name: 'Library Services', description: 'Access through your local library' },
  // UNS-226: the homepage renders this category as one combined section, so its display
  // copy lives in BOTH registries (web sources.ts mirrors this — keep the two in sync).
  { key: 'official', name: 'Official & Self-Hosted', description: 'Artist websites and self-hosted pages' },
  { key: 'social', name: 'Social', description: 'Artist social media profiles' },
];