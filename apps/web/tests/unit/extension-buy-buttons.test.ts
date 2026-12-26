// @vitest-environment jsdom
// Buy buttons in the extension's buying guide. They used to go through the release-alert allowlist,
// so every shop missing from it (Jam.coop, Subvert, Discogs, and any artist's own domain) had a Buy
// button that did nothing when clicked.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { isGuideUrl, renderReleaseGuide } from '../../../../apps/extension/lib/release-guide.js';

describe('isGuideUrl', () => {
  it.each([
    'https://jam.coop/artists/x/albums/y',
    'https://www.subvert.fm/x/y',
    'https://www.discogs.com/release/1',
    'https://music.kidlightbulbs.com/ruined-castle/',
    'http://faircamp.example/album/',
  ])('opens a shop wherever it is hosted: %s', url => {
    expect(isGuideUrl(url)).toBe(true);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'chrome://settings', 'not a url', '', undefined])(
    'refuses anything that is not a web page: %s',
    url => {
      expect(isGuideUrl(url)).toBe(false);
    }
  );
});

describe('the Buy button', () => {
  it("asks to open that shop's own URL", () => {
    const onOpenUrl = vi.fn();
    const panel = document.createElement('div');
    const url = 'https://jam.coop/artists/x/albums/y';
    renderReleaseGuide(
      panel,
      { release: { sources: [{ platform: 'jamcoop', name: 'Jam.coop', url, offers: [] }] } },
      'https://unstream.stream/a/x/y',
      onOpenUrl
    );
    panel.querySelector<HTMLButtonElement>('.guide-buy')!.click();
    expect(onOpenUrl).toHaveBeenCalledWith(url);
  });

  it('is never wired to the alert allowlist in the popup', () => {
    const popup = readFileSync(resolve(__dirname, '../../../../apps/extension/popup/popup.js'), 'utf8');
    const calls = popup.match(/^\s*render(?:ReleaseGuide|ArtistReleases)\(.*$/gm) ?? [];
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(call).toContain('openGuideUrl');
  });
});
