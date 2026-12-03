import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The search cache is shared by everyone, so its keys have to be one-to-one with what was
// searched, and clearing an artist's entries must touch only that artist's.

const redis = { del: vi.fn(), scan: vi.fn() };
vi.mock('../redis', () => ({
  getRedis: () => redis,
  reportRedisFailure: vi.fn(),
}));

import { ARTIST_CACHE_PLATFORMS, artistCacheKey, cacheDeleteByArtist } from '../cache';

beforeEach(() => {
  vi.clearAllMocks();
  redis.del.mockResolvedValue(1);
});

describe('artistCacheKey', () => {
  it('keeps the key an ordinary search has always had', () => {
    expect(artistCacheKey('mirlo', '  Radio  Head ')).toBe('artist:mirlo:radio_head');
  });

  it('gives a search with a real underscore a key of its own', () => {
    // Sent upstream as different searches, so one must not answer for the other.
    expect(artistCacheKey('mirlo', 'radio_head')).not.toBe(artistCacheKey('mirlo', 'radio head'));
    expect(artistCacheKey('mirlo', 'radio%5fhead')).not.toBe(artistCacheKey('mirlo', 'radio_head'));
  });
});

describe('cacheDeleteByArtist', () => {
  it('deletes that artist\'s keys by name, in one command, without scanning', async () => {
    await cacheDeleteByArtist('Kid Lightbulbs');
    expect(redis.scan).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledOnce();
    expect(redis.del.mock.calls[0]).toEqual(ARTIST_CACHE_PLATFORMS.map(p => `artist:${p}:kid_lightbulbs`));
  });

  it('treats a name made of pattern characters as a name', async () => {
    // A claimed artist can name themselves anything. `*` used to be pasted into a SCAN pattern
    // and matched every artist's entries.
    await cacheDeleteByArtist('*');
    expect(redis.scan).not.toHaveBeenCalled();
    expect(redis.del.mock.calls[0]).toEqual(ARTIST_CACHE_PLATFORMS.map(p => `artist:${p}:*`));
  });
});

describe('ARTIST_CACHE_PLATFORMS', () => {
  it('lists every platform artistCacheKey is called with, so a purge misses none', () => {
    const root = join(__dirname, '..', '..');
    const files = ['functions', 'search'].flatMap(dir =>
      readdirSync(join(root, dir))
        .filter(name => name.endsWith('.ts'))
        .map(name => join(root, dir, name)),
    );
    const used = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(/artistCacheKey\('([^']+)'/g)) used.add(match[1]);
    }
    expect([...used].sort()).toEqual([...ARTIST_CACHE_PLATFORMS].sort());
  });
});
