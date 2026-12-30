// Custom domains (the artist plan): an artist's own address (music.yourband.com) serves their
// Unstream page through the Cloudflare Worker in workers/custom-domains, which adds
// `window.__UNSTREAM_CUSTOM_DOMAIN__ = { slug, host, branding, surface }` and the artist's
// colors to the page. On such a host the app
// shows only that artist's page, at `/`; their release pages sit at `/<release>`, served by the
// Worker; every other path goes to unstream.stream, where it lives.

import type { PageSurface } from '../../../api/shared/page-style';

declare global {
  interface Window {
    __UNSTREAM_CUSTOM_DOMAIN__?: { slug?: unknown; host?: unknown; branding?: unknown; surface?: unknown };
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

/**
 * Whether Unstream's header, footer, name and tools (Save, Embed, "Get yours") show. Always on unstream.stream; on a custom domain,
 * unless the artist turned branding off (anything but an explicit `false` keeps it on).
 */
export function showSiteBranding(): boolean {
  if (!customDomainSlug()) return true;
  return window.__UNSTREAM_CUSTOM_DOMAIN__?.branding !== false;
}

const HEX = /^#[0-9a-f]{6}$/;

/** The background the artist chose for their domain, or null to follow the visitor's light or dark setting. */
export function customPageSurface(): PageSurface | null {
  if (!customDomainSlug()) return null;
  const surface = window.__UNSTREAM_CUSTOM_DOMAIN__?.surface as Partial<Record<keyof PageSurface, unknown>> | null | undefined;
  if (surface?.theme !== 'dark' && surface?.theme !== 'light') return null;
  const { theme, page, raised } = surface;
  if (typeof page !== 'string' || !HEX.test(page) || typeof raised !== 'string' || !HEX.test(raised)) return null;
  return { theme, page, raised };
}

/** The artist page's own address, for sharing: their domain when that's where the visitor is. */
export function artistPageUrl(artistSlug: string): string {
  if (customDomainSlug() === artistSlug) return `${window.location.origin}/`;
  return `${SITE_ORIGIN}/a/${artistSlug}`;
}

/** A release page's link: `/<release>` on the artist's own domain, `/a/<artist>/<release>` elsewhere. */
export function releaseHref(artistSlug: string, releaseSlug: string): string {
  if (customDomainSlug() === artistSlug) return `/${encodeURIComponent(releaseSlug)}`;
  return `/a/${encodeURIComponent(artistSlug)}/${encodeURIComponent(releaseSlug)}`;
}
