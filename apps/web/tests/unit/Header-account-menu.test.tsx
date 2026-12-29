// @vitest-environment jsdom
// The header's Account menu.
//
// What's worth locking: which pages it lists, and that the Admin menu comes after it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { NavEntry } from 'src/components/MobileNav';
import { Header } from 'src/components/Header';

const auth = vi.hoisted(() => ({ isAdmin: false }));

vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ session: { access_token: 't' }, user: { email: 'x@example.com' }, isAdmin: auth.isAdmin, signOut: vi.fn() }),
}));


vi.mock('src/components/HeaderSearch', () => ({ HeaderSearch: () => null }));
vi.mock('src/components/NavDropdown', () => ({ NavDropdown: () => null }));

// The drawer only renders its links while open; flatten the entries it is given instead.
vi.mock('src/components/MobileNav', async (importOriginal) => ({
  ...(await importOriginal<typeof import('src/components/MobileNav')>()),
  MobileNav: ({ items }: { items: NavEntry[] }) => (
    <ul>
      {items.flatMap(e => ('items' in e ? e.items : [e])).map(i => <li key={i.to} data-to={i.to}>{i.label}</li>)}
    </ul>
  ),
}));

vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));

const accountLinks = () => Array.from(document.querySelectorAll('li[data-to]')).map(li => li.getAttribute('data-to'));

function renderHeader() {
  return render(<MemoryRouter><Header /></MemoryRouter>);
}

afterEach(cleanup);

describe('Header account menu', () => {
  it('puts the Admin menu last, after the Account menu', () => {
    auth.isAdmin = true;
    renderHeader();
    const links = accountLinks();
    expect(links.indexOf('/admin/verify')).toBeGreaterThan(links.indexOf('/settings'));
  });

  it('lists the account pages, and no Admin menu, for everyone else', () => {
    auth.isAdmin = false;
    renderHeader();
    // No My Artists: the artist menu covers it (2026-11-08).
    expect(accountLinks()).toEqual(['/my-collection', '/my-saved-artists', '/settings']);
  });
});
