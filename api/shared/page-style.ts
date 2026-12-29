// An artist's own look for their pages: one accent color and one heading font, part of the artist
// plan (docs/specs/artist-plan-spec.md, "Step 3. Custom fonts and colors").
//
// The lists, and the CSS a choice becomes, live here once, because three renderers draw it: the web
// app (the artist page and the Appearance tab's preview) and the two edge renderers (artist-page-static,
// release-page). A fixed list, not a free picker, so every color's contrast is checked before any
// artist can pick it (apps/web/tests/unit/page-style-contrast.test.ts).

import type { StripeMode } from './artist-page-tips.ts';
import { isAdminsArtist, isArtistPlanActiveStatus } from './artist-plan.ts';

/**
 * Each color as text and as a button fill, in the dark and the light theme. In both themes one
 * value does both jobs, so it has to clear 4.5:1 as text; Unstream's own orange needs two values
 * in the light theme only because its fill came first.
 */
export const ACCENT_COLORS = {
  red: { name: 'Red', dark: '#ff7b7b', light: '#b3202a' },
  crimson: { name: 'Crimson', dark: '#fd617f', light: '#bc0947' },
  coral: { name: 'Coral', dark: '#fe8c7a', light: '#b33022' },
  rust: { name: 'Rust', dark: '#da7b55', light: '#a34215' },
  tangerine: { name: 'Tangerine', dark: '#ffa245', light: '#925301' },
  peach: { name: 'Peach', dark: '#fbc49f', light: '#8c562e' },
  bronze: { name: 'Bronze', dark: '#c69d63', light: '#845a0f' },
  sand: { name: 'Sand', dark: '#dcc8a6', light: '#745e39' },
  gold: { name: 'Gold', dark: '#f2c13d', light: '#775700' },
  lemon: { name: 'Lemon', dark: '#fae94b', light: '#6d6400' },
  olive: { name: 'Olive', dark: '#b2b86b', light: '#626601' },
  lime: { name: 'Lime', dark: '#b8ee2c', light: '#516b03' },
  green: { name: 'Green', dark: '#74d672', light: '#23682a' },
  sage: { name: 'Sage', dark: '#a7c4a7', light: '#4b6a4b' },
  emerald: { name: 'Emerald', dark: '#3ac87f', light: '#017041' },
  mint: { name: 'Mint', dark: '#97f2c2', light: '#027048' },
  teal: { name: 'Teal', dark: '#45d1c5', light: '#0f655d' },
  cyan: { name: 'Cyan', dark: '#4ae9f9', light: '#036c75' },
  sky: { name: 'Sky', dark: '#81d3fd', light: '#00698f' },
  steel: { name: 'Steel', dark: '#97b5cf', light: '#446682' },
  blue: { name: 'Blue', dark: '#74b3ff', light: '#1b5cb8' },
  cobalt: { name: 'Cobalt', dark: '#679cff', light: '#235bc8' },
  indigo: { name: 'Indigo', dark: '#9094ff', light: '#5753c4' },
  lavender: { name: 'Lavender', dark: '#d5c2fb', light: '#6d5890' },
  purple: { name: 'Purple', dark: '#bb9fff', light: '#6a3dc2' },
  violet: { name: 'Violet', dark: '#bf82ff', light: '#8537c5' },
  orchid: { name: 'Orchid', dark: '#ec81f2', light: '#9c2da5' },
  magenta: { name: 'Magenta', dark: '#ff49c0', light: '#b20281' },
  pink: { name: 'Pink', dark: '#ff8ac4', light: '#a5226a' },
  rose: { name: 'Rose', dark: '#feb2c3', light: '#934a5d' },
  mauve: { name: 'Mauve', dark: '#cca3bd', light: '#805571' },
  gray: { name: 'Gray', dark: '#d2d2d8', light: '#48484f' },
  mono: { name: 'Black and white', dark: '#f5f5f5', light: '#1a1a1a' },
} as const;

/** Text on a button filled with the accent: dark ink on the bright dark-theme values, else white. */
export const ACCENT_INK = { dark: '#160b05', light: '#ffffff' } as const;

/**
 * Heading fonts, all on the font host the CSP already allows (netlify.toml). `query` is the
 * family's part of the stylesheet address, asking for the one weight headings use. `group` is the
 * heading the Appearance tab lists it under.
 *
 * Keys are stored in artist_page_style, whose CHECK takes only a-z and hyphens (so VT323 is
 * `terminal`). Renaming or removing one puts whoever picked it back on the default.
 */
