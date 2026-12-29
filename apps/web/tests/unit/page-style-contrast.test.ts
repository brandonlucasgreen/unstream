// Every accent color an artist can pick (api/shared/page-style.ts) has to be readable everywhere
// their page uses it, in both themes: as text, on a button, and as an outline. The list is fixed so
// this can be checked once, here, before an artist sees it (docs/specs/artist-plan-spec.md, Step 3).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ACCENT_COLORS, ACCENT_INK, logoDisplayWidth, pageStyleCss, pageStyleFromRow, type AccentColor } from '../../../../api/shared/page-style';
import { compositeOver, contrastRatio, fitTextColor, withAlpha } from 'src/utils/colors';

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

describe('the list', () => {
  it('uses keys the database takes (the CHECK in 20261229130000_artist-page-style.sql)', () => {
    for (const key of colors) expect(key).toMatch(/^[a-z-]{1,32}$/);
  });
});

describe('the CSS a choice becomes', () => {
  it('is nothing at all for the default look', () => {
    expect(pageStyleCss({ accentColor: null })).toBe('');
  });

  it('only ever styles the artist part of the page', () => {
    const all = pageStyleCss({ accentColor: 'teal' });
    const selectors = [...all.replace(/@media[^{]*\{/g, '').matchAll(/([^{}]+)\{/g)].flatMap(m => m[1].split(','));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toMatch(/^\.artist-style/);
  });

});

describe('a stored row', () => {
  const none = { accentColor: null, logo: null };
  it('reads a color that is not on the list as the default', () => {
    expect(pageStyleFromRow({ accent_color: 'constructor' })).toEqual(none);
    expect(pageStyleFromRow(null)).toEqual(none);
  });

  it('gives a logo only when it is whole, and served over https', () => {
    const row = { logo_url: 'https://assets.example/logo.png', logo_width: 600, logo_height: 200 };
    expect(pageStyleFromRow(row).logo).toEqual({ url: row.logo_url, width: 600, height: 200 });
    expect([[600, 200], [400, 400], [90, 30]].map(([width, height]) => logoDisplayWidth({ url: '', width, height }))).toEqual([320, 112, 90]);
    expect(pageStyleFromRow({ ...row, logo_width: null }).logo).toBeNull();
    expect(pageStyleFromRow({ ...row, logo_url: 'javascript:alert(1)' }).logo).toBeNull();
  });
});
