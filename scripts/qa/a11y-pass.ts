/**
 * Accessibility pass: runs axe-core (WCAG 2.0/2.1/2.2 A+AA) over a handful of key pages in two
 * variants — desktop + light theme, and mobile + dark theme (the site's default; it follows
 * prefers-color-scheme). Prints "clean" and exits 0, or prints findings and exits 1. Findings
 * listed in scripts/qa/baseline.txt are printed as KNOWN and don't fail the pass.
 *
 *   npx tsx scripts/qa/a11y-pass.ts                 # against the live site
 *   QA_BASE_URL=http://localhost:4173 QA_API_ORIGIN=https://unstream.stream \
 *     npx tsx scripts/qa/a11y-pass.ts               # against a local `vite preview` (what CI does)
 *
 * QA_API_ORIGIN: when set, the page's /api/* GET requests are answered by that origin instead of
 * QA_BASE_URL. `vite preview` serves only the built SPA, so this is what gives a PR build real
 * search results and artist data to render. Every other /api/* method gets an empty 204, so a
 * check run never writes to production (analytics events, saves).
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type BrowserContextOptions, type Page } from 'playwright'

const BASE_URL = (process.env.QA_BASE_URL || 'https://unstream.stream').replace(/\/$/, '')
const API_ORIGIN = process.env.QA_API_ORIGIN?.replace(/\/$/, '')
const BASELINE = process.env.QA_BASELINE || join(dirname(fileURLToPath(import.meta.url)), 'baseline.txt')

const PAGES: [name: string, path: string][] = [
  ['home', '/'],
  ['search', '/?q=radiohead'],
  ['artist', '/a/bloodless-girls'],
  ['login', '/login'],
  ['settings', '/settings'],
  ['tip', '/tip'],
]
const VARIANTS: Record<string, BrowserContextOptions> = {
  'desktop-light': { viewport: { width: 1280, height: 800 }, colorScheme: 'light' },
  'mobile-dark': {
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    colorScheme: 'dark',
  },
}
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const MAX_TARGETS = 8 // sample selectors listed per finding group
// How long to wait for the page to go quiet after `load`. A page that never does (a slow search,
// a long poll) is still audited as it stands, so a slow upstream can't fail the pass on its own.
const SETTLE_MS = 20_000

// axe comes from node_modules (pinned in package-lock), injected from disk: the site's own CSP
// would block it from a CDN, and a bundled copy can't change under us between runs.
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')

interface Contrast { fg: string; bg: string; ratio: number; expected: string }
interface AxeNode { target: string; contrast: Contrast | null; summary: string }
interface AxeViolation { id: string; impact: string; help: string; helpUrl: string; nodes: AxeNode[] }
interface Result { impact: string; help: string; url: string; nodes: [variant: string, node: AxeNode][] }

// Per node, keep what a fixer needs: the selector, and for contrast failures the colors and ratio
// axe measured, otherwise axe's one-line failure summary.
async function runAxe(page: Page): Promise<AxeViolation[]> {
  return page.evaluate(async (tags) => {
    type AxeCheck = { data?: { contrastRatio?: number; fgColor: string; bgColor: string; expectedContrastRatio: string } }
    type AxeRun = (context: unknown, options: object) => Promise<{
      violations: { id: string; impact: string; help: string; helpUrl: string;
        nodes: { target?: string[]; any: AxeCheck[]; failureSummary?: string }[] }[]
    }>
    // This function runs in the page; scripts/ compiles without DOM types, hence globalThis.
    const page = globalThis as unknown as { axe: { run: AxeRun }; document: unknown }
    const r = await page.axe.run(page.document, { runOnly: { type: 'tag', values: tags } })
    return r.violations.map((v) => ({
      id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl,
      nodes: v.nodes.map((n) => {
        const d = n.any.find((c) => c.data?.contrastRatio)?.data
        return {
          target: (n.target || []).join(' '),
          contrast: d ? { fg: d.fgColor, bg: d.bgColor, ratio: d.contrastRatio!, expected: d.expectedContrastRatio } : null,
          summary: (n.failureSummary || '').split('\n').slice(1, 2).join('').trim(),
        }
      }),
    }))
  }, TAGS)
}

async function auditPage(page: Page, url: string): Promise<AxeViolation[]> {
  await page.goto(url, { waitUntil: 'load', timeout: 45_000 })
  const settled = await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).then(() => true, () => false)
  if (!settled) console.log(`note: ${url} still loading after ${SETTLE_MS / 1000}s — audited as it stood`)
  await page.addScriptTag({ content: AXE_SOURCE })
  return runAxe(page)
}

function loadBaseline(): Set<string> {
  try {
    return new Set(readFileSync(BASELINE, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean))
  } catch {
    return new Set()
  }
}

async function main() {
  const results = new Map<string, Result>() // key "page\trule"
  const loadErrors: [page: string, variant: string, error: string][] = []

  const browser = await chromium.launch()
  for (const [variant, options] of Object.entries(VARIANTS)) {
    // The service worker would answer requests from its own cache instead of the build under test.
    const context = await browser.newContext({ ...options, serviceWorkers: 'block' })
    if (API_ORIGIN) {
      await context.route(`${BASE_URL}/api/**`, async (route) => {
        const request = route.request()
        if (request.method() !== 'GET') return route.fulfill({ status: 204 })
        const { pathname, search } = new URL(request.url())
        await route.fulfill({ response: await route.fetch({ url: `${API_ORIGIN}${pathname}${search}` }) })
      })
    }
    const page = await context.newPage()
    for (const [name, path] of PAGES) {
      let violations: AxeViolation[] | null = null
      // One retry: a single dropped connection shouldn't read as a broken page.
      for (let attempt = 1; attempt <= 2 && !violations; attempt++) {
        try {
          violations = await auditPage(page, BASE_URL + path)
        } catch (e) {
          if (attempt === 2) loadErrors.push([name, variant, e instanceof Error ? e.name + ': ' + e.message.split('\n')[0] : String(e)])
        }
      }
      for (const v of violations || []) {
        const key = `${name}\t${v.id}`
        const r = results.get(key) || { impact: v.impact, help: v.help, url: v.helpUrl, nodes: [] }
        r.nodes.push(...v.nodes.map((n): [string, AxeNode] => [variant, n]))
        results.set(key, r)
      }
    }
    await context.close()
  }
  await browser.close()

  const baseline = loadBaseline()
  type Item = { page: string; rule: string; key: string; r?: Result; error?: string }
  const items: Item[] = [
    ...[...results].map(([k, r]) => {
      const [page, rule] = k.split('\t')
      return { page, rule, key: `a11y:${rule}:${page}`, r }
    }),
    ...loadErrors.map(([page, variant, error]) => ({ page, rule: 'load-error', key: `a11y:load-error:${page}`, error: `${variant}: ${error}` })),
  ]
  if (items.length === 0) {
    console.log('clean')
    return 0
  }

  const order: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 }
  items.sort((a, b) => (order[a.r?.impact ?? ''] ?? 4) - (order[b.r?.impact ?? ''] ?? 4) || (b.r?.nodes.length ?? 0) - (a.r?.nodes.length ?? 0))
  const fresh = items.filter((i) => !baseline.has(i.key))
  const known = items.filter((i) => baseline.has(i.key))

  const report = (i: Item, label: string) => {
    if (!i.r) {
      console.log(`\n${label}: ${i.page} — page failed to load or axe failed (${i.error}) [${i.key}]`)
      return
    }
    const { r } = i
    console.log(`\n${label}: ${i.rule} [${r.impact}] on ${i.page} — ${r.nodes.length} node(s) [${i.key}]`)
    console.log(`  ${r.help} — ${r.url}`)
    if (i.rule === 'color-contrast') {
      // Group by color pair: nodes sharing a pair usually share one CSS token, which is where the fix belongs.
      const groups = new Map<string, string[]>()
      for (const [variant, n] of r.nodes) {
        const c = n.contrast
        const g = c ? `${variant}: ${c.fg} on ${c.bg} = ${c.ratio}:1 (needs ${c.expected})` : `${variant}: (no contrast data)`
        groups.set(g, [...(groups.get(g) || []), n.target])
      }
      for (const [g, targets] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
        console.log(`  ${g} × ${targets.length}`)
        for (const t of targets.slice(0, MAX_TARGETS)) console.log(`      ${t}`)
        if (targets.length > MAX_TARGETS) console.log(`      … ${targets.length - MAX_TARGETS} more`)
      }
    } else {
      for (const [variant, n] of r.nodes.slice(0, MAX_TARGETS)) {
        console.log(`  ${variant}: ${n.target}` + (n.summary ? ` — ${n.summary}` : ''))
      }
      if (r.nodes.length > MAX_TARGETS) console.log(`  … ${r.nodes.length - MAX_TARGETS} more`)
    }
  }

  console.log(`AXE: ${fresh.length} new finding(s), ${known.length} known (baselined) — ${BASE_URL}`)
  for (const i of fresh) report(i, 'FINDING')
  for (const i of known) report(i, 'KNOWN')
  if (fresh.length === 0) console.log('\nclean (known findings only)')
  return fresh.length ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (e) => {
    // A browser that won't launch is a broken check, not a finding: exit 2 like a missing dependency.
    console.error(e)
    console.error('a11y pass could not run — is the browser installed? npx playwright install chromium')
    process.exit(2)
  },
)
