// Shared constants for the Unstream extension.
// PAYOUT_PERCENTAGES must match api/shared/platform-registry.ts.
// Run `npm run sync:bandcamp-dates` after updating Bandcamp Friday dates in the web app.

// Where a release alert is allowed to send someone. Guards both the popup's link and the
// notification click, so an alert can never open an arbitrary URL. Links inside
// a buying guide are not held to this list: see `isGuideUrl` in release-guide.js.
//
// `unstream.stream` is first because it is now the *usual* destination, not an exception: a
// catalogued release's `releaseUrl` is our own release page, so a fan lands on the payout
// comparison rather than one shop. Leaving it out meant every catalog-backed alert had a Listen
// button and a notification that silently did nothing when clicked.
export const ALLOWED_RELEASE_DOMAINS = [
  'unstream.stream',
  'bandcamp.com',
  'mirlo.space',
  'qobuz.com',
  'ampwall.com',
  'faircamp.eu',
  'creativecommons.org', // the license link in a release's guide
];

export const SOURCE_CONFIG = {
  bandcamp: { icon: '🎵', name: 'Bandcamp' },
  qobuz: { icon: '💿', name: 'Qobuz' },
  jamcoop: { icon: '🎸', name: 'Jam.coop' },
  officialsite: { icon: '🌐', name: 'Official Site' },
  discogs: { icon: '💿', name: 'Discogs' },
  mirlo: { icon: '🐦‍⬛', name: 'Mirlo' },
  faircamp: { icon: '⛺️', name: 'Faircamp' },
  bandwagon: { icon: '🚐', name: 'Bandwagon' },
  patreon: { icon: '🎨', name: 'Patreon' },
  kofi: { icon: '☕', name: 'Ko-fi' },
  buymeacoffee: { icon: '☕', name: 'Buy Me a Coffee' },
  liberapay: { icon: '🤝', name: 'Liberapay' },
  venmo: { icon: '💵', name: 'Venmo' },
  paypal: { icon: '🅿️', name: 'PayPal' },
  cashapp: { icon: '💲', name: 'Cash App' },
  steady: { icon: '💜', name: 'Steady' },
  tipeee: { icon: '🎁', name: 'Tipeee' },
  bigcartel: { icon: '🛒', name: 'Big Cartel' },
  ampwall: { icon: '🔊', name: 'Ampwall' },
  subvert: { icon: '🌐', name: 'Subvert' },
  beatport: { icon: '🎛️', name: 'Beatport' },
  even: { icon: '🎤', name: 'EVEN' },
  audius: { icon: '🎶', name: 'Audius' },
  acidnation: { icon: '🧪', name: 'Acid Nation' },
  hoopla: { icon: '🎧', name: 'Hoopla' },
  freegal: { icon: '🎵', name: 'Freegal' },
};

// Must match payoutPercent in api/shared/platform-registry.ts, the source of truth
// (apps/web/tests/unit/platform-registry-copies.test.ts checks every registry payout is here).
export const PAYOUT_PERCENTAGES = {
  bandcamp: '80-85%',
  mirlo: '86-90%',
  ampwall: '92-95%',
  subvert: '97%',
  faircamp: '90-97%',
  patreon: '86-90%',
  buymeacoffee: '~92%',
  kofi: '92-97%',
  liberapay: '~97%',
  qobuz: '~70%',
  beatport: '55-70%',
  even: '~80%',
  audius: '~90%',
  acidnation: '100%',
  // Range, not a flat 85%: 15% fee with a 20p minimum (https://jam.coop/docs/about),
  // so cheap releases pay out less. See api/shared/platform-registry.ts.
  jamcoop: '82-85%',
};
