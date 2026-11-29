// @vitest-environment jsdom
// The "put it in your bio" card shown when a claim is verified: the page's address in plain view,
// copy, a QR code, and a Promote link for the owner only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = vi.hoisted(() => ({
  value: {
    user: null as { id: string } | null,
    session: null as { access_token: string } | null,
  },
}));
const nav = vi.hoisted(() => ({ getArtistNav: vi.fn() }));

vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => auth.value }));
vi.mock('../../src/services/artistNav', () => ({ getArtistNav: nav.getArtistNav }));

import { ShareYourPageCard } from '../../src/components/ShareYourPageCard';
import { qrSvg, artistPageUrl, artistPageDisplayUrl, qrFileName } from '../../src/components/ShareYourPageCardUtils';

function renderCard() {
  return render(
    <MemoryRouter>
      <ShareYourPageCard slug="kid-lightbulbs" artistName="Kid Lightbulbs" />
    </MemoryRouter>,
  );
}

describe('ShareYourPageCardUtils', () => {
  it('builds the public page address', () => {
    expect(artistPageUrl('kid-lightbulbs')).toBe('https://unstream.stream/a/kid-lightbulbs');
    expect(artistPageDisplayUrl('kid-lightbulbs')).toBe('unstream.stream/a/kid-lightbulbs');
    expect(qrFileName('kid-lightbulbs', 'png')).toBe('unstream-qr-kid-lightbulbs.png');
  });

  it('draws black modules on a white square, with a four-module quiet zone', () => {
    const svg = qrSvg('https://unstream.stream/a/kid-lightbulbs');
    const size = Number(svg.match(/viewBox="0 0 (\d+) \1"/)?.[1]);
    // A version 3 code (29 modules) fits this address at level M; plus 4 blank modules each side.
    expect(size).toBe(29 + 8);
    expect(svg).toContain(`<rect width="${size}" height="${size}" fill="#ffffff"/>`);
    expect(svg).toContain('fill="#000000"');
    // The top-left finder pattern starts right after the quiet zone.
    expect(svg).toContain('M4 4h1v1h-1z');
    expect(svg).not.toContain('M3 3h1v1h-1z');
  });

  it('gives different addresses different codes', () => {
    expect(qrSvg('https://unstream.stream/a/one')).not.toBe(qrSvg('https://unstream.stream/a/two'));
  });
});

describe('ShareYourPageCard', () => {
  beforeEach(() => {
    auth.value = { user: null, session: null };
    nav.getArtistNav.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the page address, a copy button and the QR code', () => {
    renderCard();
    const link = screen.getByRole('link', { name: 'unstream.stream/a/kid-lightbulbs' });
    expect(link.getAttribute('href')).toBe('https://unstream.stream/a/kid-lightbulbs');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(screen.getByAltText('QR code for unstream.stream/a/kid-lightbulbs')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download SVG' })).toBeTruthy();
  });

  it('copies the clean page address', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith('https://unstream.stream/a/kid-lightbulbs');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy());
  });

  it('shows no Promote link to someone signed out, and asks nothing', () => {
    renderCard();
    expect(screen.queryByText('Set up Promote')).toBeNull();
    expect(nav.getArtistNav).not.toHaveBeenCalled();
  });

  it('links a non-admin owner to Promote once the server says it is open', async () => {
    auth.value = { user: { id: 'user-1' }, session: { access_token: 'token' } };
    nav.getArtistNav.mockResolvedValue({
      artists: [{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }],
      tips: false,
      promote: true,
    });
    renderCard();
    const link = await screen.findByRole('link', { name: 'Set up Promote' });
    expect(link.getAttribute('href')).toBe('/promote/kid-lightbulbs');
    expect(nav.getArtistNav).toHaveBeenCalledWith('user-1', 'token');
  });

  it('hides Promote when the server says it is closed', async () => {
    auth.value = { user: { id: 'user-1' }, session: { access_token: 'token' } };
    nav.getArtistNav.mockResolvedValue({
      artists: [{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }],
      tips: false,
      promote: false,
    });
    renderCard();
    await waitFor(() => expect(nav.getArtistNav).toHaveBeenCalled());
    expect(screen.queryByText('Set up Promote')).toBeNull();
  });

  it('hides Promote from a signed-in visitor who does not own the page', async () => {
    auth.value = { user: { id: 'user-2' }, session: { access_token: 'token' } };
    nav.getArtistNav.mockResolvedValue({
      artists: [{ name: 'Someone Else', slug: 'someone-else' }],
      tips: false,
      promote: true,
    });
    renderCard();
    await waitFor(() => expect(nav.getArtistNav).toHaveBeenCalled());
    expect(screen.queryByText('Set up Promote')).toBeNull();
  });
});
