// @vitest-environment jsdom
// The artist edit page's links and page sections are reordered by dragging a handle (the same
// sortable list as the embed customiser). The rows carry a page-only id for that, which must
// never reach the server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } }, isLoading: false }),
}));
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

const prepareLogo = vi.hoisted(() => vi.fn());
vi.mock('src/services/logoImage', () => ({ prepareLogo }));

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

  describe('logo and accent color', () => {
    const logo = { url: 'https://assets.example/logo.png', width: 600, height: 200 };
    const open = (state: Record<string, unknown> | null) => {
      forgetArtistNav();
      const answer = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (url.startsWith('/api/artist?')) return answer(artist);
        if (url === '/api/me/artist-nav') return answer({ artists: [], tips: true, plan: state !== null });
        if (url.startsWith('/api/page-style')) {
          return answer(init?.method === 'PUT' ? { style: { accentColor: 'gold', logo } } : { artistName: 'Kid Lightbulbs', ...state });
        }
        return answer({});
      });
      renderPage();
      return screen.findByRole('button', { name: 'Save changes' });
    };
    const styleSaves = () => fetchMock.mock.calls
      .filter(([url, init]) => url === '/api/page-style' && init?.method === 'PUT')
      .map(([, init]) => JSON.parse(init.body));

    it('are saved with the rest of the page, and only when changed', async () => {
      prepareLogo.mockResolvedValue({ url: 'data:image/png;base64,AAAA', width: 600, height: 200 });
      const save = await open({ onPlan: true, style: { accentColor: null, logo: null } });
      const file = await screen.findByLabelText('Logo file');

      fireEvent.click(save);
      await screen.findByText('Changes saved!');
      expect(styleSaves()).toEqual([]);

      fireEvent.click(screen.getByRole('radio', { name: 'Gold' }));
      fireEvent.click(save);
      await waitFor(() => expect(styleSaves()).toEqual([{ slug: 'kid-lightbulbs', accentColor: 'gold' }]));

      await screen.findByText('Changes saved!');
      fireEvent.change(file, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
      await waitFor(() => expect(screen.getAllByAltText('Kid Lightbulbs')[0].getAttribute('src')).toMatch(/^data:/));
      fireEvent.click(save);
      await waitFor(() => expect(styleSaves()[1]).toEqual({ slug: 'kid-lightbulbs', accentColor: 'gold', logo: 'AAAA' }));

      await screen.findByText('Changes saved!');
      fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
      fireEvent.click(save);
      await waitFor(() => expect(styleSaves()[2]).toEqual({ slug: 'kid-lightbulbs', accentColor: 'gold', logo: null }));
    });

    it('point to the plan without it, and say nothing while the plan is closed', async () => {
      await open({ onPlan: false, style: { accentColor: null, logo } });
      expect((await screen.findByRole('link', { name: 'Manage plan' })).getAttribute('href')).toBe('/plan/kid-lightbulbs');
      expect(screen.queryByText('Upload logo')).toBeNull();
      cleanup();

      await open(null);
      expect(screen.queryByRole('link', { name: 'Manage plan' })).toBeNull();
      expect(screen.queryByText('Upload logo')).toBeNull();
    });
  });
});
