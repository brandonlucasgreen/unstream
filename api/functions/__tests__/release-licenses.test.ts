// What a release's license is: read off each platform, combined strictest-first, and worded.

import { describe, expect, it } from 'vitest';
import { LICENSE_CHOICES, licenseFromUrl, licenseInfo, openLicenseTag, releaseLicense, strictestLicense } from '../../shared/license';
import { ingestBandcampDetail, ingestJamcoopAlbumPage, mirloLicense } from '../release-ingest';

const ARR = 'all-rights-reserved';

function bandcampPage({ album, tracks = [], line }: { album?: string; tracks?: string[]; line?: string }): string {
  const graph = {
    '@type': 'MusicAlbum',
    datePublished: '06 Oct 2023 00:00:00 GMT',
    albumRelease: [],
    ...(album && { copyrightNotice: album }),
    track: {
      itemListElement: tracks.map(value => ({ item: { additionalProperty: [{ name: 'license_name', value }] } })),
    },
  };
  return `<script type="application/ld+json">${JSON.stringify(graph)}</script>${line ? `<div id="license" class="info license">${line}</div>` : ''}`;
}
const ccLine = (terms: string) => `<a class="cc-icons" href="https://creativecommons.org/licenses/${terms}/4.0/"></a><a href="https://creativecommons.org/licenses/${terms}/4.0/">some rights reserved</a>`;
const arrLine = '<span class="cc-icons commercial"></span>all rights reserved';

function bandcamp(page: Parameters<typeof bandcampPage>[0]): string | null {
  const outcome = ingestBandcampDetail(bandcampPage(page));
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.detail.license;
}

describe('Bandcamp', () => {
  it.each([
    ['Attribution', 'attribution', ccLine('by'), 'cc-by-4.0'],
    ['Attribution Non Commercial', 'attribution_non_commercial', ccLine('by-nc'), 'cc-by-nc-4.0'],
    ['Attribution Non Commercial Share Alike', 'attribution_non_commercial_share_alike', ccLine('by-nc-sa'), 'cc-by-nc-sa-4.0'],
    ['Attribution Non Commercial No Derivatives', 'attribution_non_commercial_no_derivatives', ccLine('by-nc-nd'), 'cc-by-nc-nd-4.0'],
    ['All Rights Reserved', 'all_rights_reserved', arrLine, ARR],
  ])('reads %s', (album, track, line, expected) => {
    expect(bandcamp({ album, tracks: [track, track], line })).toBe(expected);
  });

  it('takes the stricter answer when the page contradicts its own data', () => {
    // Live on 2026-12-26: "Attribution" in the JSON-LD, "all rights reserved" to a visitor.
    expect(bandcamp({ album: 'Attribution', tracks: ['attribution'], line: arrLine })).toBe(ARR);
    expect(bandcamp({ album: 'All Rights Reserved', tracks: ['all_rights_reserved'], line: ccLine('by') })).toBe(ARR);
    expect(bandcamp({ album: 'Attribution', tracks: ['attribution'], line: ccLine('by-nc') })).toBe('cc-by-nc-4.0');
  });

  it('calls tracks with different licenses mixed', () => {
    expect(bandcamp({ album: 'Attribution', tracks: ['attribution', 'all_rights_reserved'], line: ccLine('by') })).toBe('mixed');
  });

  it('keeps all rights reserved when the release says so, even if its tracks differ', () => {
    expect(bandcamp({ album: 'Attribution', tracks: ['attribution', 'attribution_non_commercial'], line: arrLine })).toBe(ARR);
    expect(bandcamp({ album: 'All Rights Reserved', tracks: ['attribution', 'all_rights_reserved'] })).toBe(ARR);
  });

  it('says nothing when a page states no license, or one we do not know', () => {
    expect(bandcamp({})).toBeNull();
    expect(bandcamp({ album: 'Attribution', tracks: ['attribution'], line: '<a href="https://example.com/new">new</a>' })).toBeNull();
    expect(bandcamp({ album: 'Something New', line: ccLine('by') })).toBeNull();
  });
});

