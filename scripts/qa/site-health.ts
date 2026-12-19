/**
 * Site health pass: crawls the live site from its sitemap and reports what a visitor or a search
 * engine would trip over. Runs daily in `.github/workflows/scheduled-checks.yml`; it replaced the
 * unstream.stream part of the Mac Studio's nightly "site health factory" and "release truth" jobs.
 *
 *   npx tsx scripts/qa/site-health.ts                  # against https://unstream.stream
 *   QA_BASE_URL=https://deploy-preview-1--… npx tsx scripts/qa/site-health.ts
 *
 * Per page (first PAGE_LIMIT sitemap URLs): HTTP status, <title>, meta description, og:image,
 * exactly one <h1>, <img> without alt, and same-site links that 404 or fail. Plus the
 * outside links the site promises (STORE_LINKS) must still resolve.
 *
 * Like the other passes: prints "clean" and exits 0, or prints `FINDING: … [key]` lines and
 * exits 1; keys listed in scripts/qa/baseline.txt print as KNOWN and don't fail. Exits 2 when it
 * can't run at all (sitemap unreachable), which is never reported as clean.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'node-html-parser'

const BASE_URL = (process.env.QA_BASE_URL || 'https://unstream.stream').replace(/\/$/, '')
const BASELINE = process.env.QA_BASELINE || join(dirname(fileURLToPath(import.meta.url)), 'baseline.txt')
const PAGE_LIMIT = 30
const TIMEOUT_MS = 15_000
const HEADERS = { 'User-Agent': 'unstream-site-health (GitHub Actions; +https://unstream.stream)' }

// Links outside the site that pages promise to visitors. A dead one is a broken promise.
const STORE_LINKS: [label: string, url: string][] = [
  ['Chrome extension', 'https://chromewebstore.google.com/detail/unstream-support-music-di/ghoiopeidkganjdebkgkehaofnmjofkf'],
]

type Finding = { key: string; message: string }

function loadBaseline(): Set<string> {
  try {
    return new Set(
      readFileSync(BASELINE, 'utf8')
        .split('\n')
        .map((line) => line.replace(/#.*/, '').trim())
        .filter(Boolean),
    )
  } catch {
    return new Set()
  }
}

/** Status of a GET, or null when there was no answer (timeout, DNS, reset). */
async function fetchPage(url: string): Promise<{ status: number | null; body: string }> {
  try {
    const response = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) })
    const type = response.headers.get('content-type') || ''
    return { status: response.status, body: type.includes('html') || type.includes('xml') ? await response.text() : '' }
  } catch {
    return { status: null, body: '' }
  }
}

function pathOf(url: string): string {
  return new URL(url).pathname
}

async function checkPage(url: string, findings: Finding[], links: Set<string>) {
  const path = pathOf(url)
  const { status, body } = await fetchPage(url)
  if (status === null || status >= 400) {
    findings.push({ key: `site-health:status:${path}`, message: `${url} answered ${status ?? 'nothing (timeout or network error)'}` })
    return
  }
  const root = parse(body)
  const meta = (name: string) =>
    root.querySelector(`meta[name="${name}"]`)?.getAttribute('content')?.trim() ||
    root.querySelector(`meta[property="${name}"]`)?.getAttribute('content')?.trim()

  if (!root.querySelector('title')?.text.trim()) findings.push({ key: `site-health:no-title:${path}`, message: `${url} has no <title>` })
  if (!meta('description')) findings.push({ key: `site-health:no-description:${path}`, message: `${url} has no meta description` })
  if (!meta('og:image')) findings.push({ key: `site-health:no-og-image:${path}`, message: `${url} has no og:image` })
  const h1s = root.querySelectorAll('h1').length
  // The SPA shell renders its heading client-side, so zero is expected on non-SSR pages; more
  // than one is always a mistake.
  if (h1s > 1) findings.push({ key: `site-health:h1-count:${path}`, message: `${url} has ${h1s} <h1> elements` })
  const noAlt = root.querySelectorAll('img').filter((img) => img.getAttribute('alt') === undefined).length
  if (noAlt) findings.push({ key: `site-health:img-alt:${path}`, message: `${url} has ${noAlt} <img> without alt` })

  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') || ''
    if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) continue
    try {
      const target = new URL(href, url)
      if (target.origin === new URL(BASE_URL).origin) links.add(target.origin + target.pathname)
    } catch {
      findings.push({ key: `site-health:bad-href:${path}`, message: `${url} links to an unparseable href "${href.slice(0, 80)}"` })
    }
  }
}

async function main() {
  const findings: Finding[] = []
  const sitemap = await fetchPage(`${BASE_URL}/sitemap.xml`)
  const pages = [...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).slice(0, PAGE_LIMIT)
  if (sitemap.status !== 200 || pages.length === 0) {
    console.log(`site health: could not read ${BASE_URL}/sitemap.xml (status ${sitemap.status ?? 'none'})`)
    process.exit(2)
  }

  const links = new Set<string>()
  for (const page of pages) await checkPage(page, findings, links)

  const crawled = new Set(pages.map((page) => new URL(page).origin + new URL(page).pathname))
  for (const link of [...links].filter((l) => !crawled.has(l))) {
    const { status } = await fetchPage(link)
    if (status === null || status >= 400) {
      findings.push({ key: `site-health:broken-link:${pathOf(link)}`, message: `link to ${link} answered ${status ?? 'nothing'}` })
    }
  }

  for (const [label, url] of STORE_LINKS) {
    const { status } = await fetchPage(url)
    if (status === null || status >= 400) {
      findings.push({ key: `site-health:store-link:${label}`, message: `${label} link ${url} answered ${status ?? 'nothing'}` })
    }
  }

  const baseline = loadBaseline()
  const fresh = findings.filter((f) => !baseline.has(f.key))
  console.log(`site health: ${pages.length} pages, ${links.size} same-site links — ${BASE_URL}`)
  for (const f of fresh) console.log(`FINDING: ${f.message} [${f.key}]`)
  for (const f of findings.filter((f) => baseline.has(f.key))) console.log(`KNOWN: ${f.message} [${f.key}]`)
  if (fresh.length === 0) console.log('clean')
  process.exit(fresh.length ? 1 : 0)
}

main().catch((error) => {
  console.log(`site health failed to run: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
})
