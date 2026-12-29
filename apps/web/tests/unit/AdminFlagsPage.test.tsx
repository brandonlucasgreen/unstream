// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AdminFlagsPage } from 'src/pages/AdminFlagsPage';

vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ isAdmin: true, session: { access_token: 'admin-token' } }),
}));

vi.mock('src/components/Header', () => ({
  Header: () => null,
}));

vi.mock('@sentry/react', () => ({
  captureException: vi.fn(),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const OFF = { artistPlan: false, mbIndex: false };

/** GET returns `getFlags`; POST echoes `postFlags` (or fails, when `postFails`). */
function setupFetchMock({
  getFlags = { ...OFF },
  postFlags,
  postFails = false,
}: { getFlags?: Record<string, boolean>; postFlags?: Record<string, boolean>; postFails?: boolean } = {}) {
  mockFetch.mockReset();
  mockFetch.mockImplementation((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (postFails) {
        return Promise.resolve({
          ok: false,
          status: 503,
          json: async () => ({ error: 'Feature flag store is unavailable — the flag was not changed' }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ flags: postFlags }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ flags: getFlags }) });
  });
}

const switchFor = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;
const postCall = () => mockFetch.mock.calls.find(call => call[1]?.method === 'POST');

describe('AdminFlagsPage', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => cleanup());

  it('renders one toggle per flag the server reports, with its caption', async () => {
    setupFetchMock();
    render(<AdminFlagsPage />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Artist plan' })).not.toBeNull();
    });

    expect(screen.getAllByRole('switch')).toHaveLength(2);
    expect(switchFor('Artist plan').getAttribute('aria-checked')).toBe('false');
    expect(switchFor('MusicBrainz index').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/artists can buy the \$2 plan/)).not.toBeNull();
    expect(screen.getByText(/search reads MusicBrainz from our own copy/)).not.toBeNull();

    expect(mockFetch.mock.calls[0][0]).toBe('/api/admin/flags');
  });

  it('shows a flag the server reports as on', async () => {
    setupFetchMock({ getFlags: { artistPlan: true, mbIndex: false } });
    render(<AdminFlagsPage />);

    await waitFor(() => {
      expect(switchFor('Artist plan').getAttribute('aria-checked')).toBe('true');
    });
    // Each flag is independent of the others.
    expect(switchFor('MusicBrainz index').getAttribute('aria-checked')).toBe('false');
  });

  it('toggles one flag on its own', async () => {
    setupFetchMock({ postFlags: { artistPlan: false, mbIndex: true } });
    render(<AdminFlagsPage />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'MusicBrainz index' })).not.toBeNull();
    });

    fireEvent.click(switchFor('MusicBrainz index'));

    await waitFor(() => {
      expect(postCall()).toBeDefined();
    });
    expect(JSON.parse(postCall()[1].body)).toEqual({ flag: 'mbIndex', enabled: true });
    expect(switchFor('Artist plan').getAttribute('aria-checked')).toBe('false');
  });

  it('moves the switch on click and POSTs the flag and its new value', async () => {
    setupFetchMock({ postFlags: { artistPlan: true, mbIndex: false } });
    render(<AdminFlagsPage />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Artist plan' })).not.toBeNull();
    });

    fireEvent.click(switchFor('Artist plan'));

    // Optimistic: the switch has already moved, before the server answers.
    expect(switchFor('Artist plan').getAttribute('aria-checked')).toBe('true');

    await waitFor(() => {
      expect(postCall()).toBeDefined();
    });
    expect(postCall()[0]).toBe('/api/admin/flags');
    expect(JSON.parse(postCall()[1].body)).toEqual({ flag: 'artistPlan', enabled: true });
    expect((postCall()[1].headers as Record<string, string>).Authorization).toBe('Bearer admin-token');
  });

  it('reverts the switch and says so when the write fails', async () => {
    setupFetchMock({ postFails: true });
    render(<AdminFlagsPage />);

    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Artist plan' })).not.toBeNull();
    });

    fireEvent.click(switchFor('Artist plan'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).not.toBeNull();
    });
    // Reverted: an optimistic move must not survive a failed write.
    expect(switchFor('Artist plan').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('alert').textContent).toContain('unavailable');
  });
});
