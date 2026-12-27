import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PAGE_DESCRIPTION,
  DEFAULT_PAGE_TITLE,
  PAGES,
  pageTitle,
} from 'src/data/seo';
import { renderPageShell, SHELL_PAGES, shellFileName } from '../../page-shells';

// Page titles and descriptions come from one table (src/data/seo.ts), read by the build, which
// writes each page its own copy of index.html, and by the SPA on an in-app navigation. Before it,
// every URL served the homepage's 85-character title in its raw HTML, and the titles the SPA did
// set used three different separators.
const WEB_DIR = join(__dirname, '..', '..');
const SHELL = readFileSync(join(WEB_DIR, 'index.html'), 'utf8');
const RETIRED_TITLES = [
  'Unstream - Support artists directly',
  'Unstream - Find the best places online to directly support the music artists you love',
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the default page title', () => {
  it('is the title, og:title and description of the static shell', () => {
    expect(SHELL).toContain(`<title>${DEFAULT_PAGE_TITLE}</title>`);
    expect(SHELL).toContain(`<meta property="og:title" content="${DEFAULT_PAGE_TITLE}" />`);
    expect(SHELL).toContain(`<meta name="description" content="${DEFAULT_PAGE_DESCRIPTION}" />`);
    expect(SHELL).toContain(`<meta property="og:description" content="${DEFAULT_PAGE_DESCRIPTION}" />`);
  });

  it('is never written out by hand in a page', () => {
    const handTyped = sourceFiles(join(WEB_DIR, 'src'))
      .filter(path => !path.endsWith(join('data', 'seo.ts')))
      .filter(path => {
        const source = readFileSync(path, 'utf8');
        return [DEFAULT_PAGE_TITLE, ...RETIRED_TITLES].some(title => source.includes(title));
      })
      .map(path => path.slice(WEB_DIR.length + 1));
    expect(handTyped).toEqual([]);
  });
});

describe('page titles', () => {
  it('follow one template', () => {
    expect(pageTitle('FAQ')).toBe('FAQ | Unstream');
  });

  it('fit in a search result', () => {
    const tooLong = [DEFAULT_PAGE_TITLE, ...PAGES.map(page => pageTitle(page.name))].filter(t => t.length > 60);
    expect(tooLong).toEqual([]);
  });

  it('are in sentence case', () => {
    // Only the first word, an acronym, a proper name, or the word after "Admin:" is capitalised.
    const allowed = new Set(['FAQ', 'AI', 'Unstream', 'Bandcamp']);
    const titleCased = PAGES.map(page => page.name).filter(name =>
      name
        .replace(/^Admin: /, '')
        .split(' ')
        .slice(1)
        .some(word => /^[A-Z]/.test(word) && !allowed.has(word)),
    );
    expect(titleCased).toEqual([]);
  });

  it('are different for every page that gets its own HTML file', () => {
    const titles = [DEFAULT_PAGE_TITLE, ...SHELL_PAGES.map(page => pageTitle(page.name))];
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('cover every route in main.tsx', () => {
    // A route left out of the table is served the homepage's title again, silently. Redirect
    // routes and child routes (no leading slash) render no page of their own.
    const main = readFileSync(join(WEB_DIR, 'src', 'main.tsx'), 'utf8');
    const routes = [...main.matchAll(/<Route path="(\/[^"]*)" element={<(\w+)/g)]
      .filter(([, , element]) => !/Redirect/.test(element))
      .map(([, path]) => path)
      .filter(path => path !== '/');
    const listed = new Set(PAGES.map(page => page.path));
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter(path => !listed.has(path))).toEqual([]);
  });
});

describe('page shells', () => {
  const faq = SHELL_PAGES.find(page => page.path === '/faq')!;
  const press = SHELL_PAGES.find(page => page.path === '/press')!;

  it('are written for static paths only, at the path Netlify serves them from', () => {
    expect(SHELL_PAGES.some(page => page.path.includes(':'))).toBe(false);
    expect(shellFileName('/faq')).toBe('faq.html');
    expect(shellFileName('/admin/merge')).toBe('admin/merge.html');
  });

  it("carry the page's title, description and canonical URL", () => {
    const html = renderPageShell(SHELL, press);
    expect(html).toContain('<title>Press kit | Unstream</title>');
    expect(html).toContain('<meta property="og:title" content="Press kit | Unstream" />');
    expect(html).toContain('<meta name="description" content="Boilerplate, facts,');
    expect(html).toContain('<meta property="og:url" content="https://unstream.stream/press" />');
    expect(html).toContain('<link rel="canonical" href="https://unstream.stream/press" />');
    expect(html).not.toContain(DEFAULT_PAGE_TITLE);
    expect(html).not.toContain(DEFAULT_PAGE_DESCRIPTION);
  });

  it('fall back to the default description', () => {
    expect(renderPageShell(SHELL, faq)).toContain(`<meta name="description" content="${DEFAULT_PAGE_DESCRIPTION}" />`);
  });

  it('escape what they write', () => {
    const html = renderPageShell(SHELL, { path: '/x', name: 'A "quoted" <name>' });
    expect(html).toContain('<title>A &quot;quoted&quot; &lt;name&gt; | Unstream</title>');
  });

  it('fail the build when index.html stops having a tag they replace', () => {
    const withoutTitle = SHELL.replace(/<title>[^<]*<\/title>/, '');
    expect(() => renderPageShell(withoutTitle, faq)).toThrow(/<title>/);
  });

  it('leave the shell itself without a canonical link', () => {
    // index.html answers every path that has no file of its own; a canonical there would point
    // all of them at the homepage.
    expect(SHELL).not.toContain('rel="canonical"');
  });
});