export const HEADING_FONTS = {
  'bebas-neue': { name: 'Bebas Neue', group: 'Sans', query: 'Bebas+Neue', fallback: 'sans-serif' },
  anton: { name: 'Anton', group: 'Sans', query: 'Anton', fallback: 'sans-serif' },
  oswald: { name: 'Oswald', group: 'Sans', query: 'Oswald:wght@700', fallback: 'sans-serif' },
  'archivo-black': { name: 'Archivo Black', group: 'Sans', query: 'Archivo+Black', fallback: 'sans-serif' },
  montserrat: { name: 'Montserrat', group: 'Sans', query: 'Montserrat:wght@800', fallback: 'sans-serif' },
  outfit: { name: 'Outfit', group: 'Sans', query: 'Outfit:wght@700', fallback: 'sans-serif' },
  'space-grotesk': { name: 'Space Grotesk', group: 'Sans', query: 'Space+Grotesk:wght@700', fallback: 'sans-serif' },
  syne: { name: 'Syne', group: 'Sans', query: 'Syne:wght@700', fallback: 'sans-serif' },
  unbounded: { name: 'Unbounded', group: 'Sans', query: 'Unbounded:wght@700', fallback: 'sans-serif' },
  'playfair-display': { name: 'Playfair Display', group: 'Serif', query: 'Playfair+Display:wght@700', fallback: 'serif' },
  'dm-serif-display': { name: 'DM Serif Display', group: 'Serif', query: 'DM+Serif+Display', fallback: 'serif' },
  lora: { name: 'Lora', group: 'Serif', query: 'Lora:wght@700', fallback: 'serif' },
  fraunces: { name: 'Fraunces', group: 'Serif', query: 'Fraunces:wght@700', fallback: 'serif' },
  'abril-fatface': { name: 'Abril Fatface', group: 'Serif', query: 'Abril+Fatface', fallback: 'serif' },
  cinzel: { name: 'Cinzel', group: 'Serif', query: 'Cinzel:wght@700', fallback: 'serif' },
  'zilla-slab': { name: 'Zilla Slab', group: 'Serif', query: 'Zilla+Slab:wght@700', fallback: 'serif' },
  'alfa-slab-one': { name: 'Alfa Slab One', group: 'Serif', query: 'Alfa+Slab+One', fallback: 'serif' },
  'space-mono': { name: 'Space Mono', group: 'Typewriter and pixel', query: 'Space+Mono:wght@700', fallback: 'monospace' },
  'ibm-plex-mono': { name: 'IBM Plex Mono', group: 'Typewriter and pixel', query: 'IBM+Plex+Mono:wght@700', fallback: 'monospace' },
  'special-elite': { name: 'Special Elite', group: 'Typewriter and pixel', query: 'Special+Elite', fallback: 'monospace' },
  terminal: { name: 'VT323', group: 'Typewriter and pixel', query: 'VT323', fallback: 'monospace' },
  silkscreen: { name: 'Silkscreen', group: 'Typewriter and pixel', query: 'Silkscreen:wght@700', fallback: 'monospace' },
  righteous: { name: 'Righteous', group: 'Display', query: 'Righteous', fallback: 'sans-serif' },
  orbitron: { name: 'Orbitron', group: 'Display', query: 'Orbitron:wght@700', fallback: 'sans-serif' },
  bungee: { name: 'Bungee', group: 'Display', query: 'Bungee', fallback: 'sans-serif' },
  limelight: { name: 'Limelight', group: 'Display', query: 'Limelight', fallback: 'sans-serif' },
  monoton: { name: 'Monoton', group: 'Display', query: 'Monoton', fallback: 'sans-serif' },
  'metal-mania': { name: 'Metal Mania', group: 'Display', query: 'Metal+Mania', fallback: 'sans-serif' },
  creepster: { name: 'Creepster', group: 'Display', query: 'Creepster', fallback: 'sans-serif' },
  blackletter: { name: 'UnifrakturMaguntia', group: 'Display', query: 'UnifrakturMaguntia', fallback: 'sans-serif' },
  'permanent-marker': { name: 'Permanent Marker', group: 'Handwritten', query: 'Permanent+Marker', fallback: 'cursive' },
  'rock-salt': { name: 'Rock Salt', group: 'Handwritten', query: 'Rock+Salt', fallback: 'cursive' },
  'shadows-into-light': { name: 'Shadows Into Light', group: 'Handwritten', query: 'Shadows+Into+Light', fallback: 'cursive' },
  caveat: { name: 'Caveat', group: 'Handwritten', query: 'Caveat:wght@700', fallback: 'cursive' },
  pacifico: { name: 'Pacifico', group: 'Handwritten', query: 'Pacifico', fallback: 'cursive' },
  lobster: { name: 'Lobster', group: 'Handwritten', query: 'Lobster', fallback: 'cursive' },
} as const;

