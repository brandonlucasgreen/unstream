// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const mockUseAuth = vi.fn();
vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const getArtistNav = vi.fn();
vi.mock('../../src/services/artistNav', () => ({ getArtistNav: (...args: unknown[]) => getArtistNav(...args) }));

const captureException = vi.fn();
vi.mock('@sentry/react', () => ({ captureException: (...args: unknown[]) => captureException(...args) }));

const mockFetch = vi.fn();
global.fetch = mockFetch;

import { NotificationPreferences } from '../../src/components/NotificationPreferences';
import { RATE_LIMIT_MESSAGE } from '../../src/utils/rateLimit';

describe('NotificationPreferences', () => {
  beforeEach(() => {
    mockUseAuth.mockReturnValue({ session: { access_token: 'test-token' }, user: { id: 'user-1' } });
    getArtistNav.mockReset();
    getArtistNav.mockResolvedValue({ artists: [], tips: false, promote: false });
    mockFetch.mockReset();
    captureException.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the saved-artist toggles reflecting the fetched state', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: false, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });

    render(<NotificationPreferences />);

    await waitFor(() => {
      expect(screen.getByText('New releases')).not.toBeNull();
    });
    expect(screen.getByText('New places to support')).not.toBeNull();

    expect(screen.getByRole('switch', { name: 'New releases' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'New places to support' }).getAttribute('aria-checked')).toBe('false');
  });

  it('offers a fan no switch for the analytics recap, which only artists get', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });

    render(<NotificationPreferences />);

    await waitFor(() => {
      expect(screen.getByText('New releases')).not.toBeNull();
    });
    await waitFor(() => expect(getArtistNav).toHaveBeenCalledWith('user-1', 'test-token'));
    expect(screen.queryByRole('switch', { name: 'Analytics recap' })).toBeNull();
  });

  it('offers a verified artist the analytics recap switch, reflecting the stored preference', async () => {
    getArtistNav.mockResolvedValue({ artists: [{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }], tips: false, promote: false });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: false }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true }),
    });

    render(<NotificationPreferences />);

    const recap = await screen.findByRole('switch', { name: 'Analytics recap' });
    expect(recap.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(recap);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Analytics recap' }).getAttribute('aria-checked')).toBe('true');
    });
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/me/notification-preferences',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ weeklyAnalyticsRecap: true }) }),
    );
  });

  it('offers a switch for New Unstream features and tips and sends it when turned off', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: false }),
    });

    render(<NotificationPreferences />);

    const toggle = await screen.findByRole('switch', { name: 'New Unstream features and tips' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'New Unstream features and tips' }).getAttribute('aria-checked')).toBe('false');
    });
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ featuresAndTips: false });
  });

  it('toggles a preference off and reflects the server response', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: false, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });

    render(<NotificationPreferences />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'New releases' }).getAttribute('aria-checked')).toBe('true');
    });

    fireEvent.click(screen.getByRole('switch', { name: 'New releases' }));

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'New releases' }).getAttribute('aria-checked')).toBe('false');
    });

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/me/notification-preferences',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ newRelease: false }),
      }),
    );
  });

  it('shows an error and leaves the toggle unchanged when the update fails', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ newRelease: true, newPlatformLink: true, weeklyAnalyticsRecap: true, featuresAndTips: true }),
    });
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'Failed to update notification preferences' }),
    });

    render(<NotificationPreferences />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'New releases' }).getAttribute('aria-checked')).toBe('true');
    });

    fireEvent.click(screen.getByRole('switch', { name: 'New releases' }));

    await waitFor(() => {
      expect(screen.getByText('Failed to update notification preferences')).not.toBeNull();
    });
    expect(screen.getByRole('switch', { name: 'New releases' }).getAttribute('aria-checked')).toBe('true');
  });

  // A 429 is the shared per-IP budget refilling, not a fault. Reporting it as an exception is
  // what turned one rate-limited /settings load into five Sentry errors (UNSTREAM-WEB-12), none
  // of which said what had happened.
  it('explains a rate limit without reporting it to Sentry', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });

    render(<NotificationPreferences />);

    await waitFor(() => {
      expect(screen.getByText(RATE_LIMIT_MESSAGE)).not.toBeNull();
    });
    expect(captureException).not.toHaveBeenCalled();
    expect(screen.queryByText('Failed to load notification preferences.')).toBeNull();
  });
});
