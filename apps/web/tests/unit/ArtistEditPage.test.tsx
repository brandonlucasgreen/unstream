// @vitest-environment jsdom
// The artist edit page's links and page sections are reordered by dragging a handle (the same
// sortable list as the embed customiser). The rows carry a page-only id for that, which must
// never reach the server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } }, isLoading: false }),
}));
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

import { forgetArtistNav } from 'src/services/artistNav';
import { ArtistEditPage } from 'src/pages/ArtistEditPage';

const artist = {
  name: 'Kid Lightbulbs',
  imageUrl: null,
  platforms: [
    { sourceId: 'bandcamp', url: 'https://kidlightbulbs.bandcamp.com' },
    { sourceId: 'kofi', url: 'https://ko-fi.com/kidlightbulbs' },
    { sourceId: 'other', url: 'https://kidlightbulbs.com', displayName: 'Website' },
  ],
  profile: { bio: 'Hi', showBio: true, linkDividers: [2] },
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/artist-edit/kid-lightbulbs']}>
      <Routes><Route path="/artist-edit/:slug" element={<ArtistEditPage />} /></Routes>
    </MemoryRouter>,
  );

describe('ArtistEditPage', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
      if (url.startsWith('/api/artist?')) return Promise.resolve({ ok: true, json: () => Promise.resolve(artist) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('gives every link, divider and page section a drag handle, named for the screen reader', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Move Bandcamp' });
    expect(screen.getByRole('button', { name: 'Move Ko-fi' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move divider' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move Website' })).toBeTruthy();
    for (const section of ['Bio', 'Featured Release', 'Patronage', 'Marketplaces', 'Official', 'Social']) {
      expect(screen.getByRole('button', { name: `Move ${section}` })).toBeTruthy();
    }
    // The old up/down arrows are gone.
    expect(screen.queryByTitle('Move up')).toBeNull();
    expect(screen.getByText('Show bio on search results')).toBeTruthy();
  });

  it('saves links and dividers in order without the page-only row ids', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Move Bandcamp' });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true));
    const [, init] = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    const body = JSON.parse(String(init.body));
    expect(body.links).toEqual([
      { platform: 'bandcamp', url: 'https://kidlightbulbs.bandcamp.com' },
      { platform: 'kofi', url: 'https://ko-fi.com/kidlightbulbs' },
      { platform: 'divider' },
      { platform: 'other', url: 'https://kidlightbulbs.com', displayName: 'Website' },
    ]);
  });

  describe('page colors', () => {
    const none = { accentColor: null, backgroundColor: null };
    const open = ({ plan = true, onPlan = true, domain = null as string | null } = {}) => {
      forgetArtistNav();
      const answer = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (url.startsWith('/api/artist?')) return answer(artist);
        if (url === '/api/me/artist-nav') return answer({ artists: [], tips: true, plan });
        if (url.startsWith('/api/page-style')) {
          return answer(init?.method === 'PUT'
            ? { style: { accentColor: 'gold', backgroundColor: 'black' } }
            : { artistName: 'Kid Lightbulbs', style: none, onPlan, domain });
        }
        return answer({});
      });
      renderPage();
      return screen.findByRole('button', { name: 'Save changes' });
    };
    const styleCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/page-style'));
    const styleSaves = () => styleCalls().filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(init.body));

    it('are saved with the rest of the page, and only when changed', async () => {
      const save = await open({ domain: 'www.kid.example' });
      const accents = within(await screen.findByRole('group', { name: /^Buttons and links/ }));
      const backgrounds = within(screen.getByRole('group', { name: /^Background/ }));
      expect(screen.getByText('Premium')).toBeTruthy();
      expect(screen.getByText(/For your page and releases on www\.kid\.example/)).toBeTruthy();

      fireEvent.click(save);
      await screen.findByText('Changes saved!');
      expect(styleSaves()).toEqual([]);

      fireEvent.click(accents.getByRole('radio', { name: 'Gold' }));
      fireEvent.click(backgrounds.getByRole('radio', { name: 'Black' }));
      fireEvent.click(save);
      await waitFor(() => expect(styleSaves()).toEqual([{ slug: 'kid-lightbulbs', accentColor: 'gold', backgroundColor: 'black' }]));
    });

    it('point to the custom domain while there is none', async () => {
      await open();
      expect((await screen.findByRole('link', { name: 'connect one' })).getAttribute('href')).toBe('/artist-edit/kid-lightbulbs/domain');
    });

    it('are an offer, not a picker, without the plan', async () => {
      await open({ onPlan: false });
      expect((await screen.findByRole('link', { name: 'Manage plan' })).getAttribute('href')).toBe('/plan/kid-lightbulbs');
      expect(screen.queryByRole('radio', { name: 'Gold' })).toBeNull();
    });

    it("aren't there at all while the plan is closed to the account", async () => {
      await open({ plan: false });
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/me/artist-nav')).toBe(true));
      expect(screen.queryByText('Page colors')).toBeNull();
      expect(styleCalls()).toEqual([]);
    });
  });
});
