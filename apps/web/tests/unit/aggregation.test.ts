import { describe, it, expect } from 'vitest';
import {
  aggregateResults,
  mergeStoredArtistsIntoResults,
  type PlatformResult,
  type AggregatedResult,
} from '../../../../api/functions/search-utils';

function makeBandcampResult(name: string, subdomain: string): PlatformResult {
  return {
    sourceId: 'bandcamp',
    name,
    type: 'artist',
    url: `https://${subdomain}.bandcamp.com`,
  };
}

function makeMirloResult(name: string, slug: string): PlatformResult {
  return {
    sourceId: 'mirlo',
    name,
    type: 'artist',
    url: `https://mirlo.space/${slug}`,
  };
}

describe('aggregateResults', () => {
  it('merges same-name Bandcamp + Mirlo into one result', () => {
    const results: PlatformResult[] = [
      makeBandcampResult('Kid Lightbulbs', 'kidlightbulbs'),
      makeMirloResult('Kid Lightbulbs', 'kidlightbulbs'),
    ];

    const aggregated = aggregateResults(results, 'kid lightbulbs');
    expect(aggregated).toHaveLength(1);
    expect(aggregated[0].platforms).toHaveLength(2);
    expect(aggregated[0].platforms.map(p => p.sourceId)).toContain('bandcamp');
    expect(aggregated[0].platforms.map(p => p.sourceId)).toContain('mirlo');
  });

  it('splits same-name artists on same platform with different URLs', () => {
    const results: PlatformResult[] = [
      makeBandcampResult('Matt Young', 'mattyoungmusictx'),
      makeBandcampResult('Matt Young', 'mattyoungmusic'),
    ];

    const aggregated = aggregateResults(results, 'matt young');
    expect(aggregated.length).toBeGreaterThanOrEqual(2);

    // Each should have exactly one Bandcamp platform
    const bandcampUrls = aggregated.map(
      r => r.platforms.find(p => p.sourceId === 'bandcamp')?.url
    );
    expect(bandcampUrls).toContain('https://mattyoungmusictx.bandcamp.com');
    expect(bandcampUrls).toContain('https://mattyoungmusic.bandcamp.com');
  });

  it('filters out search placeholder results', () => {
    const results: PlatformResult[] = [
      { sourceId: 'bandcamp', name: 'Search "test"', type: 'artist', url: 'https://test.bandcamp.com' },
      makeBandcampResult('Real Artist', 'realartist'),
    ];

    const aggregated = aggregateResults(results, 'test');
    expect(aggregated).toHaveLength(1);
    expect(aggregated[0].name).toBe('Real Artist');
  });

  it('sorts by text match score then platform count', () => {
    const results: PlatformResult[] = [
      makeBandcampResult('Not A Match', 'notamatch'),
      makeBandcampResult('Kid Lightbulbs', 'kidlightbulbs'),
      makeMirloResult('Kid Lightbulbs', 'kidlightbulbs'),
    ];

    const aggregated = aggregateResults(results, 'kid lightbulbs');
    expect(aggregated[0].name).toBe('Kid Lightbulbs');
  });

  it('preserves image URL from first result', () => {
    const results: PlatformResult[] = [
      { ...makeBandcampResult('Artist', 'artist'), imageUrl: 'https://img.com/photo.jpg' },
      makeMirloResult('Artist', 'artist'),
    ];

    const aggregated = aggregateResults(results, 'artist');
    expect(aggregated[0].imageUrl).toBe('https://img.com/photo.jpg');
  });
});

// ---------------------------------------------------------------------------
// mergeStoredArtistsIntoResults
// ---------------------------------------------------------------------------

