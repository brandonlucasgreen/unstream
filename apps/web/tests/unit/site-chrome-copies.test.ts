// The release page can't render the React Header and Footer (it is pure SSR, nothing hydrates),
// so api/shared/site-chrome.ts draws them as HTML. It drifted once already when it was hand-rolled
// inside the page; these pin its links to the components'.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  FOOTER_LINKS,
  FOOTER_MADE_WITH_LOVE,
  HEADER_ACCOUNT_LABEL,
  HEADER_ACCOUNT_LINKS,
  HEADER_LOGIN_LINK,
  HEADER_NAV_LINKS,
  siteFooterHtml,
  siteHeaderHtml,
} from '../../../../api/shared/site-chrome';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const header = read('../../src/components/Header.tsx');
const footer = read('../../src/components/Footer.tsx');
// The slice of Header.tsx between two markers, so a pattern only sees that group's links.
const between = (source: string, start: string, end: string) =>
  source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const LINK = /\{ to: '([^']+)', label: '([^']+)'(, button: true)? \}/g;

describe('site header', () => {
  it("has Header.tsx's signed-out nav, in order", () => {
    // The signed-out list only: the groups above it carry links of the same shape.
    const entries = [...between(header, 'const navItems', '];').matchAll(LINK)]
      .map(m => ({ href: m[1], label: m[2] }));
    expect(entries).toEqual([...HEADER_NAV_LINKS, HEADER_LOGIN_LINK]);
  });

  it("has Header.tsx's Account group, minus the admin-only Curator Posts", () => {
    const group = between(header, 'const accountGroup', '};');
    const entries = [...group.matchAll(LINK)]
      .map(m => ({ href: m[1], label: m[2] }))
      .filter(l => l.href !== '/curator/new');
    expect(entries).toEqual(HEADER_ACCOUNT_LINKS);
    expect(group).toContain(`label: '${HEADER_ACCOUNT_LABEL}'`);
  });

  it('links every account item in both the dropdown and the menu', () => {
    const html = siteHeaderHtml();
    for (const link of HEADER_ACCOUNT_LINKS) {
      expect(html.split(`<a href="${link.href}"`).length - 1).toBe(2);
    }
  });

  it('links every nav item in both the inline nav and the menu', () => {
    const html = siteHeaderHtml();
    for (const link of [...HEADER_NAV_LINKS, HEADER_LOGIN_LINK]) {
      expect(html.split(`<a href="${link.href}"`).length - 1).toBe(2);
    }
  });

  it('searches through the SPA, never /search', () => {
    const html = siteHeaderHtml();
    expect(html).toContain('action="/" method="get"');
    expect(html).not.toContain('action="/search"');
  });
});

describe('site footer', () => {
  it("has Footer.tsx's links, in order", () => {
    const links = [...footer.matchAll(/<Link to="([^"]+)"[^>]*>([^<]+)<\/Link>/g)]
      .map(m => ({ href: m[1], label: m[2] }));
    expect(links).toEqual(FOOTER_LINKS);
  });

  it("has Footer.tsx's credit line", () => {
    expect(footer).toContain(`href="${FOOTER_MADE_WITH_LOVE.href}"`);
    expect(footer).toContain(`>${FOOTER_MADE_WITH_LOVE.label}</a>`);
  });

  it('renders every link', () => {
    const html = siteFooterHtml();
    for (const link of [FOOTER_MADE_WITH_LOVE, ...FOOTER_LINKS]) {
      expect(html).toContain(`<a href="${link.href}"`);
      expect(html).toContain(`>${link.label}</a>`);
    }
  });
});
