// Custom domains (the artist plan): an artist's own address (music.yourband.com) serves their
// Unstream page through the Cloudflare Worker in workers/custom-domains, which adds
// `window.__UNSTREAM_CUSTOM_DOMAIN__ = { slug, host }` to the page. On such a host the app shows
// only that artist's page, at `/`; every other path goes to unstream.stream, where it lives.

declare global {
  interface Window {
    __UNSTREAM_CUSTOM_DOMAIN__?: { slug?: unknown; host?: unknown };
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/;
export const SITE_ORIGIN = 'https://unstream.stream';

/** The artist this host serves, or null on unstream.stream itself. */
export function customDomainSlug(): string | null {
  if (typeof window === 'undefined') return null;
  const injected = window.__UNSTREAM_CUSTOM_DOMAIN__;
  if (!injected || typeof injected.slug !== 'string' || !SLUG.test(injected.slug)) return null;
  // Only ever on a host other than the site's own, so a stray value can't hijack unstream.stream.
  if (window.location.hostname === 'unstream.stream' || window.location.hostname.endsWith('.unstream.stream')) return null;
  return injected.slug;
}
