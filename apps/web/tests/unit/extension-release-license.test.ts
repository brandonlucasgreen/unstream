// @vitest-environment jsdom
// Release licenses in the extension popup: the line in a release's guide and the tag in an
// artist's release list. The wording is the server's (`api/shared/license.ts`); what is pinned
// here is that an unknown license shows nothing, and that the license link can actually open.

import { describe, it, expect, vi } from 'vitest';
import { licenseInfo } from '../../../../api/shared/license';
import { ALLOWED_RELEASE_DOMAINS } from '../../../../apps/extension/lib/constants.js';
import { renderReleaseGuide } from '../../../../apps/extension/lib/release-guide.js';
import { renderArtistReleases } from '../../../../apps/extension/lib/artist-releases.js';

function guide(license: unknown, onOpenUrl = vi.fn()) {
  const panel = document.createElement('div');
  renderReleaseGuide(panel, { release: { sources: [], license } }, 'https://unstream.stream/a/x/y', onOpenUrl);
  return panel.querySelector('.guide-license');
}

function rowMeta(release: object) {
  const panel = document.createElement('div');
  renderArtistReleases(panel, { releases: [{ slug: 'y', title: 'Y', ...release }] }, 'x', vi.fn(), vi.fn());
  return panel.querySelector('.artist-release-info')!.lastElementChild!.textContent;
}

describe('license in the release guide', () => {
  it('says what an open license allows and opens its page', () => {
    const onOpenUrl = vi.fn();
    const line = guide(licenseInfo('cc-by-4.0'), onOpenUrl)!;
    expect(line.textContent).toBe('CC BY 4.0: Share and adapt with credit');

    line.querySelector('button')!.click();
    expect(onOpenUrl).toHaveBeenCalledWith('https://creativecommons.org/licenses/by/4.0/');
    // The popup drops any URL whose host isn't on this list, without an error.
    expect(ALLOWED_RELEASE_DOMAINS).toContain('creativecommons.org');
  });

  it('shows all rights reserved as plain text', () => {
    const line = guide(licenseInfo('all-rights-reserved'))!;
    expect(line.textContent).toBe('All rights reserved');
    expect(line.querySelector('button')).toBeNull();
  });

  it.each([null, undefined])('shows nothing when the license is unknown (%s)', license => {
    expect(guide(license)).toBeNull();
  });

  it('shows nothing when the license has no label', () => {
    expect(
      guide({ summary: 'Share and adapt with credit', url: 'https://creativecommons.org/licenses/by/4.0/' })
    ).toBeNull();
  });
});

describe('license tag in the release list', () => {
  it('follows the price', () => {
    expect(rowMeta({ offerSummary: 'from $8', licenseTag: 'CC BY-NC' })).toBe('from $8 · CC BY-NC');
  });

  it('stands alone when there is no price or date', () => {
    expect(rowMeta({ licenseTag: 'CC0' })).toBe('CC0');
  });

  it('is absent when the server sends none', () => {
    expect(rowMeta({ offerSummary: 'from $8', licenseTag: null })).toBe('from $8');
  });
});
