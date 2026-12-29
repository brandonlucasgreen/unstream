// The release page's counts run as an inline script built from the URL's artist slug, so nothing
// in a slug may be able to end the script element.
import { describe, it, expect } from 'vitest';
import { releaseViewBeaconHtml } from '../../shared/release-view-beacon';

/** Runs the real script against a stand-in page, and returns what it sent and a way to click. */
function run(webdriver = false) {
  const sent: unknown[] = [];
  let onClick: (event: unknown) => void = () => {};
  const script = releaseViewBeaconHtml('kid-lightbulbs', 'release-1').replace(/^<script>|<\/script>$/g, '');
  new Function('navigator', 'document', 'fetch', script)(
    { webdriver },
    { addEventListener: (_type: string, listener: typeof onClick) => { onClick = listener; } },
    (url: string, init: { body: string }) => { sent.push([url, JSON.parse(init.body)]); return Promise.resolve(); },
  );
  const click = (store: string | null) => onClick({
    target: { closest: (selector: string) => (selector === 'a.buy' && store ? { getAttribute: () => store } : null) },
  });
  return { sent, click };
}
const event = (metric: string) => ['/api/analytics/event', { slug: 'kid-lightbulbs', metric }];

describe('releaseViewBeaconHtml', () => {
  it('counts the view, and each click through to a store', () => {
    const { sent, click } = run();
    expect(sent).toEqual([event('release_view:release-1')]);
    click('bandcamp');
    click(null);
    expect(sent).toEqual([event('release_view:release-1'), event('click:bandcamp')]);
  });

  it('counts nothing in an automated browser', () => {
    const { sent, click } = run(true);
    click('bandcamp');
    expect(sent).toEqual([]);
  });

  it('cannot be closed early by a hostile slug', () => {
    const html = releaseViewBeaconHtml('</script><script>alert(1)</script>', 'x');
    // Exactly one closing tag: the beacon's own.
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain('<script>alert');
  });
});