describe('mergeStoredArtistsIntoResults', () => {
  const generic = (name: string): AggregatedResult => ({
    id: name.toLowerCase().replace(/\s/g, ''),
    name,
    type: 'artist',
    platforms: [{ sourceId: 'bandcamp', url: `https://${name.toLowerCase().replace(/\s/g, '')}.bandcamp.com` }],
    matchConfidence: 'verified',
  });

  // A claimed profile lists the artist's own Bandcamp — the link a live card must share to be
  // them (sameArtistByEvidence); the name alone never decides.
  const claimed = (name: string, slug: string, bandcamp = slug.replace(/-/g, '')): AggregatedResult => ({
    id: `claimed-${slug}`,
    name,
    type: 'artist',
    platforms: [
      { sourceId: 'officialsite', url: `https://${slug}.example.com` },
      { sourceId: 'bandcamp', url: `https://${bandcamp}.bandcamp.com/` },
    ],
    matchConfidence: 'claimed',
    claimedSlug: slug,
  });

  it('replaces a generic same-name result in place, keeping its position', () => {
    // The "lightbulbs" bug: the platforms built a generic Kid Lightbulbs card
    // that ignored the artist's own claimed profile.
    const results = [generic('Lightbulb Factory'), generic('Kid Lightbulbs')];
    const merged = mergeStoredArtistsIntoResults(results, [claimed('Kid Lightbulbs', 'kid-lightbulbs')], 'lightbulbs');
    expect(merged).toHaveLength(2);
    expect(merged[1].matchConfidence).toBe('claimed');
    expect(merged[1].claimedSlug).toBe('kid-lightbulbs');
  });

  it('appends a claimed artist the platforms missed entirely', () => {
    // The "blood" bug: Cloud Blood has a claimed page but no platform hit.
    const results = [generic('Blood')];
    const merged = mergeStoredArtistsIntoResults(results, [claimed('Cloud Blood', 'cloud-blood')], 'blood');
    expect(merged.map(r => r.name)).toEqual(['Blood', 'Cloud Blood']);
    expect(merged[1].matchConfidence).toBe('claimed');
  });

  it('puts an exact query match first', () => {
    const results = [generic('Kid Lightbulbs Tribute'), generic('Kid Lightbulbs')];
    const merged = mergeStoredArtistsIntoResults(results, [claimed('Kid Lightbulbs', 'kid-lightbulbs')], 'kid lightbulbs');
    expect(merged[0].claimedSlug).toBe('kid-lightbulbs');
    expect(merged).toHaveLength(2);
  });

  it('replaces article-variant names too', () => {
    const results = [generic('Argent Grub')];
    const merged = mergeStoredArtistsIntoResults(results, [claimed('The Argent Grub', 'the-argent-grub', 'argentgrub')], 'argent');
    expect(merged).toHaveLength(1);
    expect(merged[0].matchConfidence).toBe('claimed');
  });

  it("doesn't replace a same-name result that shares nothing with the claimed profile", () => {
    // Honeycrush (Brooklyn) claims their page; the live card is Honey Crush (Orlando).
    const results = [generic('Honey Crush')];
    const merged = mergeStoredArtistsIntoResults(results, [claimed('Honeycrush', 'honeycrush', 'honeycrush-online')], 'honeycrush');
    // Both stay: Orlando's card untouched, Brooklyn's claimed card beside it (first, as the
    // exact match on the query).
    expect(merged).toHaveLength(2);
    expect(merged).toContain(results[0]);
    expect(merged[0].claimedSlug).toBe('honeycrush');
  });

  it('dedupes when the exact and name-contains lookups find the same artist', () => {
    const kid = claimed('Kid Lightbulbs', 'kid-lightbulbs');
    const merged = mergeStoredArtistsIntoResults([], [kid, { ...kid }], 'kid lightbulbs');
    expect(merged).toHaveLength(1);
  });

  it('leaves unrelated results untouched', () => {
    const results = [generic('Radiohead')];
    const merged = mergeStoredArtistsIntoResults(results, [], 'radiohead');
    expect(merged).toEqual(results);
  });

  const known = (name: string, slug: string): AggregatedResult => ({
    id: `known-${slug}`,
    name,
    type: 'artist',
    platforms: [{ sourceId: 'bandcamp', url: `https://${slug.replace(/-/g, '')}.bandcamp.com` }],
    matchConfidence: 'verified',
    knownSlug: slug,
  });

  it('appends a known (previously-resolved) artist the platforms missed', () => {
    // The "patrick" bug: Patrick Hardy was persisted by past exact searches
    // but partial queries never consulted the artists table.
    const results = [generic('Patrick')];
    const merged = mergeStoredArtistsIntoResults(results, [known('Patrick Hardy', 'patrick-hardy')], 'patrick');
    expect(merged.map(r => r.name)).toEqual(['Patrick', 'Patrick Hardy']);
  });

  it('attaches a known slug to a live result without displacing it', () => {
    // The live pipeline just verified this result and wins on identity/freshness,
    // but its pre-generated /artist/ page slug is still worth surfacing.
    const live = generic('Patrick Hardy');
    const merged = mergeStoredArtistsIntoResults([live], [known('Patrick Hardy', 'patrick-hardy')], 'patrick');
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(live.id);
    expect(merged[0].knownSlug).toBe('patrick-hardy');
  });

  it('attaches a known slug through article-insensitive name matching too', () => {
    const live = generic('Argent Grub');
    // Same Bandcamp account as the live result, as a row persisted from an earlier search of
    // this artist would have; only the article differs. (A different account would be a
    // different artist — see the Honeycrush cases below.)
    const stored = { ...known('The Argent Grub', 'the-argent-grub'), platforms: live.platforms };
    const merged = mergeStoredArtistsIntoResults([live], [stored], 'argent');
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(live.id);
    expect(merged[0].knownSlug).toBe('the-argent-grub');
  });

  // Honeycrush (Brooklyn, a stored verified row) vs Honey Crush (Orlando, the probe's live
  // hit on honeycrush.bandcamp.com). Same normalized name, different Bandcamp accounts.
  describe('a same-name live result on a different Bandcamp account', () => {
    const known = (name: string, slug: string, bandcampUrl: string): AggregatedResult => ({
      id: `known-${slug}`,
      name,
      type: 'artist',
      platforms: [{ sourceId: 'bandcamp', url: bandcampUrl }],
      matchConfidence: 'verified',
      knownSlug: slug,
    });

    it("does not hand the stored artist's page to the stranger, and lists both", () => {
      const results = [generic('Honey Crush')]; // honeycrush.bandcamp.com
      const merged = mergeStoredArtistsIntoResults(
        results, [known('Honeycrush', 'honeycrush', 'https://honeyyycrush.bandcamp.com/')], 'honeycrush',
      );
      expect(merged.map(r => r.id)).toEqual(['honeycrush', 'known-honeycrush']);
      expect(merged[0].knownSlug).toBeUndefined();
    });

    it('does not let a claimed profile replace the stranger', () => {
      const claimedBrooklyn: AggregatedResult = {
        ...claimed('Honeycrush', 'honeycrush'),
        platforms: [{ sourceId: 'bandcamp', url: 'https://honeyyycrush.bandcamp.com/' }],
      };
      const merged = mergeStoredArtistsIntoResults([generic('Honey Crush')], [claimedBrooklyn], 'honeycrush');
      expect(merged).toHaveLength(2);
      expect(merged.some(r => r.name === 'Honey Crush' && r.matchConfidence === 'verified')).toBe(true);
    });

    it('still treats the same Bandcamp account as the same artist', () => {
      const merged = mergeStoredArtistsIntoResults(
        [generic('Honey Crush')], [known('Honey Crush', 'honey-crush', 'https://honeycrush.bandcamp.com')], 'honey crush',
      );
      expect(merged).toHaveLength(1);
      expect(merged[0].knownSlug).toBe('honey-crush');
    });
  });

  // Paracosm: the Los Angeles artist's live card comes only from MusicBrainz, which has no photos;
  // their stored row (xparacosm) holds their Bandcamp photo.
  describe('the stored photo', () => {
    const PHOTO = 'https://f4.bcbits.com/img/0040943917_23.jpg';
    const stored: AggregatedResult = {
      id: 'known-xparacosm',
      name: 'paracosm',
      type: 'artist',
      platforms: [{ sourceId: 'bandcamp', url: 'https://xparacosm.bandcamp.com/' }],
      matchConfidence: 'verified',
      knownSlug: 'xparacosm',
      imageUrl: PHOTO,
    };
    const liveLA: AggregatedResult = {
      id: 'mb-paracosm-7b677a62',
      name: 'paracosm',
      type: 'artist',
      platforms: [{ sourceId: 'bandcamp', url: 'https://xparacosm.bandcamp.com/' }],
      matchConfidence: 'verified',
    };
    const sofia: AggregatedResult = { ...generic('Paracosm'), imageUrl: 'https://f4.bcbits.com/img/0018436078_23.jpg' };

    it('fills a live card with none, alongside the slug', () => {
      const merged = mergeStoredArtistsIntoResults([sofia, liveLA], [stored], 'paracosm');
      expect(merged).toHaveLength(2);
      expect(merged[1]).toMatchObject({ id: liveLA.id, knownSlug: 'xparacosm', imageUrl: PHOTO });
      // Sofia is on another Bandcamp account: their own photo stays, and they get nothing of LA's.
      expect(merged[0]).toEqual(sofia);
    });

    it('matches a stored row with no Bandcamp to its card by the address it was saved at', () => {
      // Orlando has no Bandcamp, so nothing but the address says which card the row is. Without
      // this the row would be appended as a second Orlando card on every search.
      const orlandoLive: AggregatedResult = {
        id: 'mb-paracosm', name: 'Paracosm', type: 'artist', matchConfidence: 'verified',
        platforms: [{ sourceId: 'officialsite', url: 'https://paracosmtheband.com/' }],
        location: { city: 'Orlando' },
      };
      const orlandoRow: AggregatedResult = { ...orlandoLive, id: 'known-paracosm-orlando', knownSlug: 'paracosm-orlando', location: undefined };
      const merged = mergeStoredArtistsIntoResults([sofia, liveLA, orlandoLive], [orlandoRow], 'paracosm');

      expect(merged).toHaveLength(3);
      expect(merged[2]).toMatchObject({ id: 'mb-paracosm', knownSlug: 'paracosm-orlando' });
      // ...and not to Sofia, whose own Bandcamp makes them someone else.
      expect(merged[0].knownSlug).toBeUndefined();
    });

    it("never replaces a live card's own photo", () => {
      const withPhoto = { ...liveLA, imageUrl: 'https://f4.bcbits.com/img/0000000001_23.jpg' };
      const merged = mergeStoredArtistsIntoResults([withPhoto], [stored], 'paracosm');
      expect(merged[0].imageUrl).toBe(withPhoto.imageUrl);
    });
  });
});