export type AccentColor = keyof typeof ACCENT_COLORS;
export type HeadingFont = keyof typeof HEADING_FONTS;

/** What an artist picked. Null is Unstream's default. */
export interface PageStyle {
  accentColor: AccentColor | null;
  headingFont: HeadingFont | null;
}

export function isAccentColor(value: unknown): value is AccentColor {
  return typeof value === 'string' && Object.hasOwn(ACCENT_COLORS, value);
}

export function isHeadingFont(value: unknown): value is HeadingFont {
  return typeof value === 'string' && Object.hasOwn(HEADING_FONTS, value);
}

/** An artist_page_style row as the choice it holds. A key no longer on the list is the default. */
export function pageStyleFromRow(row: { accent_color?: unknown; heading_font?: unknown } | null): PageStyle {
  return {
    accentColor: isAccentColor(row?.accent_color) ? row.accent_color : null,
    headingFont: isHeadingFont(row?.heading_font) ? row.heading_font : null,
  };
}

/** The class on the part of a page the style applies to: the artist's content, never the site chrome. */
export const PAGE_STYLE_CLASS = 'artist-style';

/** `'Syne', sans-serif`, for a font-family declaration. */
export function headingFontFamily(font: HeadingFont): string {
  return `'${HEADING_FONTS[font].name}', ${HEADING_FONTS[font].fallback}`;
}

// Both the web app's token names (index.css) and the edge pages' own (`--accent`), so one
// stylesheet serves every renderer.
function accentVariables(color: string, ink: string): string {
  return `--color-accent-primary:${color};--color-link:${color};--color-accent-foreground:${ink};--accent:${color};--accent-ink:${ink}`;
}

/**
 * The CSS for a choice, or '' for the default look. Built only from the constants above, never
 * from what was sent or stored, so it is safe inside a <style> element.
 *
 * The font is for the page's name (its <h1>) alone: the other headings are small labels, which a
 * display face makes hard to read. No synthesized bold, since two of the fonts have one weight.
 * The cap height matches Darker Grotesque's, which runs small, so a name takes about the room it did.
 */
export function pageStyleCss({ accentColor, headingFont }: PageStyle): string {
  const accent = accentColor && ACCENT_COLORS[accentColor];
  return [
    accent && `.${PAGE_STYLE_CLASS}{${accentVariables(accent.dark, ACCENT_INK.dark)}}`
      + `@media (prefers-color-scheme: light){.${PAGE_STYLE_CLASS}{${accentVariables(accent.light, ACCENT_INK.light)}}}`,
    headingFont && `.${PAGE_STYLE_CLASS} h1,.${PAGE_STYLE_CLASS} .artist-heading{font-family:${headingFontFamily(headingFont)};font-synthesis:none;font-size-adjust:cap-height 0.56}`,
  ].filter(Boolean).join('');
}

/**
 * The stylesheet address that loads a font. One font per address, never several joined: the font
 * host's cache answers by the first family alone, so an address naming five came back with one of
 * them (checked 2026-12-29).
 */
export function headingFontHref(font: HeadingFont): string {
  return `https://api.fonts.coollabs.io/css2?family=${HEADING_FONTS[font].query}&display=swap`;
}

/**
 * The style an edge renderer draws: the artist's choice while they're on the plan, else null. The
 * choice first, since nearly every artist has none and that ends it in one small read. The plan
 * check repeats artistPlanTier (api/functions/artist-plan-db.ts), which edge functions can't import.
 *
 * Throws when a read fails, so the caller can draw the default without caching it as the answer.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the edge's client comes from a URL import that Node's types can't name
export async function readPageStyle(supabase: any, artistId: string, mode: StripeMode | null, adminEmail: string | undefined): Promise<PageStyle | null> {
  const signal = AbortSignal.timeout(2000);
  const { data: row, error } = await supabase
    .from('artist_page_style')
    .select('accent_color, heading_font')
    .eq('artist_id', artistId)
    .abortSignal(signal)
    .maybeSingle();
  if (error) throw new Error(`artist_page_style read failed: ${error.message}`);
  const style = pageStyleFromRow(row);
  if (!style.accentColor && !style.headingFont) return null;

  // Without a Stripe key nobody has paid, but the admin's artists still have it.
  if (mode) {
    const { data: plan, error: planError } = await supabase
      .from('artist_plan_subscriptions')
      .select('status')
      .eq('artist_id', artistId)
      .eq('livemode', mode === 'live')
      .abortSignal(signal)
      .maybeSingle();
    if (planError) throw new Error(`artist_plan_subscriptions read failed: ${planError.message}`);
    if (isArtistPlanActiveStatus(plan?.status)) return style;
  }
  return (await isAdminsArtist(supabase, artistId, adminEmail, signal)) ? style : null;
}
