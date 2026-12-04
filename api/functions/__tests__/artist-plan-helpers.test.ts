import { describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => ({ getClient: () => null }));
vi.mock('../../lib/sentry', () => ({ withSentry: (h: unknown) => h, Sentry: { captureException: vi.fn() } }));
vi.mock('../artist-plan-db', () => ({ artistPlanOpenTo: vi.fn(), hasArtistPlan: vi.fn() }));

import { isArtistPlanActiveStatus, trackedLinkCodeFromLabel, TRACKED_LINK_CODE_REGEX } from '../../shared/artist-plan';
import { normalizeCustomHostname, routeCustomDomainPath } from '../../shared/custom-domain';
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
  it('serves the page only at the root', () => {
    expect(routeCustomDomainPath('/')).toBe('page');
  });
  it('proxies what the page loads', () => {
    for (const p of ['/api/artist-page', '/assets/index-abc.js', '/favicon.ico', '/manifest.webmanifest', '/build-id.json']) {
      expect(routeCustomDomainPath(p)).toBe('proxy');
    }
  });
  it('sends everything else to unstream.stream', () => {
    for (const p of ['/a/someone', '/r/123', '/settings', '/admin']) expect(routeCustomDomainPath(p)).toBe('redirect');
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
