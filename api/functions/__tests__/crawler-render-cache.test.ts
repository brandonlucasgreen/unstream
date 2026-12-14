// The in-isolate render cache behind the crawler pages (artist-page-static, u-handle). What
// must hold: a remembered render replays as the same 200 with the same headers, staleness is
// bounded by the TTL (CDN purges cannot reach isolate memory, so the TTL is the only bound),
// and capacity can't grow without limit on a long-lived isolate.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  cachedCrawlerRender,
  rememberCrawlerRender,
  clearCrawlerRenders,
} from '../../shared/crawler-render-cache';

const HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Tag': 'artist-example',
};

describe('crawler render cache', () => {
  beforeEach(() => {
    clearCrawlerRenders();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null for a key nothing was remembered under', () => {
    expect(cachedCrawlerRender('/a/nobody')).toBeNull();
  });

  it('replays a remembered render with its body, headers and a 200', async () => {
    rememberCrawlerRender('/a/example', '<html>hello</html>', HEADERS);

    const replayed = cachedCrawlerRender('/a/example');
    expect(replayed).not.toBeNull();
    expect(replayed!.status).toBe(200);
    expect(await replayed!.text()).toBe('<html>hello</html>');
    expect(replayed!.headers.get('Cache-Tag')).toBe('artist-example');
  });

  it('expires a render after the TTL rather than serving it forever', () => {
    rememberCrawlerRender('/a/example', '<html>hello</html>', HEADERS);

    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);

    expect(cachedCrawlerRender('/a/example')).toBeNull();
  });

  it('evicts the oldest render when at capacity', () => {
    for (let i = 0; i < 128; i++) {
      rememberCrawlerRender(`/a/artist-${i}`, `<html>${i}</html>`, HEADERS);
    }
    rememberCrawlerRender('/a/one-more', '<html>new</html>', HEADERS);

    expect(cachedCrawlerRender('/a/artist-0')).toBeNull();
    expect(cachedCrawlerRender('/a/artist-127')).not.toBeNull();
    expect(cachedCrawlerRender('/a/one-more')).not.toBeNull();
  });
});
