// An artist's own look for their pages: one accent color, and a logo in place of their name. Part of
// the artist plan (docs/specs/artist-plan-spec.md, "Step 3").
//
// The colors, and the CSS one becomes, live here once, because three renderers draw it: the web app
// and the two edge renderers (artist-page-static, release-page). A fixed list, not a free picker, so every color's contrast is checked before any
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

export type AccentColor = keyof typeof ACCENT_COLORS;

/** An uploaded logo (api/functions/page-logo.ts). */
export interface PageLogo {
  url: string;
  width: number;
  height: number;
}

/** What an artist picked. A null color is Unstream's default; without a logo, their name shows. */
export interface PageStyle {
  accentColor: AccentColor | null;
  logo: PageLogo | null;
}

/**
 * How wide to draw a logo, in CSS pixels: as big as fits in 320 x 112, never above its own size. An
 * explicit width, because with only a max-width the heading around it takes the file's full width.
 */
export function logoDisplayWidth({ width, height }: PageLogo): number {
  return Math.round(width * Math.min(1, 320 / width, 112 / height));
}

export function isAccentColor(value: unknown): value is AccentColor {
  return typeof value === 'string' && Object.hasOwn(ACCENT_COLORS, value);
}

export interface PageStyleRow {
  accent_color?: unknown;
  logo_url?: unknown;
  logo_width?: unknown;
  logo_height?: unknown;
}

/** An artist_page_style row as the choice it holds. A color no longer on the list is the default. */
export function pageStyleFromRow(row: PageStyleRow | null): PageStyle {
  const { logo_url: url, logo_width: width, logo_height: height } = row ?? {};
  return {
    accentColor: isAccentColor(row?.accent_color) ? row.accent_color : null,
    logo: typeof url === 'string' && url.startsWith('https://') && typeof width === 'number' && typeof height === 'number'
      ? { url, width, height }
      : null,
  };
}

/** The class on the part of a page the style applies to: the artist's content, never the site chrome. */
export const PAGE_STYLE_CLASS = 'artist-style';

// Both the web app's token names (index.css) and the edge pages' own (`--accent`), so one
// stylesheet serves every renderer.
function accentVariables(color: string, ink: string): string {
  return `--color-accent-primary:${color};--color-link:${color};--color-accent-foreground:${ink};--accent:${color};--accent-ink:${ink}`;
}

/**
 * The CSS for a choice, or '' for the default look. Built only from the constants above, never
 * from what was sent or stored, so it is safe inside a <style> element.
 */
export function pageStyleCss({ accentColor }: Pick<PageStyle, 'accentColor'>): string {
  if (!accentColor) return '';
  const accent = ACCENT_COLORS[accentColor];
  return `.${PAGE_STYLE_CLASS}{${accentVariables(accent.dark, ACCENT_INK.dark)}}`
    + `@media (prefers-color-scheme: light){.${PAGE_STYLE_CLASS}{${accentVariables(accent.light, ACCENT_INK.light)}}}`;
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
    // Every column, not named ones: a deploy can go live before the migration that adds a column.
    .select('*')
    .eq('artist_id', artistId)
    .abortSignal(signal)
    .maybeSingle();
  if (error) throw new Error(`artist_page_style read failed: ${error.message}`);
  const style = pageStyleFromRow(row);
  if (!style.accentColor && !style.logo) return null;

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
