// GET /api/analytics/traffic?from=YYYY-MM-DD&to=YYYY-MM-DD
// Admin-only: website traffic from GoatCounter for the same range as the search dashboard
// (analytics-range.ts), so /admin/analytics can show visitors beside searches.
//
// A separate endpoint from analytics-dashboard.ts on purpose: GoatCounter is a third party, and
// its being down or unconfigured must not take the search numbers with it. The page asks both
// at once and renders each on its own.
//
// Requires GOATCOUNTER_API_TOKEN, a token from GoatCounter's Settings → API with the "Read
// statistics" permission. Without it this answers `{ configured: false }` and the page says so.
//
// Not cached. It is three requests per admin page load, up to six while GoatCounter is throwing
// one of its intermittent 404s and a call retries once, well inside GoatCounter's API limits, and
// caching it would spend metered Redis commands to save almost nothing.
//
// GoatCounter counts *visitors* (unique per page per day), not pageviews, and its daily
// series follows the GoatCounter site's own timezone setting, where app_events days are UTC.
// The range total is the UTC one (`total_utc`), so the headline matches the search range.

import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { isUrlHostnameAllowed } from './middleware';
import { bucketStart, datesInRange, parseAnalyticsRange, type AnalyticsRange } from './analytics-range';
import { Sentry, withSentry } from '../lib/sentry';

const GOATCOUNTER_API = 'https://unstream.goatcounter.com/api/v0';
const UPSTREAM_TIMEOUT_MS = 8000;
const TOP_LIMIT = 10;

// The fields we read of GoatCounter's responses (handlers/api.go in arp242/goatcounter).
interface TotalResponse {
  total_utc: number;
  stats: { day: string; daily: number }[];
}
interface HitsResponse {
  hits: { path: string; title: string; event: boolean; count: number }[];
}
interface RefsResponse {
  stats: { name: string; count: number }[];
}

// A goatcounter() call, one retry included, stays inside the function's 10-second limit: the
// first attempt gets the full UPSTREAM_TIMEOUT_MS, a retry whatever is left of CALL_BUDGET_MS.
const CALL_BUDGET_MS = 8000;
const RETRY_FLOOR_MS = 1500;
// GoatCounter's edge intermittently answers a valid, authenticated call with a 404 and an HTML
// error page — UNSTREAM-WEB-24, 17 events since 2026-10-27: the routes this file calls all exist
// (an unsigned request gets 401, not 404), the token is right, the same calls succeed most
// days, and the failing endpoint changes (/stats/hits one day, /stats/toprefs another). A blip
// on their side, not a route or permission problem on ours, so each call gets one retry. 404
// sits in this set, uniquely, for that reason; statuses that mean we asked wrong (400, 401,
// 403) and network errors are not retried.
const RETRYABLE_STATUSES = new Set([404, 408, 429, 500, 502, 503, 504]);

async function goatcounter<T>(path: string, token: string, timeoutMs = UPSTREAM_TIMEOUT_MS, retried = false): Promise<T> {
  const url = `${GOATCOUNTER_API}${path}`;
  const started = Date.now();
  if (!isUrlHostnameAllowed(url)) {
    throw new Error('GoatCounter host is not on the outbound allowlist');
  }
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!retried && RETRYABLE_STATUSES.has(res.status)) {
    return goatcounter<T>(path, token, Math.max(RETRY_FLOOR_MS, CALL_BUDGET_MS - (Date.now() - started)), true);
  }
  if (!res.ok) {
    // GoatCounter says why in `error` (a string) or `errors` (field → messages), e.g. "requires
    // stats permissions" for a token made without "Read statistics". Without it, a 403 and a 400
    // read the same. It never echoes the token. Other answers are an HTML error page — served
    // even with Accept: application/json — whose text carries the reason ("error 404: …", or an
    // <h1>); until it was read, every such failure, the 404 blips above included, reached
    // Sentry as "no detail".
    const text = await res.text().catch(() => '');
    let reason = 'no detail';
    try {
      const body = JSON.parse(text) as { error?: string; errors?: Record<string, string[]> } | null;
      if (body && typeof body === 'object') {
        reason = body.error ?? (body.errors ? JSON.stringify(body.errors) : 'no detail');
      }
    } catch { /* an HTML error page, not JSON */ }
    if (reason === 'no detail') {
      reason = text.match(/error \d+:\s*([^<\n]+)/i)?.[1]?.replace(/\s+/g, ' ').trim()
        ?? text.match(/<h1>\s*([^<]+?)\s*<\/h1>/i)?.[1]?.trim()
        ?? 'no detail';
    }
    throw new Error(`GoatCounter ${path.split('?')[0]} responded ${res.status}: ${reason.slice(0, 200)}`);
  }
  return res.json() as Promise<T>;
}

