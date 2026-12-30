// An artist's own colors: an accent and a background, for their page and release pages on their own
// domain (the artist plan; docs/specs/artist-plan-spec.md, "Step 3"). unstream.stream never shows
// them: only /api/custom-domain/resolve reads them for display, and the Worker in
// workers/custom-domains adds the CSS built here to the pages it serves.
//
// Two fixed lists, not free pickers, so every pair is checked for contrast before any artist can
// pick it (apps/web/tests/unit/page-style-contrast.test.ts).

import { compositeOver, contrastRatio, fitTextColor, mixToward, withAlpha } from './color-math.ts';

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

/**
 * Page backgrounds, darkest group first. A background overrides the visitor's light or dark
 * setting: text, cards and borders are all worked out from it (pageLook), so a bright one gets dark
 * text and a dark one gets light text. Mid-tones are left out on purpose: neither reads well there.
 */
export const BACKGROUND_COLORS = {
  black: { name: 'Black', color: '#000000' },
  charcoal: { name: 'Charcoal', color: '#1e1e20' },
  slate: { name: 'Slate', color: '#222c37' },
  midnight: { name: 'Midnight', color: '#0c1230' },
  indigo: { name: 'Indigo', color: '#231a5c' },
  plum: { name: 'Plum', color: '#2f1136' },
  wine: { name: 'Wine', color: '#430f20' },
  espresso: { name: 'Espresso', color: '#2b1c14' },
  forest: { name: 'Forest', color: '#10301f' },
  lagoon: { name: 'Lagoon', color: '#06343a' },
  cobalt: { name: 'Cobalt', color: '#1b35b8' },
  violet: { name: 'Violet', color: '#5a21a8' },
  ruby: { name: 'Ruby', color: '#8f1026' },
  emerald: { name: 'Emerald', color: '#0b5535' },
  white: { name: 'White', color: '#ffffff' },
  paper: { name: 'Paper', color: '#f1ece1' },
  cream: { name: 'Cream', color: '#fcf3da' },
  silver: { name: 'Silver', color: '#d8dbdf' },
  blush: { name: 'Blush', color: '#ffe0e4' },
  pink: { name: 'Pink', color: '#ffa6cf' },
  coral: { name: 'Coral', color: '#ff9c88' },
  orange: { name: 'Orange', color: '#ffa649' },
  yellow: { name: 'Yellow', color: '#ffdf3a' },
  butter: { name: 'Butter', color: '#fff0a6' },
  lime: { name: 'Lime', color: '#c9f24e' },
  mint: { name: 'Mint', color: '#b8f2d4' },
  aqua: { name: 'Aqua', color: '#7fe3e0' },
  sky: { name: 'Sky', color: '#b4dfff' },
  lavender: { name: 'Lavender', color: '#dccfff' },
} as const;

export type BackgroundColor = keyof typeof BACKGROUND_COLORS;

/** What an artist picked. Null is Unstream's default. */
export interface PageStyle {
  accentColor: AccentColor | null;
  backgroundColor: BackgroundColor | null;
}

export function isAccentColor(value: unknown): value is AccentColor {
  return typeof value === 'string' && Object.hasOwn(ACCENT_COLORS, value);
}

export function isBackgroundColor(value: unknown): value is BackgroundColor {
  return typeof value === 'string' && Object.hasOwn(BACKGROUND_COLORS, value);
}

/** An artist_page_style row as the choice it holds. A color no longer on its list is the default. */
export function pageStyleFromRow(row: { accent_color?: unknown; background_color?: unknown } | null): PageStyle {
  return {
    accentColor: isAccentColor(row?.accent_color) ? row.accent_color : null,
    backgroundColor: isBackgroundColor(row?.background_color) ? row.background_color : null,
  };
}

/** The class on the part of a page the style applies to: the artist's content, never the site chrome. */
export const PAGE_STYLE_CLASS = 'artist-style';

/** What a component that works out its own colors (platform badges, icons) needs to know. */
export interface PageSurface {
  theme: 'dark' | 'light';
  /** The page's background. */
  page: string;
  /** The surface furthest from it, where text has the least contrast: what text is fitted to. */
  raised: string;
}

/** Every color a page needs, worked out from its background. */
export interface PageLook extends PageSurface {
  secondary: string;
  card: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  border: string;
  borderHover: string;
  accent: string;
  accentInk: string;
  teal: string;
  success: string;
  warning: string;
  error: string;
  bandcampFriday: string;
}

/** Unstream's own accent and status colors, as index.css has them: where each fit starts. */
const DEFAULTS = {
  dark: { accent: '#ff6b35', teal: '#4ecdc4', success: '#22c55e', warning: '#fbbf24', error: '#f87171' },
  light: { accent: '#b83a09', teal: '#16695f', success: '#166534', warning: '#92400e', error: '#b91c1c' },
};

