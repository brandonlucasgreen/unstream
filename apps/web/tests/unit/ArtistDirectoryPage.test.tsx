// @vitest-environment jsdom
// UNS-223: the /artists header invites artists without a profile to claim theirs.
//
// What's worth locking: the claim CTA renders only on the Indie Artist Index (/artists)
// and only after the directory loads (it appears with the count), while the sibling
// "Artists You Know" page (/known-artists) — the unclaimed pre-generated index —
// stays CTA-free since those artists don't have a page to claim.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ArtistDirectoryPage } from 'src/pages/ArtistDirectoryPage';
import { KnownArtistsPage } from 'src/pages/KnownArtistsPage';

vi.mock('src/components/Header', () => ({ Header: () => null }));
vi.mock('src/components/Footer', () => ({ Footer: () => null }));
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));
// A fresh Response per call (a body can be read once), stubbed before every test: stubbing once
// at module level left the second test on the real fetch, whose failure the page used to render
// as "0 artists" — which is how that test passed.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
    new Response(JSON.stringify({ artists: [] }), { headers: { 'content-type': 'application/json' } }),
  ));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage(page: React.ReactElement, path = '/artists') {
  return render(<MemoryRouter initialEntries={[path]}>{page}<ShowLocation /></MemoryRouter>);
}

/** The router's address, rendered so a test can read what the search wrote into it. */
function ShowLocation() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function serve(artists: { slug: string; name: string; imageUrl: string | null }[]) {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
    new Response(JSON.stringify({ artists }), { headers: { 'content-type': 'application/json' } }),
  ));
}

describe('ArtistDirectoryPage claim CTA (UNS-223)', () => {
  it('shows the claim-invitation copy once the directory has loaded', async () => {
    renderPage(<ArtistDirectoryPage />);

    // Loads with the count, not before — the CTA belongs with real content.
    expect(screen.queryByText(/Are you an independent human artist\?/)).toBeNull();
    expect(await screen.findByText(/Are you an independent human artist\?/)).toBeTruthy();
    expect(screen.getByText(/Claim your Unstream page by searching for it above/)).toBeTruthy();
    const cta = screen.getByText(/Are you an independent human artist\?/).closest('p')!;
    expect(cta.textContent).toBe(
      'Are you an independent human artist? Claim your Unstream page by searching for it above, then clicking the \u201cClaim your artist page\u201d link.',
    );

    const subtitle = screen.getByText(/verified artists? on platforms that pay fairly/);
    expect(subtitle.textContent).toBe('0 verified artists on platforms that pay fairly');
  });

  it('does not show the claim CTA on the unclaimed Artists You Know index', async () => {
    renderPage(<KnownArtistsPage />);

    expect(await screen.findByText(/you know .* music available for direct purchase/)).toBeTruthy();
    expect(screen.queryByText(/independent human artist/)).toBeNull();
  });
});
// Audit 2026-10-25 #7: a failed load used to fall through to "0 verified artists".
describe('ArtistIndexPage when the directory fails to load', () => {
  it('says it could not load, with a retry, instead of reporting zero artists', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValue(new Response(JSON.stringify({ artists: [{ slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', imageUrl: null }] }), {
        headers: { 'content-type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ArtistDirectoryPage />);

    expect((await screen.findByRole('alert')).textContent).toContain("couldn't load");
    expect(screen.queryByText(/0 verified artists/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('1 verified artist on platforms that pay fairly')).toBeTruthy();
  });
});

describe('ArtistIndexPage search', () => {
  const artists = [
    { slug: 'bjork', name: 'Björk', imageUrl: 'https://yt3.googleusercontent.com/a=s900-c-k' },
    { slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', imageUrl: null },
    { slug: 'the-beths', name: 'The Beths', imageUrl: 'https://f4.bcbits.com/img/1_23.jpg' },
  ];

  it('filters as you type, keeps the search in the address, and counts the matches', async () => {
    serve(artists);
    renderPage(<ArtistDirectoryPage />);

    const input = await screen.findByLabelText('Find an artist in this index');
    fireEvent.change(input, { target: { value: 'bjork' } });

    expect(screen.getByRole('link', { name: /Björk/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Kid Lightbulbs/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('1 artist matches');
    expect(screen.getByTestId('location').textContent).toBe('/artists?q=bjork');
    // The letter bar is for browsing; it goes while searching.
    expect(screen.queryByRole('navigation', { name: 'Jump to letter' })).toBeNull();

    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByTestId('location').textContent).toBe('/artists');
    expect(screen.getByRole('navigation', { name: 'Jump to letter' })).toBeTruthy();
  });

  it('opens with the search from a shared address already applied', async () => {
    serve(artists);
    renderPage(<ArtistDirectoryPage />, '/artists?q=beths');

    expect(((await screen.findByLabelText('Find an artist in this index')) as HTMLInputElement).value).toBe('beths');
    expect(screen.getByRole('link', { name: /The Beths/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Björk/ })).toBeNull();
  });

  it('offers a search of every platform when nobody in the index matches', async () => {
    serve(artists);
    renderPage(<ArtistDirectoryPage />, '/artists?q=radiohead');

    expect(await screen.findByText(/No artist in this index matches “radiohead”/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Search every platform for “radiohead”' });
    expect(link.getAttribute('href')).toBe('/?q=radiohead');
  });

  it('loads photos lazily, at a fixed size, and asks for small ones', async () => {
    serve(artists);
    const { container } = renderPage(<ArtistDirectoryPage />);
    await screen.findByLabelText('Find an artist in this index');

    const images = [...container.querySelectorAll('img')];
    expect(images).toHaveLength(2);
    for (const img of images) {
      expect(img.getAttribute('loading')).toBe('lazy');
      expect(img.getAttribute('decoding')).toBe('async');
      expect(img.getAttribute('width')).toBe('36');
    }
    expect(images.map(img => img.getAttribute('src')).sort()).toEqual([
      'https://f4.bcbits.com/img/1_3.jpg',
      'https://yt3.googleusercontent.com/a=s72-c-k',
    ]);
  });

  it('shows the initial in place of a photo that fails to load', async () => {
    serve(artists);
    const { container } = renderPage(<ArtistDirectoryPage />, '/artists?q=beths');
    await screen.findByLabelText('Find an artist in this index');

    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: /The Beths/ }).textContent).toContain('T');
  });

  it('draws the first 100 matches of a big list, and the rest on request', async () => {
    serve(Array.from({ length: 250 }, (_, i) => ({ slug: `band-${i}`, name: `Band ${String(i).padStart(3, '0')}`, imageUrl: null })));
    renderPage(<KnownArtistsPage />, '/known-artists?q=band');

    expect(await screen.findByText('250 artists match')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /^B?Band/ })).toHaveLength(100);

    fireEvent.click(screen.getByRole('button', { name: 'Show all 250 matches' }));
    expect(screen.getAllByRole('link', { name: /^B?Band/ })).toHaveLength(250);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });
});
