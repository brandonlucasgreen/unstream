import { describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => ({ getClient: () => null }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../artist-plan-db', () => ({ artistPlanOpenTo: vi.fn(), hasArtistPlan: vi.fn() }));

import { isArtistPlanActiveStatus, trackedLinkCodeFromLabel, TRACKED_LINK_CODE_REGEX } from '../../shared/artist-plan';
import { customDomainHref, normalizeCustomHostname, routeCustomDomainPath, stripSiteName } from '../../shared/custom-domain';
import { hashToken, isTokenShaped, newToken, normalizeEmail } from '../fan-list';
import { csvField, toCsv } from '../artist-fans';

describe('isArtistPlanActiveStatus', () => {
  it('counts active, trialing and past_due as on the plan', () => {
    for (const s of ['active', 'trialing', 'past_due']) expect(isArtistPlanActiveStatus(s)).toBe(true);
  });
  it('counts everything else as off', () => {
    for (const s of ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', 'none', '', null, undefined]) {
      expect(isArtistPlanActiveStatus(s)).toBe(false);
    }
  });
});

describe('trackedLinkCodeFromLabel', () => {
  it('slugs a label', () => {
    expect(trackedLinkCodeFromLabel('Instagram bio')).toBe('instagram-bio');
    expect(trackedLinkCodeFromLabel('  Café — Spring Tour!! ')).toBe('cafe-spring-tour');
  });
  it('caps at 32 characters without a trailing hyphen', () => {
    const code = trackedLinkCodeFromLabel('a'.repeat(31) + ' b c d');
    expect(code.length).toBeLessThanOrEqual(32);
    expect(code.endsWith('-')).toBe(false);
    expect(TRACKED_LINK_CODE_REGEX.test(code)).toBe(true);
  });
  it('is empty when nothing usable is left', () => {
    expect(trackedLinkCodeFromLabel('🎸🎸')).toBe('');
  });
});

describe('normalizeCustomHostname', () => {
  it('cleans up what an artist types', () => {
    expect(normalizeCustomHostname('https://Music.Band.com/')).toBe('music.band.com');
    expect(normalizeCustomHostname(' band.com:443 ')).toBe('band.com');
    expect(normalizeCustomHostname('band.co.uk.')).toBe('band.co.uk');
  });
  it('refuses what cannot be a custom domain', () => {
    for (const bad of ['localhost', '192.168.0.1', 'unstream.stream', 'evil.unstream.stream', '-bad.com', 'a..com', '', 42, null]) {
      expect(normalizeCustomHostname(bad)).toBeNull();
    }
  });
  it('allows a domain that only ends with the site name', () => {
    expect(normalizeCustomHostname('notunstream.stream')).toBe('notunstream.stream');
  });
});

describe('routeCustomDomainPath', () => {
  it('serves the page at the root', () => {
    expect(routeCustomDomainPath('/')).toBe('page');
  });
  it('serves a single segment as a release', () => {
    for (const p of ['/lux', '/lux/', '/a-long-release-name-2024', '/about']) expect(routeCustomDomainPath(p)).toBe('release');
  });
  it('proxies what the pages load, feeds included', () => {
    for (const p of ['/api/artist-page', '/assets/index-abc.js', '/favicon.ico', '/manifest.webmanifest', '/build-id.json', '/a/band/releases.xml', '/a/band/releases.ics']) {
      expect(routeCustomDomainPath(p)).toBe('proxy');
    }
  });
  it('sorts unstream.stream artist addresses out separately', () => {
    for (const p of ['/a/band', '/a/band/lux', '/a/someone-else']) expect(routeCustomDomainPath(p)).toBe('artist-path');
  });
  it('sends everything else to unstream.stream', () => {
    for (const p of ['/r/123', '/plan/band', '/u/someone/collection']) expect(routeCustomDomainPath(p)).toBe('redirect');
  });
});

describe('customDomainHref', () => {
  const origin = 'https://unstream.stream';
  const href = (h: string) => customDomainHref(h, 'band', origin);

  it("keeps the artist's own page and releases on the domain", () => {
    expect(href('/a/band')).toBe('/');
    expect(href('/a/band/')).toBe('/');
    expect(href('/a/band?l=insta')).toBe('/?l=insta');
    expect(href('/a/band/lux')).toBe('/lux');
    expect(href('/a/band/lux#formats')).toBe('/lux#formats');
    expect(href('https://unstream.stream/a/band/lux')).toBe('/lux');
  });
  it('leaves files, feeds and API calls relative', () => {
    expect(href('/a/band/releases.xml')).toBe('/a/band/releases.xml');
    expect(href('/api/release-view?id=1')).toBe('/api/release-view?id=1');
  });
  it('sends every other site address to unstream.stream', () => {
    expect(href('/')).toBe('https://unstream.stream/');
    expect(href('/a/someone-else')).toBe('https://unstream.stream/a/someone-else');
    expect(href('/a/bandmate/lux')).toBe('https://unstream.stream/a/bandmate/lux');
    expect(href('/login')).toBe('https://unstream.stream/login');
  });
  it('leaves off-site links and fragments alone', () => {
    for (const h of ['https://band.bandcamp.com/album/lux', '//cdn.example.com/x.js', '#top', 'mailto:a@b.com']) expect(href(h)).toBe(h);
  });
});

describe('stripSiteName', () => {
  it("takes Unstream's name out of a title", () => {
    expect(stripSiteName('Lux by Ana - Unstream | Where to buy')).toBe('Lux by Ana');
    expect(stripSiteName('Ana - Unstream')).toBe('Ana');
    expect(stripSiteName('Ana | Unstream')).toBe('Ana');
  });
  it('leaves a title without it, or one that is only the name, as it was', () => {
    expect(stripSiteName('Lux by Ana')).toBe('Lux by Ana');
    expect(stripSiteName('Unstream | Find where to support the artists you love')).toBe('Unstream | Find where to support the artists you love');
  });
});

describe('fan list helpers', () => {
  it('normalizes emails', () => {
    expect(normalizeEmail('  Fan@Example.COM ')).toBe('fan@example.com');
    for (const bad of ['nope', 'a@b', 'a b@c.com', `${'a'.repeat(250)}@b.com`, 7]) expect(normalizeEmail(bad)).toBeNull();
  });
  it('makes tokens that pass the shape check and hash stably', () => {
    const token = newToken();
    expect(isTokenShaped(token)).toBe(true);
    expect(isTokenShaped('short')).toBe(false);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(token);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('fan list CSV', () => {
  it('defuses formulas and quotes what needs quoting', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+1')).toBe("'+1");
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('fan@example.com')).toBe('fan@example.com');
  });
  it('writes a header and one line per fan', () => {
    const csv = toCsv([
      { email: 'a@example.com', confirmed_at: '2026-12-01T00:00:00Z', source: 'artist_page' },
      { email: '@evil.com', confirmed_at: null, source: 'release_page' },
    ] as never);
    expect(csv).toBe('email,joined,source\r\na@example.com,2026-12-01T00:00:00Z,artist_page\r\n\'@evil.com,,release_page\r\n');
  });
});
