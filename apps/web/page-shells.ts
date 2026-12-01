// One copy of the built index.html per page, with that page's title, description and canonical URL
// written into the raw HTML.
//
// The SPA titles a page only once its JavaScript runs, so anything that reads the HTML as served —
// link previews, most SEO crawlers, the first pass of Google's — saw the homepage's title and
// description on every URL. Netlify serves `/faq` from `faq.html` before it reaches the SPA
// catch-all in netlify.toml, so writing `faq.html` is enough; the file is the same SPA with a
// different <head>, not a second renderer. Routes with a `:param` can't have a file per value;
// the ones that need crawler HTML have edge functions (api/edge/CLAUDE.md).
//
// The titles and descriptions come from src/data/seo.ts, the same table the SPA reads on an
// in-app navigation, so the two can't disagree. Kept out of vite.config.ts so a test can run it.

import type { Plugin } from 'vite'
import { escapeHtml } from '../../api/shared/html.ts'
import { DEFAULT_PAGE_DESCRIPTION, PAGES, pageTitle, type PageMeta } from './src/data/seo.ts'

const ORIGIN = 'https://unstream.stream'

/** Pages that get a file: every listed path without a `:param`. */
export const SHELL_PAGES: PageMeta[] = PAGES.filter(page => !page.path.includes(':'))

/** `/admin/merge` → `admin/merge.html`. */
export function shellFileName(path: string): string {
  return `${path.slice(1)}.html`
}

// Replaces exactly one match, and fails the build otherwise: if index.html's tags change shape,
// a silent no-op would ship every page with the homepage's title again.
function replaceOnce(html: string, pattern: RegExp, replacement: string, what: string): string {
  const matches = html.match(new RegExp(pattern.source, 'g')) ?? []
  if (matches.length !== 1) {
    throw new Error(`page-shells: expected one ${what} in index.html, found ${matches.length}`)
  }
  return html.replace(pattern, () => replacement)
}

/** The built index.html with one page's head. */
export function renderPageShell(indexHtml: string, page: PageMeta): string {
  const title = escapeHtml(pageTitle(page.name))
  const description = escapeHtml(page.description ?? DEFAULT_PAGE_DESCRIPTION)
  const url = `${ORIGIN}${page.path}`

  let html = indexHtml
  html = replaceOnce(html, /<title>[^<]*<\/title>/, `<title>${title}</title>`, '<title>')
  html = replaceOnce(html, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${description}" />`, 'description')
  html = replaceOnce(html, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${title}" />`, 'og:title')
  html = replaceOnce(html, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${description}" />`, 'og:description')
  // The shell has no canonical link on purpose: it is served for every path without a file of its
  // own, and one there would point all of them at the homepage. A page's own file can have one.
  html = replaceOnce(html, /<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${url}" />\n    <link rel="canonical" href="${url}" />`, 'og:url')
  return html
}

export function pageShells(): Plugin {
  return {
    name: 'unstream-page-shells',
    apply: 'build',
    // After Vite's own HTML plugin, so index.html already carries the hashed script and style tags.
    enforce: 'post',
    generateBundle(_options, bundle) {
      const index = bundle['index.html']
      if (!index || index.type !== 'asset' || typeof index.source !== 'string') {
        throw new Error('page-shells: index.html is missing from the bundle')
      }
      for (const page of SHELL_PAGES) {
        this.emitFile({
          type: 'asset',
          fileName: shellFileName(page.path),
          source: renderPageShell(index.source, page),
        })
      }
    },
  }
}
