// Guards for the design system in apps/web/DESIGN.md. Three things the eye misses in review:
//  1. a colour class naming a token that doesn't exist (`bg-bg`, `text-text-tertiary`) compiles to
//     nothing, so the element silently loses its colour;
//  2. raw Tailwind palette colours and hex literals bypass the theme, so they don't switch for the
//     light theme and drift from the tokens. Existing ones are counted and the count may only fall;
//  3. a primitive the doc tells you to use must exist in index.css, and the doc must mention every
//     primitive index.css defines.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8');
const designDoc = readFileSync(new URL('../../DESIGN.md', import.meta.url), 'utf8');

const srcDir = fileURLToPath(new URL('../../src', import.meta.url));
const files = (readdirSync(srcDir, { recursive: true }) as string[])
  .filter(f => f.endsWith('.tsx'))
  .map(f => ({ name: f, text: readFileSync(join(srcDir, f), 'utf8') }));

function countMatches(pattern: RegExp): { total: number; byFile: Record<string, number> } {
  const byFile: Record<string, number> = {};
  let total = 0;
  for (const f of files) {
    const n = f.text.match(pattern)?.length ?? 0;
    if (n) {
      byFile[f.name] = n;
      total += n;
    }
  }
  return { total, byFile };
}

describe('colour classes name real tokens', () => {
  const themeBlock = css.slice(css.indexOf('@theme {'), css.indexOf('\n}', css.indexOf('@theme {')));
  const tokens = new Set([...themeBlock.matchAll(/--color-([a-z0-9-]+):/g)].map(m => m[1]));

  it('finds the theme tokens', () => {
    expect(tokens.has('bg-primary')).toBe(true);
    expect(tokens.has('accent-primary')).toBe(true);
  });

  it('every token-family colour class resolves to a --color-* token', () => {
    // A utility prefix, then a name in one of the token families, then an optional /opacity.
    const pattern =
      /(?<![\w-])(?:bg|text|border|ring|outline|placeholder|fill|stroke|from|via|to|decoration|divide|shadow)-((?:bg|text|accent|border|surface|link|success|warning|error|fill)(?:-[a-z]+)*)(?:\/\d+)?(?![\w-])/g;
    const unknown = new Set<string>();
    for (const f of files) {
      for (const m of f.text.matchAll(pattern)) {
        if (!tokens.has(m[1])) unknown.add(`${f.name}: ${m[0]}`);
      }
    }
    expect([...unknown]).toEqual([]);
  });
});

describe('raw colours only go down (see DESIGN.md, "Colour")', () => {
  // Lower these when you remove raw colours; never raise them to make room for new ones. Use a
  // token, or a status token with opacity (bg-error/10) where a tint is wanted. Platform brand
  // colours come from the registry at runtime (style={{ color: platform.color }}), not from classes.
  const RAW_PALETTE_BASELINE = 149; // 189 before DESIGN.md (2026-11-30), 153 before the homepage notices (2026-12-01)
  const RAW_HEX_BASELINE = 2; // 35 before the download buttons went quiet (2026-12-01)

  it('raw Tailwind palette colour classes', () => {
    const { total, byFile } = countMatches(
      /(?<![\w-])(?:bg|text|border|ring|from|via|to|fill|stroke|outline|decoration|divide|placeholder|shadow)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}/g
    );
    expect(total, `raw palette classes by file: ${JSON.stringify(byFile, null, 1)}`).toBeLessThanOrEqual(RAW_PALETTE_BASELINE);
  });

  it('arbitrary hex colour classes', () => {
    const { total, byFile } = countMatches(/-\[#[0-9a-fA-F]{3,8}\]/g);
    expect(total, `hex classes by file: ${JSON.stringify(byFile, null, 1)}`).toBeLessThanOrEqual(RAW_HEX_BASELINE);
  });
});

describe('DESIGN.md and index.css agree on the primitives', () => {
  const start = css.indexOf('Design system primitives');
  const end = css.indexOf('.search-input', start);
  const primitives = [...css.slice(start, end).matchAll(/^\s*\.([a-z][a-z0-9-]*)\s*\{/gm)].map(m => m[1]);

  it('index.css defines the primitives', () => {
    expect(primitives).toEqual(expect.arrayContaining(['btn', 'btn-primary', 'field', 'notice', 'panel', 'page-title']));
  });

  it.each(primitives)('DESIGN.md documents .%s', name => {
    expect(designDoc).toMatch(new RegExp(`\`[^\`]*(?<![\\w-])${name}(?![\\w-])[^\`]*\``));
  });
});