/** The colors of a page with this background. The accent keeps its hue and shifts only as far as contrast needs. */
export function pageLook(background: BackgroundColor, accentColor: AccentColor | null): PageLook {
  const page = BACKGROUND_COLORS[background].color;
  const theme = contrastRatio('#ffffff', page) >= contrastRatio('#141414', page) ? 'dark' : 'light';
  const ink = theme === 'dark' ? '#f7f7f7' : '#141414';
  const raised = mixToward(page, ink, 0.08);
  const defaults = DEFAULTS[theme];
  // Readable on every surface, and on a faint tint of itself (a badge, a notice), which takes a
  // little more.
  const readable = (color: string) => {
    for (let target = 4.5; target < 7; target += 0.25) {
      const fitted = fitTextColor(color, raised, target);
      if (contrastRatio(fitted, compositeOver(withAlpha(fitted, '26'), raised)) >= 4.5) return fitted;
    }
    return ink;
  };
  const accent = readable(accentColor ? ACCENT_COLORS[accentColor][theme] : defaults.accent);
  return {
    theme,
    page,
    raised,
    secondary: mixToward(page, ink, 0.04),
    card: mixToward(page, ink, 0.06),
    text: ink,
    textSecondary: readable(mixToward(ink, page, 0.25)),
    textMuted: readable(mixToward(ink, page, 0.38)),
    border: mixToward(page, ink, 0.18),
    borderHover: mixToward(page, ink, 0.3),
    accent,
    accentInk: ACCENT_INK[theme],
    teal: readable(defaults.teal),
    success: readable(defaults.success),
    warning: readable(defaults.warning),
    error: readable(defaults.error),
    bandcampFriday: readable('#1da0c3'),
  };
}

/** The page's surface for components that fit their own colors, or null to follow the visitor's theme. */
export function pageSurface({ backgroundColor }: PageStyle): PageSurface | null {
  if (!backgroundColor) return null;
  const { theme, page, raised } = pageLook(backgroundColor, null);
  return { theme, page, raised };
}

// Both the web app's token names (index.css) and the release page's own (`--accent`, `--bg`), so one
// stylesheet serves both.
function accentVariables(color: string, ink: string): string {
  return `--color-accent-primary:${color};--color-link:${color};--color-accent-foreground:${ink};--accent:${color};--accent-ink:${ink}`;
}

function lookVariables(look: PageLook): string {
  const sheen = (alpha: number) => (look.theme === 'dark' ? `rgba(255,255,255,${alpha / 10})` : `rgba(255,255,255,${alpha})`);
  return [
    `color-scheme:${look.theme}`,
    `--color-bg-primary:${look.page}`, `--color-surface:${look.page}`, `--bg:${look.page}`,
    `--color-bg-secondary:${look.secondary}`, `--color-surface-secondary:${look.secondary}`,
    `--color-bg-card:${look.card}`, `--bg2:${look.card}`,
    `--color-bg-hover:${look.raised}`, `--skeleton-base:${look.border}`,
    `--skeleton-sheen:${sheen(0.6)}`, `--skeleton-sheen-accent:${sheen(0.6)}`,
    `--color-text-primary:${look.text}`, `--text:${look.text}`,
    `--color-text-secondary:${look.textSecondary}`,
    `--color-text-muted:${look.textMuted}`, `--muted:${look.textMuted}`,
    `--color-border:${look.border}`, `--border:${look.border}`, `--color-border-hover:${look.borderHover}`,
    `--color-accent-secondary:${look.teal}`,
    `--color-success:${look.success}`, `--color-warning:${look.warning}`, `--color-error:${look.error}`,
    `--bandcamp-friday:${look.bandcampFriday}`,
    accentVariables(look.accent, look.accentInk),
  ].join(';');
}

/**
 * The CSS for a choice, or '' for the default look. Built only from the constants above, never
 * from what was sent or stored, so it is safe inside a <style> element.
 *
 * With a background, one look for everyone. With only an accent, the page still follows the
 * visitor's light or dark setting. `wholePage` paints the document too, for a page with no Unstream
 * header or footer on it; with them, those keep Unstream's colors.
 */
export function pageStyleCss({ accentColor, backgroundColor }: PageStyle, { wholePage = false } = {}): string {
  if (backgroundColor) {
    const look = pageLook(backgroundColor, accentColor);
    return `.${PAGE_STYLE_CLASS}{${lookVariables(look)};background-color:${look.page};color:${look.text}}`
      + (wholePage ? `html{color-scheme:${look.theme}}body{background-color:${look.page}}` : '');
  }
  if (!accentColor) return '';
  const accent = ACCENT_COLORS[accentColor];
  return `.${PAGE_STYLE_CLASS}{${accentVariables(accent.dark, ACCENT_INK.dark)}}`
    + `@media (prefers-color-scheme: light){.${PAGE_STYLE_CLASS}{${accentVariables(accent.light, ACCENT_INK.light)}}}`;
}
