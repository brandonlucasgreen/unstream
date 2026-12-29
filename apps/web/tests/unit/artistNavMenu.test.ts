// The header's artist menu (services/artistNav.ts). One artist: a menu named after them. Several:
// one "Your artists" menu with a section per artist. Tips only when the server said so.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

import { buildArtistMenu } from 'src/services/artistNav';

const labels = {
  yourArtists: 'Your artists',
  analytics: 'Analytics',
  viewPage: 'View page',
  editPage: 'Edit page',
  releases: 'Releases',
  tips: 'Tips',
  promote: 'Promote',
  fans: 'Fan list',
  plan: 'Manage plan',
};

describe('buildArtistMenu', () => {
  it('has no menu for an account without an artist, or without an answer', () => {
    expect(buildArtistMenu(null, labels)).toBeNull();
    expect(buildArtistMenu({ artists: [], tips: true }, labels)).toBeNull();
  });

  it("names a single artist's menu after them, with all six pages", () => {
    const menu = buildArtistMenu({ artists: [{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }], tips: true }, labels);
    expect(menu?.label).toBe('Kid Lightbulbs');
    expect(menu?.items.map(i => i.to)).toEqual([
      '/a/kid-lightbulbs',
      '/artist-edit/kid-lightbulbs',
      '/analytics/kid-lightbulbs',
      '/releases/kid-lightbulbs',
      '/tips/kid-lightbulbs',
      '/promote/kid-lightbulbs',
    ]);
    expect(menu?.items.every(i => i.section === undefined)).toBe(true);
  });

  it('leaves out Tips unless the server opened them', () => {
    const menu = buildArtistMenu({ artists: [{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }], tips: false }, labels);
    expect(menu?.items.map(i => i.label)).toEqual(['View page', 'Edit page', 'Analytics', 'Releases', 'Promote']);
  });

  it('adds Manage plan, per artist, only while the plan is open', () => {
    const artists = [{ name: 'Paracosm', slug: 'paracosm' }, { name: 'xParacosm', slug: 'xparacosm' }];
    const closed = buildArtistMenu({ artists, tips: false, plan: false }, labels);
    expect(closed?.items.some(i => i.label === 'Fan list' || i.label === 'Manage plan')).toBe(false);

    // One plan per artist: each artist gets its own Manage plan, not one for the account.
    const open = buildArtistMenu({ artists, tips: false, plan: true }, labels);
    expect(open?.items.filter(i => i.label === 'Manage plan').map(i => [i.section, i.to])).toEqual([
      ['Paracosm', '/plan/paracosm'],
      ['xParacosm', '/plan/xparacosm'],
    ]);
    expect(open?.items.filter(i => i.section === 'Paracosm').map(i => i.to).slice(-1)).toEqual(['/plan/paracosm']);
  });

  it('shows Fan list only when the server says the plan includes one', () => {
    const artists = [{ name: 'Paracosm', slug: 'paracosm' }];
    // The $2 plan, and an answer remembered from before the server sent `fans`.
    for (const nav of [{ artists, tips: false, plan: true, fans: false }, { artists, tips: false, plan: true }]) {
      expect(buildArtistMenu(nav, labels)?.items.map(i => i.label)).not.toContain('Fan list');
      expect(buildArtistMenu(nav, labels)?.items.map(i => i.label)).toContain('Manage plan');
    }
    const withFans = buildArtistMenu({ artists, tips: false, plan: true, fans: true }, labels);
    expect(withFans?.items.map(i => i.to).slice(-2)).toEqual(['/fans/paracosm', '/plan/paracosm']);
  });

  it("groups several artists' pages under each artist's name", () => {
    const menu = buildArtistMenu({
      artists: [{ name: 'Paracosm', slug: 'paracosm' }, { name: 'xParacosm', slug: 'xparacosm' }],
      tips: false,
    }, labels);
    expect(menu?.label).toBe('Your artists');
    expect(menu?.items).toHaveLength(10);
    expect(menu?.items.slice(0, 5).every(i => i.section === 'Paracosm')).toBe(true);
    expect(menu?.items.slice(5).every(i => i.section === 'xParacosm')).toBe(true);
  });
});
