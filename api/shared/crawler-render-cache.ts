// In-isolate memory cache for crawler-only SSR renders (artist-page-static, u-handle).
//
// Those two renderers answer crawlers with server HTML and hand real browsers to the SPA, so
// they can never opt into Netlify's CDN cache: the cache key is the URL, and people would be
// served the crawler render (api/edge/CLAUDE.md). What they can do is remember each finished
// render inside the edge isolate — a warm instance answers the same page's crawler traffic
// from memory instead of re-running its Supabase queries. The short TTL bounds staleness on
// its own, because the CDN purges (Cache-Tag) cannot reach isolate memory.
//
// Only fully successful 200 renders are stored — never a 404, a redirect or an SPA fallback:
// an artist someone just created would re-crawl into the cached miss ("never cache
// uncertainty"). Callers keep that rule by reaching remember() only on their success paths.

type CachedRender = { body: string; headers: Record<string, string>; at: number };

const TTL_MS = 5 * 60_000;
const MAX_RENDERS = 128;

const renders = new Map<string, CachedRender>();

/** The remembered render for a crawler URL, or null when there isn't a fresh one. */
export function cachedCrawlerRender(key: string): Response | null {
  const hit = renders.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    renders.delete(key);
    return null;
  }
  return new Response(hit.body, { status: 200, headers: hit.headers });
}

/** Remember a finished 200 render. Only call this with a page every crawler may be served. */
export function rememberCrawlerRender(key: string, body: string, headers: Record<string, string>): void {
  // Delete first so a refresh moves the key to the end of the eviction order.
  renders.delete(key);
  if (renders.size >= MAX_RENDERS) {
    const oldest = renders.keys().next().value;
    if (oldest !== undefined) renders.delete(oldest);
  }
  renders.set(key, { body, headers, at: Date.now() });
}

/** Empty the cache. For tests only. */
export function clearCrawlerRenders(): void {
  renders.clear();
}
