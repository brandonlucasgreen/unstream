/**
 * Color utilities for SourceBadge and other components that need
 * theme-aware brand color rendering.
 *
 * Brand colors are provided as hex values. Many are too dark (e.g. EVEN #000000,
 * Ampwall #1E1E24) or too bright (e.g. Beatport #01FF95, Subvert #D9DBDD) to work
 * as badge text in both light and dark modes.
 *
 * We classify colors into three bands based on relative luminance:
 *   - Dark:   luminance < 0.15  → use theme-aware text color, tinted background
 *   - Medium: luminance 0.15–0.7 → use brand color as text, brand color tint as bg
 *   - Light:  luminance > 0.7   → use darkened variant for text, stronger tint for bg
 *
 * Callers that know the active theme pass it and get a text color fitted — against
 * the badge's own tinted background composited over the card surface, not the raw
 * brand color — until it clears WCAG AA (4.5:1). Raw brand colors fail that on one
 * theme or the other (Beatport ~2.4:1 in dark, Bandcamp ~2.7:1 in light; audit
 * 2026-10-25 #8). The fit is deterministic, and color-contrast.test.ts runs it
 * across the whole platform registry for both themes.
 */

import {
  compositeOver,
  contrastRatio,
  fitTextColor,
  normalizeHexColor,
  relativeLuminance,
  withAlpha,
} from '../../../../api/shared/color-math';

export { compositeOver, contrastRatio, fitTextColor, normalizeHexColor, relativeLuminance, withAlpha };

export type ThemeName = 'dark' | 'light';

/** The surface badges and chips render on. Dark is the card (`bg-bg-card`). Light is
 * the darkest light surface they sit on (`surface-secondary` / `bg-hover`, #f0f0f0),
 * not the white card: dark text that clears AA there clears it on every lighter
 * surface too, and fitting against white left chips at 4.3–4.4:1 on the off-white
 * page and homepage panels (a11y pass 2026-11-21). */
export const BADGE_BACKDROP: Record<ThemeName, string> = {
  dark: '#1a1a1a',
  light: '#f0f0f0',
};

/** Starting text color for brands too dark to use as text; fitted to AA from here. */
const BADGE_FALLBACK_TEXT: Record<ThemeName, string> = {
  dark: '#999999',
  light: '#333333',
};

export type ColorBand = 'dark' | 'medium' | 'light';

export function colorBand(hex: string): ColorBand {
  const lum = relativeLuminance(hex);
  if (lum < 0.15) return 'dark';
  if (lum > 0.7) return 'light';
  return 'medium';
}

/** Background tint strength per band — unchanged from the original badge look. */
const TINT_ALPHA: Record<ColorBand, string> = {
  dark: '25',
  medium: '20',
  light: '35',
};

/**
 * Returns CSS color values for a source badge: the text color is fitted against the
 * badge's tint composited over the backdrop until it clears WCAG AA. The backdrop is the theme's own
 * unless the page has a background of its own (usePageSurface).
 */
export function badgeColors(hex: string, theme: ThemeName, surface: string = BADGE_BACKDROP[theme]): { textColor: string; bgColor: string } {
  const color = normalizeHexColor(hex);
  const band = colorBand(color);
  const bgColor = withAlpha(color, TINT_ALPHA[band]);

  const backdrop = compositeOver(bgColor, surface);
  const start = band === 'dark'
    ? BADGE_FALLBACK_TEXT[theme]
    : band === 'light' && theme === 'light'
      ? darkenHex(color, 0.45)
      : color;
  return { textColor: fitTextColor(start, backdrop), bgColor };
}

/** WCAG AA for non-text graphics (1.4.11) — a mark carries meaning with no label beside it. */
const ICON_MIN_CONTRAST = 3;

/** The surfaces an icon-only mark lands on: the page, the row's hover fill, and the card. */
export const ICON_SURFACES: Record<ThemeName, readonly string[]> = {
  dark: ['#121212', '#161616', '#1a1a1a', '#222222'],
  light: ['#fafafa', '#f5f5f5', '#ffffff', '#f0f0f0'],
};

/** The theme's ink — the one fill that reads on every surface of that theme. */
const ICON_FALLBACK: Record<ThemeName, string> = {
  dark: '#ffffff',
  light: '#000000',
};

/**
 * The fill for a platform mark drawn on its own, with no badge tint behind it: the brand colour
 * while it clears the 3:1 graphic minimum on every surface it can land on, and the theme's ink
 * where it doesn't. Ampwall (#1E1E24) and Discogs (#333) disappear into a dark row; Subvert
 * (#D9DBDD), Beatport (#01FF95) and TikTok/Threads (#E0E0E0) into a light one.
 *
 * Badge text goes through `badgeColors()`, which fits against the badge's own tint. An icon has
 * no tint, so it is fitted against the row instead — that is the difference between the two.
 */
export function iconColor(hex: string, theme: ThemeName, surfaces: readonly string[] = ICON_SURFACES[theme]): string {
  const color = normalizeHexColor(hex);
  const readable = surfaces.every(surface => contrastRatio(color, surface) >= ICON_MIN_CONTRAST);
  return readable ? color : ICON_FALLBACK[theme];
}

/**
 * Darken a hex color by mixing it with black at the given ratio (0 = no change, 1 = black)
 */
function darkenHex(hex: string, ratio: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const dr = Math.round(r * (1 - ratio));
  const dg = Math.round(g * (1 - ratio));
  const db = Math.round(b * (1 - ratio));
  return `#${dr.toString(16).padStart(2, '0')}${dg.toString(16).padStart(2, '0')}${db.toString(16).padStart(2, '0')}`;
}
