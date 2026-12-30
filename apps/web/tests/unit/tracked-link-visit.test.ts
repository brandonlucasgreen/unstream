// @vitest-environment jsdom
// A tracked link's visit and store clicks, on the two pages that count them: the app's artist page
// (analytics.ts) and the release page's own script (api/shared/tracked-link-beacon.ts). They hand
// the visit to each other through sessionStorage, so they're tested together.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACKED_VISIT_KEY } from '../../../../api/shared/artist-plan';
import { trackedLinkBeaconHtml } from '../../../../api/shared/tracked-link-beacon';

const fetchMock = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(() => Promise.resolve(new Response()));
const linkMetrics = () => fetchMock.mock.calls
  .map(([, init]) => JSON.parse(init.body).metric as string | undefined)
  .filter(metric => metric?.startsWith('link'));

let clicks: AbortController;

/** Opens a release page, whose script is the real one, with one store button and one other link. */
function openRelease(query: string, slug = 'the-band') {
  clicks?.abort();
  clicks = new AbortController();
  history.replaceState(null, '', `/a/${slug}/record${query}`);
  document.body.innerHTML = '<a class="buy" data-platform="bandcamp" href="#"><b>Buy</b></a><a id="back" href="#">Back</a>';
  // A new page drops the last one's listeners; jsdom keeps one document, so do it by hand.
  const page = { addEventListener: (type: string, fn: EventListener) => document.addEventListener(type, fn, { signal: clicks.signal }) };
  const script = trackedLinkBeaconHtml(slug).replace(/^<script>|<\/script>$/g, '');
  new Function('document', 'navigator', script)(page, { webdriver: false });
}
const buy = () => (document.querySelector('.buy b') as HTMLElement).click();

/** Opens the artist page, as a fresh load of the app. */
async function openArtist(code: string | null, slug = 'the-band') {
  vi.resetModules();
  const { analytics } = await import('../../src/services/analytics');
  analytics.trackTrackedLinkVisit(slug, code);
  return analytics;
}

beforeEach(() => {
  sessionStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

describe('a tracked link', () => {
  it('to a release counts the visit once, and each store click', () => {
    openRelease('?l=poster');
    openRelease('?l=poster');
    buy();
    (document.querySelector('#back') as HTMLElement).click();
    expect(linkMetrics()).toEqual(['link:poster', 'link_click:poster:bandcamp']);
  });

  it('to a release still counts a store click made from the artist page', async () => {
    openRelease('?l=poster');
    (await openArtist(null)).trackArtistLinkClick('the-band', 'bandcamp');
    expect(linkMetrics()).toEqual(['link:poster', 'link_click:poster:bandcamp']);
  });

  it('to the artist page still counts a store click made from a release', async () => {
    await openArtist('bio');
    openRelease('');
    buy();
    expect(linkMetrics()).toEqual(['link:bio', 'link_click:bio:bandcamp']);
  });

  it("never counts another artist's clicks, a bad code, or a visit without one", async () => {
    openRelease('');
    buy();
    openRelease('?l=NOT%20A%20CODE');
    buy();
    expect(linkMetrics()).toEqual([]);

    openRelease('?l=poster');
    openRelease('', 'other-band');
    buy();
    (await openArtist(null, 'other-band')).trackArtistLinkClick('other-band', 'bandcamp');
    expect(linkMetrics()).toEqual(['link:poster']);
  });

  it('ignores a stored visit another writer left behind, malformed or badly coded', async () => {
    sessionStorage.setItem(TRACKED_VISIT_KEY, '"just a string"');
    openRelease('');
    buy();
    (await openArtist(null)).trackArtistLinkClick('the-band', 'bandcamp');
    expect(linkMetrics()).toEqual([]);

    sessionStorage.setItem(TRACKED_VISIT_KEY, JSON.stringify({ slug: 'the-band', code: 'NOT A CODE' }));
    openRelease('');
    buy();
    (await openArtist(null)).trackArtistLinkClick('the-band', 'bandcamp');
    expect(linkMetrics()).toEqual([]);
  });

  it('cannot have its script closed early by a hostile slug', () => {
    const html = trackedLinkBeaconHtml('</script><script>alert(1)</script>');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain('<script>alert');
  });
});
