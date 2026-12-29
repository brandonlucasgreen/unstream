// Every color an artist can pick (api/shared/page-style.ts) has to be readable everywhere their page
// uses it: an accent alone in both themes, and every accent on every background. The lists are
// fixed so this can be checked once, here, before an artist sees it (docs/specs/artist-plan-spec.md, Step 3).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLATFORMS } from '../../../../api/shared/platform-registry';
import {
  ACCENT_COLORS,
  ACCENT_INK,
  BACKGROUND_COLORS,
  pageLook,
  pageStyleCss,
  pageStyleFromRow,
  type AccentColor,
  type BackgroundColor,
} from '../../../../api/shared/page-style';
import { badgeColors, compositeOver, contrastRatio, fitTextColor, iconColor, relativeLuminance, withAlpha } from 'src/utils/colors';

const AA_TEXT = 4.5;
const AA_UI = 3;

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8');
const lightStart = css.indexOf('@media (prefers-color-scheme: light)');
const themeCss = { dark: css.slice(0, lightStart), light: css.slice(lightStart) };
const token = (theme: 'dark' | 'light', name: string) => {
  const value = themeCss[theme].match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
  if (!value) throw new Error(`--${name} not found in the ${theme} theme`);
  return value;
};

/** The edge pages keep their own copies of the page and card backgrounds. */
const edgeBackgrounds = (file: string, theme: 'dark' | 'light') => {
  const source = readFileSync(new URL(`../../../../api/edge/${file}`, import.meta.url), 'utf8');
  const roots = [...source.matchAll(/:root \{ --bg: (#[0-9a-f]{6}); --bg2: (#[0-9a-f]{6});/g)];
  if (roots.length !== 2) throw new Error(`expected a dark and a light :root in ${file}`);
  return roots[theme === 'dark' ? 0 : 1].slice(1, 3);
};

const colors = Object.keys(ACCENT_COLORS) as AccentColor[];

describe.each(['dark', 'light'] as const)('accent colors in the %s theme', theme => {
  const page = token(theme, 'color-bg-primary');
  const backgrounds = [
    page,
    token(theme, 'color-bg-secondary'),
    token(theme, 'color-bg-card'),
    token(theme, 'color-bg-hover'),
    ...edgeBackgrounds('release-page.ts', theme),
    ...edgeBackgrounds('artist-page-static.ts', theme),
  ];

  it.each(colors)('%s clears AA as text, and on its own tinted badge', key => {
    const color = ACCENT_COLORS[key][theme];
    for (const background of backgrounds) {
      expect(contrastRatio(color, background), `${color} on ${background}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
    // The Verified badge: the accent as text on 15% of itself (hex 26), over the page.
    const badge = compositeOver(withAlpha(color, '26'), page);
    expect(contrastRatio(color, badge), `${color} on its badge ${badge}`).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it.each(colors)('%s clears AA as a button, at rest and on hover, and as an outline', key => {
    const fill = ACCENT_COLORS[key][theme];
    const hover = compositeOver(withAlpha(fill, 'e6'), page);
    for (const button of [fill, hover]) {
      expect(contrastRatio(ACCENT_INK[theme], button), `ink on ${button}`).toBeGreaterThanOrEqual(AA_TEXT);
      // fitTextColor leaves the ink alone: it already fits.
      expect(fitTextColor(ACCENT_INK[theme], button)).toBe(ACCENT_INK[theme]);
    }
    for (const background of backgrounds) expect(contrastRatio(fill, background)).toBeGreaterThanOrEqual(AA_UI);
  });
});

describe.each(Object.keys(BACKGROUND_COLORS) as BackgroundColor[])('the %s background', background => {
  const plain = pageLook(background, null);
  const surfaces = [plain.page, plain.secondary, plain.card, plain.raised];

  it('gets dark text when bright and light text when dark, readable on every surface', () => {
    expect(relativeLuminance(plain.text) < 0.5).toBe(plain.theme === 'light');
    for (const surface of surfaces) {
      expect(contrastRatio(plain.text, surface), `text on ${surface}`).toBeGreaterThanOrEqual(5.5);
      for (const name of ['textSecondary', 'textMuted', 'teal', 'success', 'warning', 'error', 'bandcampFriday'] as const) {
        expect(contrastRatio(plain[name], surface), `${name} ${plain[name]} on ${surface}`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it.each([null, ...colors])('takes the %s accent as text, on its own tint, and as a button', accentColor => {
    const { accent, accentInk } = pageLook(background, accentColor);
    for (const surface of surfaces) expect(contrastRatio(accent, surface), `${accent} on ${surface}`).toBeGreaterThanOrEqual(AA_TEXT);
    const hover = compositeOver(withAlpha(accent, 'e6'), plain.page);
    for (const button of [accent, hover]) expect(contrastRatio(accentInk, button), `ink on ${button}`).toBeGreaterThanOrEqual(AA_TEXT);
    const badge = compositeOver(withAlpha(accent, '26'), plain.page);
    expect(contrastRatio(accent, badge), `${accent} on its badge ${badge}`).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('keeps every platform badge and icon readable', () => {
    for (const { name, color } of Object.values(PLATFORMS)) {
      const { textColor, bgColor } = badgeColors(color, plain.theme, plain.raised);
      for (const surface of surfaces) {
        expect(contrastRatio(textColor, compositeOver(bgColor, surface)), `${name} badge`).toBeGreaterThanOrEqual(AA_TEXT);
        expect(contrastRatio(iconColor(color, plain.theme, [plain.page, plain.raised]), surface), `${name} icon`).toBeGreaterThanOrEqual(AA_UI);
      }
    }
  });
});

it('the lists use keys the database takes (the CHECKs on artist_page_style)', () => {
  for (const key of [...colors, ...Object.keys(BACKGROUND_COLORS)]) expect(key).toMatch(/^[a-z-]{1,32}$/);
});

describe('the CSS a choice becomes', () => {
  it('is nothing at all for the default look', () => {
    expect(pageStyleCss({ accentColor: null, backgroundColor: null }, { wholePage: true })).toBe('');
  });

  it('only ever styles the artist part of the page, unless there is nothing else on it', () => {
    for (const backgroundColor of [null, 'yellow'] as const) {
      const all = pageStyleCss({ accentColor: 'teal', backgroundColor });
      const selectors = [...all.replace(/@media[^{]*\{/g, '').matchAll(/([^{}]+)\{/g)].flatMap(m => m[1].split(','));
      expect(selectors.length).toBeGreaterThan(0);
      for (const selector of selectors) expect(selector).toMatch(/^\.artist-style/);
    }
    expect(pageStyleCss({ accentColor: null, backgroundColor: 'yellow' }, { wholePage: true })).toContain('body{background-color:#ffdf3a}');
  });

  it('follows light or dark mode with an accent alone, and ignores it with a background', () => {
    expect(pageStyleCss({ accentColor: 'teal', backgroundColor: null })).toContain('prefers-color-scheme');
    expect(pageStyleCss({ accentColor: 'teal', backgroundColor: 'yellow' })).not.toContain('prefers-color-scheme');
  });
});

it('a stored color that is not on its list reads as the default', () => {
  const none = { accentColor: null, backgroundColor: null };
  expect(pageStyleFromRow({ accent_color: 'constructor', background_color: 'toString' })).toEqual(none);
  expect(pageStyleFromRow(null)).toEqual(none);
});