describe('Jam.coop', () => {
  const page = (line: string) => ingestJamcoopAlbumPage(`<h1>Because</h1><p>An essay on the License: Attribution.</p>${line}`)?.license;

  it('reads the linked license, or the plain All Rights Reserved', () => {
    expect(page('<p><strong>License:</strong> All Rights Reserved</p>')).toBe(ARR);
    expect(page('<p><strong>License:</strong> <a href="https://creativecommons.org/licenses/by-nc/4.0/">Attribution-NonCommercial</a></p>')).toBe('cc-by-nc-4.0');
    expect(page('<p><strong>License:</strong> <a href="https://creativecommons.org/publicdomain/zero/1.0/">No Copyright</a></p>')).toBe('cc0-1.0');
  });

  it('says nothing without the line', () => {
    expect(page('')).toBeNull();
  });
});

describe('Mirlo', () => {
  const tracks = (...ids: (number | null)[]) => ids.map(licenseId => ({ licenseId }));

  it('reads one license shared by every track', () => {
    expect(mirloLicense(tracks(5, 5))).toBe('cc-by-4.0');
    expect(mirloLicense(tracks(26, 26))).toBe(ARR);
    expect(mirloLicense(tracks(5, 64))).toBe('cc-by-4.0');
  });

  it('never spreads an open license over tracks that have none', () => {
    expect(mirloLicense(tracks(14, null))).toBe('mixed');
    expect(mirloLicense(tracks(26, null))).toBe(ARR);
    expect(mirloLicense(tracks(5, 26))).toBe('mixed');
  });

  it('says nothing for no licenses, or an id we have not seen', () => {
    expect(mirloLicense(tracks(null, null))).toBeNull();
    expect(mirloLicense(tracks(5, 9999))).toBeNull();
    expect(mirloLicense([])).toBeNull();
    expect(mirloLicense(undefined)).toBeNull();
  });
});

describe('combining claims', () => {
  it('picks the most restrictive, in any order', () => {
    expect(strictestLicense(['cc-by-4.0', ARR])).toBe(ARR);
    expect(strictestLicense([ARR, 'mixed'])).toBe(ARR);
    expect(strictestLicense(['cc-by-nc-sa-4.0', 'cc-by-4.0'])).toBe('cc-by-nc-sa-4.0');
    expect(strictestLicense(['cc-by-sa-4.0', 'cc-by-nd-4.0'])).toBe('cc-by-nd-4.0');
    expect(strictestLicense(['cc0-1.0', 'cc-by-4.0'])).toBe('cc-by-4.0');
  });

  it('is mixed when neither covers the other, rather than a license nobody chose', () => {
    expect(strictestLicense(['cc-by-nc-4.0', 'cc-by-sa-4.0'])).toBe('mixed');
    expect(strictestLicense(['cc-by-3.0', 'cc-by-4.0'])).toBe('mixed');
    expect(strictestLicense(['mixed', 'cc-by-4.0'])).toBe('mixed');
  });

  it('ignores unknowns and stays unknown when that is all there is', () => {
    expect(strictestLicense([null, 'cc-by-4.0', undefined])).toBe('cc-by-4.0');
    expect(strictestLicense([null, undefined])).toBeNull();
  });

  it("lets the artist's own choice win, even over a stricter platform", () => {
    expect(releaseLicense('cc-by-4.0', [{ license: ARR }])).toBe('cc-by-4.0');
    expect(releaseLicense(null, [{ license: ARR }, { license: 'cc-by-4.0' }])).toBe(ARR);
  });
});

describe('wording', () => {
  it('has a label and a real license link for every choice', () => {
    for (const code of LICENSE_CHOICES) {
      const info = licenseInfo(code)!;
      expect(info.label).toBeTruthy();
      if (code !== ARR) expect(licenseFromUrl(info.url!)).toBe(code);
    }
  });

  it('tags a release list only for licenses that let people share', () => {
    expect(openLicenseTag('cc-by-nc-sa-4.0')).toBe('CC BY-NC-SA');
    expect(openLicenseTag('cc0-1.0')).toBe('CC0');
    expect([ARR, 'mixed', null, 'nonsense'].map(openLicenseTag)).toEqual([null, null, null, null]);
  });
});
