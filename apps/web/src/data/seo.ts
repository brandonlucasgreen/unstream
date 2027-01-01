/**
 * Every page's title and description, and the one template that formats them.
 *
 * Three readers use this file, so a page's title is written once:
 *
 * - the build (`apps/web/page-shells.ts`), which writes a copy of `index.html` per page with that
 *   page's title, description and canonical URL in the raw HTML. Before it, every URL served the
 *   homepage's 85-character title to anything that doesn't run JavaScript — link previews, most
 *   SEO crawlers, and the first pass of Google's — so 25 pages read as one duplicated page;
 * - `RouteOrientation`, which applies the same title and description on an in-app navigation;
 * - pages that know something more specific once data loads (an artist's name), which format it
 *   with `pageTitle()` so the shape stays the same.
 *
 * The shape: `{what this page is} | Unstream`, under 60 characters so a search result shows all
 * of it. The page comes first because a tab or a result is read left to right, and the part that
 * tells two Unstream pages apart is the part that has to survive truncation. Only the homepage
 * leads with the name. `seo.test.ts` enforces the length and that no two pages share a title.
 *
 * Plain data with no imports, because `vite.config.ts` reads it at build time.
 */

export const SITE_NAME = 'Unstream';

/** The homepage's title, and the static shell's (`apps/web/index.html`, kept equal by a test). */
export const DEFAULT_PAGE_TITLE = 'Unstream | Find where to support the artists you love';

/** The homepage's description, and the static shell's. */
export const DEFAULT_PAGE_DESCRIPTION =
  'Search any artist. See where your money actually goes. Unstream shows artist payout percentages across 17+ platforms. Free and open source.';

/** The one title format. `name` says what the page is: "FAQ", "Tip Kid Lightbulbs". */
export function pageTitle(name: string): string {
  return `${name} | ${SITE_NAME}`;
}

export interface PageMeta {
  /** A React Router pattern. Patterns with a `:param` get no build-time shell (see page-shells.ts). */
  path: string;
  /** What the page is; `pageTitle()` adds the site name. */
  name: string;
  /** Falls back to DEFAULT_PAGE_DESCRIPTION. */
  description?: string;
}

// Order matters: the first matching pattern wins, so specific paths come before their parents.
// `/` is not listed — the homepage is the default above, and App retitles it for a search.
export const PAGES: PageMeta[] = [
  { path: '/artist/:slug', name: 'Artist' },
  { path: '/a/:slug', name: 'Artist' },
  { path: '/claim/:slug', name: 'Claim your artist page' },
  { path: '/login', name: 'Log in or sign up' },
  { path: '/reset-password', name: 'Reset your password' },
  { path: '/my-artists', name: 'My artists' },
  { path: '/my-collection', name: 'My collection' },
  { path: '/my-saved-artists', name: 'My saved artists' },
  { path: '/analytics/:slug', name: 'Analytics' },
  { path: '/tips/:slug', name: 'Manage tips' },
  { path: '/releases/:slug', name: 'Manage releases' },
  { path: '/promote/:slug', name: 'Promote' },
  { path: '/plan/:slug', name: 'Manage plan' },
  { path: '/fans/:slug', name: 'Fan list' },
  { path: '/fan-list/confirm', name: 'Confirm your email' },
  { path: '/fan-list/leave', name: 'Leave a list' },
  { path: '/artist-edit/:slug/links', name: 'Tracked links' },
  { path: '/artist-edit/:slug/domain', name: 'Custom domain' },
  { path: '/artist-edit/:slug', name: 'Edit profile' },
  { path: '/artists', name: 'Indie artist index' },
  { path: '/known-artists', name: 'Artists you know' },
  { path: '/roadmap', name: 'Roadmap' },
  { path: '/support', name: 'Support the project' },
  { path: '/privacy-policy', name: 'Privacy policy' },
  { path: '/terms', name: 'Terms of use' },
  {
    path: '/platforms',
    name: 'Platforms and what they pay artists',
    description:
      'Every platform Unstream searches, from Bandcamp to your local library, with how much of each sale reaches the artist.',
  },
  {
    path: '/for-artists',
    name: 'For artists',
    description:
      'The best free promo & patronage toolkit for independent musicians. Claim your page, take tips, and send fans to wherever you earn the most.',
  },
  { path: '/admin/merge', name: 'Admin: Merge results' },
  { path: '/admin/verify', name: 'Admin: Verification' },
  { path: '/admin/tips', name: 'Admin: Tips review' },
  { path: '/admin/links', name: 'Admin: Removed links' },
  { path: '/admin/release-review', name: 'Admin: Release review' },
  { path: '/admin/analytics', name: 'Admin: Analytics' },
  { path: '/admin/flags', name: 'Admin: Feature flags' },
  { path: '/developers', name: 'Developers' },
  {
    path: '/assistants',
    name: 'Connect your AI assistant',
    description:
      "Connect Unstream to Claude, ChatGPT or another AI assistant, and ask where to support the artists you're listening to. Free, with no account needed.",
  },
  {
    path: '/press',
    name: 'Press kit',
    description:
      'Boilerplate, facts, screenshots, and logos for Unstream — the free, open-source tool that shows where music money goes.',
  },
  {
    path: '/contact',
    name: 'Contact',
    description:
      'Get in touch with Unstream. Ask a question, report a missing artist, suggest a feature, or subscribe to the newsletter.',
  },
  {
    path: '/extension',
    name: 'Browser extension',
    description:
      'Free browser extension that detects what music is playing and shows you how to support artists on Bandcamp, Mirlo, and other platforms. Available for Chrome and Firefox.',
  },
  {
    path: '/changelog',
    name: 'Changelog',
    description: "What's new in Unstream — a running log of shipped features and improvements.",
  },
  { path: '/faq', name: 'FAQ' },
  { path: '/settings', name: 'Settings' },
  { path: '/account-deleted', name: 'Account deleted' },
  { path: '/tip/thanks', name: 'Thank you for your tip' },
  { path: '/tip/:slug', name: 'Tip an artist' },
  { path: '/u/:handle', name: 'Collection' },
];
