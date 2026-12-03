import { describe, it, expect } from 'vitest';
import { findLinkBack, websiteMatchesKnownLink, websiteUrlHasQuery, type StoredLink } from '../claim-verification';

// A claim is approved instantly only when the website it verified on is one we already hold
// for the artist from a source other than a claimant. Anything else goes to manual review.

const link = (platform: string, url: string, source: string | null = 'auto'): StoredLink => ({
  platform,
  url,
  source,
});

describe('websiteMatchesKnownLink', () => {
  it('matches the official site MusicBrainz gave us, ignoring www, scheme and path', () => {
    const links = [link('officialsite', 'https://www.kidlightbulbs.com/')];
    expect(websiteMatchesKnownLink('http://kidlightbulbs.com/about', links)).toBe(true);
  });

  it("matches the artist's Bandcamp subdomain", () => {
    const links = [link('bandcamp', 'https://kidlightbulbs.bandcamp.com/music')];
    expect(websiteMatchesKnownLink('https://kidlightbulbs.bandcamp.com/', links)).toBe(true);
  });

  // The takeover this closes: any page that names the artist and links back used to verify.
  it('does not match a site we hold nothing for', () => {
    const links = [link('officialsite', 'https://radiohead.com/')];
    expect(websiteMatchesKnownLink('https://radiohead-official.pages.dev/', links)).toBe(false);
  });

  it('does not match a different Bandcamp account', () => {
    const links = [link('bandcamp', 'https://honeycrush-online.bandcamp.com/')];
    expect(websiteMatchesKnownLink('https://honeycrush.bandcamp.com/', links)).toBe(false);
  });

  it('ignores links a claimant added', () => {
    const links = [link('officialsite', 'https://example-artist.com/', 'claimed')];
    expect(websiteMatchesKnownLink('https://example-artist.com/', links)).toBe(false);
  });

  it('only trusts identifying platforms, not socials', () => {
    const links = [link('instagram', 'https://evil.example/')];
    expect(websiteMatchesKnownLink('https://evil.example/', links)).toBe(false);
  });

  it('compares the account path on shared hosts, never the bare host', () => {
    const links = [link('officialsite', 'https://linktr.ee/kidlightbulbs')];
    expect(websiteMatchesKnownLink('https://linktr.ee/kidlightbulbs', links)).toBe(true);
    expect(websiteMatchesKnownLink('https://linktr.ee/someone-else', links)).toBe(false);
    expect(websiteMatchesKnownLink('https://linktr.ee/', [link('officialsite', 'https://linktr.ee/')])).toBe(false);
  });

  // First-segment identity made every Google Site (/view/…) and every YouTube channel
  // (/channel/…) the same "site", and an unlisted host was matched by host alone.
  it('compares the whole path we hold, not its first segment', () => {
    const sites = [link('officialsite', 'https://sites.google.com/view/kidlightbulbs')];
    expect(websiteMatchesKnownLink('https://sites.google.com/view/kidlightbulbs/links', sites)).toBe(true);
    expect(websiteMatchesKnownLink('https://sites.google.com/view/someone-else', sites)).toBe(false);

    const channel = [link('officialsite', 'https://www.youtube.com/channel/UCabc')];
    expect(websiteMatchesKnownLink('https://youtube.com/channel/UCxyz', channel)).toBe(false);
  });

  it('holds a path-based link on a host that is on no list to its path', () => {
    const links = [link('officialsite', 'https://some-bio-host.example/kidlightbulbs')];
    expect(websiteMatchesKnownLink('https://some-bio-host.example/kidlightbulbs', links)).toBe(true);
    expect(websiteMatchesKnownLink('https://some-bio-host.example/someone-else', links)).toBe(false);
    expect(websiteMatchesKnownLink('https://some-bio-host.example/', links)).toBe(false);
  });

  it('treats a subdomain of a shared host as shared too', () => {
    const links = [link('officialsite', 'https://m.facebook.com/')];
    expect(websiteMatchesKnownLink('https://m.facebook.com/someone-else', links)).toBe(false);
    const mobile = [link('officialsite', 'https://www.facebook.com/kidlightbulbs')];
    expect(websiteMatchesKnownLink('https://m.facebook.com/someone-else', mobile)).toBe(false);
  });

  it('rejects unparseable and non-http URLs', () => {
    const links = [link('officialsite', 'https://example-artist.com/')];
    expect(websiteMatchesKnownLink('not a url', links)).toBe(false);
    expect(websiteMatchesKnownLink('javascript:alert(1)', links)).toBe(false);
  });
});

describe('findLinkBack', () => {
  const slug = 'kid-lightbulbs';

  it('finds a real link to exactly the artist page', () => {
    expect(findLinkBack(['https://unstream.stream/a/kid-lightbulbs'], '', slug)).toBe('link');
    expect(findLinkBack(['https://www.unstream.stream/a/kid-lightbulbs/'], '', slug)).toBe('link');
    expect(findLinkBack(['https://unstream.stream/a/kid-lightbulbs?claimed'], '', slug)).toBe('link');
  });

  it('does not take a look-alike host, another page, or a relative address for one', () => {
    expect(findLinkBack(['https://unstream.stream.evil.example/a/kid-lightbulbs'], '', slug)).toBeNull();
    expect(findLinkBack(['https://notunstream.stream/a/kid-lightbulbs'], '', slug)).toBeNull();
    expect(findLinkBack(['https://unstream.stream/a/kid-lightbulbs-two'], '', slug)).toBeNull();
    expect(findLinkBack(['https://unstream.stream/x/a/kid-lightbulbs'], '', slug)).toBeNull();
    expect(findLinkBack(['/a/kid-lightbulbs', 'javascript:void(0)'], '', slug)).toBeNull();
  });

  it('reports the address as text when it is not a link', () => {
    expect(findLinkBack([], 'find me at unstream.stream/a/kid-lightbulbs', slug)).toBe('text');
    expect(findLinkBack([], 'nothing here', slug)).toBeNull();
  });
});

describe('websiteUrlHasQuery', () => {
  it('spots a query string, and treats an unparseable address as having one', () => {
    expect(websiteUrlHasQuery('https://example-artist.com/links')).toBe(false);
    expect(websiteUrlHasQuery('https://example-artist.com/links#top')).toBe(false);
    expect(websiteUrlHasQuery('https://example-artist.com/?s=x')).toBe(true);
    expect(websiteUrlHasQuery('not a url')).toBe(true);
  });
});
