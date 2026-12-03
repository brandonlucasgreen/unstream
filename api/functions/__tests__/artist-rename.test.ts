import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSameName, nameBelongsToAnotherArtist, slugIsAnotherArtistsAlias } from '../artist-rename';

// A claim proves one artist. The profile editor used to let a claimed artist take any name and
// any free address, so one cheap claim could be renamed into a well-known artist and shown
// first, with its own payment links, to everyone searching that name. These pin what is refused
// and what is only a different spelling of the same name.

describe('isSameName', () => {
  it('treats case, spacing, punctuation and accents as the same name', () => {
    expect(isSameName('kidlightbulbs', 'Kid Lightbulbs')).toBe(true);
    expect(isSameName('Sigur Ros', 'Sigur Rós')).toBe(true);
    expect(isSameName('AC/DC', 'ACDC')).toBe(true);
    expect(isSameName('ひとひら', 'ひとひら ')).toBe(true);
  });

  it('knows a different name when it sees one', () => {
    expect(isSameName('My Band', 'Big Thief')).toBe(false);
    expect(isSameName('Kid Lightbulbs', 'Kid Lightbulb')).toBe(false);
    // Non-Latin names are compared by their own letters, not reduced to nothing.
    expect(isSameName('ひとひら', '坂本龍一')).toBe(false);
    expect(isSameName('!!!', '???')).toBe(false);
    expect(isSameName('The National', 'National')).toBe(false);
  });
});

/** A client whose `artists` and `artist_slug_aliases` reads answer with the given rows. */
function clientAnswering(result: { data: unknown; error: { message: string } | null }) {
  const seen: Record<string, unknown[]> = {};
  const chain = {
    select: () => chain,
    ilike: (...args: unknown[]) => ((seen.ilike = args), chain),
    neq: (...args: unknown[]) => ((seen.neq = args), chain),
    eq: (...args: unknown[]) => ((seen.eq = args), chain),
    limit: () => Promise.resolve(result),
    maybeSingle: () => Promise.resolve(result),
  };
  return { client: { from: () => chain } as unknown as SupabaseClient, seen };
}

describe('nameBelongsToAnotherArtist', () => {
  it('refuses a name another artist row has, leaving the artist\'s own row out', async () => {
    const { client, seen } = clientAnswering({ data: [{ id: 'other' }], error: null });
    expect(await nameBelongsToAnotherArtist(client, 'me', 'Big Thief')).toBe(true);
    expect(seen.ilike).toEqual(['name', 'Big Thief']);
    expect(seen.neq).toEqual(['id', 'me']);
  });

  it('allows a name nobody else has', async () => {
    const { client } = clientAnswering({ data: [], error: null });
    expect(await nameBelongsToAnotherArtist(client, 'me', 'A Brand New Name')).toBe(false);
  });

  it('matches the name exactly: a % or _ in it is not a wildcard', async () => {
    const { client, seen } = clientAnswering({ data: [], error: null });
    await nameBelongsToAnotherArtist(client, 'me', '100%_real');
    expect(seen.ilike).toEqual(['name', '100\\%\\_real']);
  });

  it('throws when the database cannot answer, so "could not check" never reads as "free"', async () => {
    const { client } = clientAnswering({ data: null, error: { message: 'timeout' } });
    await expect(nameBelongsToAnotherArtist(client, 'me', 'Big Thief')).rejects.toThrow('timeout');
  });
});

describe('slugIsAnotherArtistsAlias', () => {
  it('refuses an address that used to be another artist\'s', async () => {
    const { client } = clientAnswering({ data: { artist_id: 'other' }, error: null });
    expect(await slugIsAnotherArtistsAlias(client, 'me', 'big-thief')).toBe(true);
  });

  it('allows an artist back to an address that used to be their own, and a free one', async () => {
    const own = clientAnswering({ data: { artist_id: 'me' }, error: null });
    expect(await slugIsAnotherArtistsAlias(own.client, 'me', 'my-old-slug')).toBe(false);
    const free = clientAnswering({ data: null, error: null });
    expect(await slugIsAnotherArtistsAlias(free.client, 'me', 'brand-new')).toBe(false);
  });
});
