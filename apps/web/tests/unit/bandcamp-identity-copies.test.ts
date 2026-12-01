// The extension's copy of the same-name identity rule must answer exactly as the shared one does.
//
// api/shared/bandcamp-identity.ts is the source of truth (backend and web import it). The
// extension ships plain JS and keeps a copy in apps/extension/lib/bandcamp-identity.js; the Mac
// app's Swift copy is pinned by BandcampIdentityTests.swift with the same cases. A copy that
// drifted would bring back the Honeycrush (Brooklyn) / Honey Crush (Orlando) merge in one client.

import { describe, it, expect } from 'vitest';
import * as shared from '../../../../api/shared/bandcamp-identity';
import * as extension from '../../../../apps/extension/lib/bandcamp-identity.js';

const URLS = [
  'https://honeycrush.bandcamp.com/',
  'https://HoneyCrush.bandcamp.com/music',
  'https://honeycrush-online.bandcamp.com/album/x',
  'https://bandcamp.com/search?q=honeycrush',
  'https://honeycrushing.com/',
  'not a url',
  '',
  null,
  undefined,
];

const MB_SUBDOMAINS = ['honeyyycrush', 'honeycrush', 'HoneyCrush', '', null, undefined];

describe('extension copy of bandcamp-identity', () => {
  it('reads every URL the same way', () => {
    for (const url of URLS) {
      expect(extension.bandcampSubdomainOf(url), String(url)).toBe(shared.bandcampSubdomainOf(url));
    }
  });

  it('calls the same pairs conflicting', () => {
    for (const mb of MB_SUBDOMAINS) {
      for (const url of URLS) {
        expect(extension.bandcampSubdomainConflicts(mb, url), `${mb} vs ${url}`)
          .toBe(shared.bandcampSubdomainConflicts(mb, url));
      }
    }
  });

  it('decides the same pairs are one artist', () => {
    const sides = [
      { urls: [], releaseTitles: [] },
      { urls: ['https://honeycrush.bandcamp.com/'], releaseTitles: ['sweettooth'] },
      { urls: ['https://HoneyCrush.bandcamp.com/music'], releaseTitles: [] },
      { urls: ['https://honeyyycrush.bandcamp.com/', 'https://www.honeycrush.example/'], releaseTitles: ['Sweet Tooth'] },
      { urls: ['http://honeycrush.example', 'https://ampwall.com/explore?query=Honeycrush'], releaseTitles: ['Demo', 'Live'] },
      { urls: ['https://buymeacoffee.com/explore-creators', 'https://bandcamp.com/search?q=honeycrush'], releaseTitles: ['Honeycrush', '2019'] },
      { urls: ['https://open.qobuz.com/artist/1/', 'not a url', null, undefined], releaseTitles: ['Bérénice', null] },
      { urls: ['https://open.qobuz.com/artist/1'], releaseTitles: ['berenice'] },
    ];
    for (const a of sides) {
      for (const b of sides) {
        expect(extension.sameArtistByEvidence('Honeycrush', a, b), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
          .toBe(shared.sameArtistByEvidence('Honeycrush', a, b));
      }
    }
  });

  it('reads cards and MusicBrainz the same way', () => {
    const card = { platforms: [{ url: 'https://a.bandcamp.com/', allReleaseTitles: ['one'], latestRelease: { title: 'Two' } }, { url: 'https://mirlo.space/a' }] };
    expect(extension.cardEvidence(card)).toEqual(shared.cardEvidence(card));
    const mb = { bandcampSubdomain: 'a', officialUrl: 'https://a.example/', platformUrls: ['https://open.qobuz.com/artist/1'], socialLinks: [{ url: 'https://instagram.com/a' }], releaseTitles: ['One'] };
    expect(extension.musicBrainzEvidence(mb)).toEqual(shared.musicBrainzEvidence(mb));
    expect(extension.musicBrainzEvidence({})).toEqual(shared.musicBrainzEvidence({}));
  });
});

describe('enrichmentIsAnotherArtist (extension popup)', () => {
  const orlando = [{ type: 'artist', name: 'Honey Crush', platforms: [{ sourceId: 'bandcamp', url: 'https://honeycrush.bandcamp.com/' }] }];

  it("refuses Brooklyn's enrichment under Orlando's Bandcamp link", () => {
    expect(extension.enrichmentIsAnotherArtist(orlando, { artistName: 'Honeycrush', bandcampSubdomain: 'honeyyycrush' })).toBe(true);
  });

  it('accepts enrichment for the account on screen', () => {
    expect(extension.enrichmentIsAnotherArtist(orlando, { artistName: 'Honey Crush', bandcampSubdomain: 'honeycrush' })).toBe(false);
  });

  it('refuses enrichment that shares nothing with what the popup shows, the name included', () => {
    expect(extension.enrichmentIsAnotherArtist(orlando, { artistName: 'Honeycrush' })).toBe(true);
    expect(extension.enrichmentIsAnotherArtist([{ type: 'artist', name: 'Honeycrush', platforms: [] }], { bandcampSubdomain: 'honeyyycrush' })).toBe(true);
    expect(extension.enrichmentIsAnotherArtist(null, null)).toBe(false);
  });

  it('accepts enrichment that shares a release title with the card on screen', () => {
    const withTitles = [{ type: 'artist', name: 'Honey Crush', platforms: [{ sourceId: 'mirlo', url: 'https://mirlo.space/honeycrush', allReleaseTitles: ['sweettooth'] }] }];
    expect(extension.enrichmentIsAnotherArtist(withTitles, { artistName: 'Honey Crush', releaseTitles: ['Sweet Tooth'] })).toBe(false);
  });

  // MusicBrainz lists three Paracosms. Orlando ranks first and has no Bandcamp; on the name alone
  // its site and socials landed under Sofia's Bandcamp link.
  const homonyms = [{ name: 'Paracosm', bandcampSubdomain: 'xparacosm' }];
  const sofia = [{ type: 'artist', name: 'Paracosm', platforms: [{ sourceId: 'bandcamp', url: 'https://paracosm.bandcamp.com/' }] }];

  it('refuses enrichment for a Paracosm that shares nothing with the card, accepts the one that does', () => {
    expect(extension.enrichmentIsAnotherArtist(sofia, { artistName: 'Paracosm', bandcampSubdomain: null, homonyms })).toBe(true);
    expect(extension.enrichmentIsAnotherArtist([{ type: 'artist', name: 'Paracosm', platforms: [] }], { artistName: 'Paracosm', bandcampSubdomain: null, homonyms })).toBe(true);
    expect(extension.enrichmentIsAnotherArtist(sofia, { artistName: 'Paracosm', bandcampSubdomain: 'paracosm', homonyms })).toBe(false);
  });

  it('checks the first Bandcamp link, the one the popup shows', () => {
    const results = [
      ...orlando,
      { type: 'artist', name: 'Honeycrush', platforms: [{ sourceId: 'bandcamp', url: 'https://honeyyycrush.bandcamp.com/' }] },
    ];
    expect(extension.enrichmentIsAnotherArtist(results, { bandcampSubdomain: 'honeyyycrush' })).toBe(true);
  });
});