// The same buckets as the search chart (a day, or a week past 92 days), every one pre-filled so
// a day GoatCounter left out reads as zero rather than vanishing.
function visitorChart(range: AnalyticsRange, days: TotalResponse['stats']) {
  const buckets = new Map<string, number>();
  for (const date of datesInRange(range)) buckets.set(bucketStart(date, range), 0);
  for (const { day, daily } of days) {
    const key = bucketStart(day, range);
    if (buckets.has(key)) buckets.set(key, buckets.get(key)! + daily);
  }
  return [...buckets].map(([date, visitors]) => ({ date, visitors }));
}

async function fetchTraffic(range: AnalyticsRange, token: string) {
  // GoatCounter's end is inclusive, so the range ends on the last second of `to`.
  const params = new URLSearchParams({
    start: range.since,
    end: `${range.to}T23:59:59Z`,
  });
  const [total, hits, refs] = await Promise.all([
    goatcounter<TotalResponse>(`/stats/total?${params}`, token),
    // Twice the limit because events (the /go/… and /search counters the web app sends) are in
    // the same list as pages; they're filtered out below.
    goatcounter<HitsResponse>(`/stats/hits?${params}&limit=${TOP_LIMIT * 2}`, token),
    goatcounter<RefsResponse>(`/stats/toprefs?${params}&limit=${TOP_LIMIT}`, token),
  ]);

  return {
    configured: true as const,
    visitors: total.total_utc,
    chart: visitorChart(range, total.stats || []),
    top_pages: (hits.hits || [])
      .filter(h => !h.event)
      .slice(0, TOP_LIMIT)
      .map(h => ({ path: h.path, title: h.title, visitors: h.count })),
    // An empty name is GoatCounter's bucket for visits that sent no referrer.
    top_referrers: (refs.stats || []).map(r => ({ name: r.name || '(direct)', visitors: r.count })),
  };
}

async function handleRequest({ query }: SignedInRequest): Promise<EndpointResult> {
  const range = parseAnalyticsRange(query);
  if ('error' in range) {
    return { status: 400, body: { error: range.error } };
  }

  const token = process.env.GOATCOUNTER_API_TOKEN;
  if (!token) {
    return { status: 200, body: { configured: false } };
  }

  try {
    const traffic = await fetchTraffic(range, token);
    return { status: 200, body: traffic };
  } catch (err) {
    // Loud, not empty: a GoatCounter failure must read as "couldn't ask", never as zero visitors.
    // A timeout or network failure carries only its name ("TimeoutError") worth showing.
    const message = err instanceof Error ? (err.message.startsWith('GoatCounter') ? err.message : `${err.name}: ${err.message}`) : String(err);
    console.error('[Analytics Traffic] GoatCounter failed:', message);
    Sentry.captureMessage('GoatCounter traffic fetch failed', {
      level: 'warning',
      extra: { message },
      tags: { context: 'analytics.traffic' },
    });
    // The reason goes back to the page: this endpoint is admin-only, and "502" alone sends the
    // admin to Sentry to find out which setting is wrong.
    return {
      status: 502,
      body: { error: 'GoatCounter did not answer', detail: message },
    };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "admin only: the admin's own tools" },
  cors: 'site',
  methods: ['GET'],
  auth: 'admin',
  jsonBody: false,
}, handleRequest));
