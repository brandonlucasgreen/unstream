// @vitest-environment jsdom
// The Appearance tab: pick, preview, save; and what it says to an artist who isn't on the plan.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PageAppearancePage } from 'src/pages/PageAppearancePage';

const session = { access_token: 'token' };
vi.mock('src/contexts/AuthContext', () => ({ useAuth: () => ({ session, isLoading: false }) }));
vi.mock('src/hooks/useReportArtistName', () => ({ useReportArtistName: () => undefined }));
vi.mock('src/hooks/usePrefersLightTheme', () => ({ usePrefersLightTheme: () => false }));
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

const mockFetch = vi.fn();
let state: Record<string, unknown>;
let putStatus: number;

beforeEach(() => {
  state = { artistName: 'The Band', onPlan: true, style: { accentColor: null, headingFont: null } };
  putStatus = 200;
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') return new Response(JSON.stringify(state));
    const { accentColor, headingFont } = JSON.parse(String(init.body));
    return new Response(JSON.stringify(putStatus === 200 ? { style: { accentColor, headingFont } } : { error: 'Something went wrong. Try again.' }), { status: putStatus });
  });
  vi.stubGlobal('fetch', mockFetch);
  render(
    <MemoryRouter initialEntries={['/artist-edit/the-band/appearance']}>
      <Routes><Route path="/artist-edit/:slug/appearance" element={<PageAppearancePage />} /></Routes>
    </MemoryRouter>,
  );
});
afterEach(cleanup);

const save = () => screen.getByRole('button', { name: 'Save appearance' }) as HTMLButtonElement;
const styles = () => [...document.querySelectorAll('style')].map(s => s.textContent).join('');

describe('the Appearance tab', () => {
  it('previews a pick, and saves both choices', async () => {
    fireEvent.click(await screen.findByRole('radio', { name: 'Teal' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Syne' }));
    expect(styles()).toContain('#45d1c5');
    expect(styles()).toContain("'Syne'");

    fireEvent.click(save());
    expect(await screen.findByRole('status')).not.toBeNull();
    const put = mockFetch.mock.calls.find(c => c[1]?.method === 'PUT')!;
    expect(JSON.parse(put[1].body)).toEqual({ slug: 'the-band', accentColor: 'teal', headingFont: 'syne' });
    expect(save().disabled).toBe(true);
  });

  it('keeps the pick and says so when saving fails', async () => {
    putStatus = 500;
    fireEvent.click(await screen.findByRole('radio', { name: 'Gold' }));
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toMatch(/went wrong/);
    expect((screen.getByRole('radio', { name: 'Gold' }) as HTMLInputElement).checked).toBe(true);
    expect(save().disabled).toBe(false);
  });
});

describe('without the plan', () => {
  it('says what it does, links to Manage Plan, and offers no picker', async () => {
    cleanup();
    state = { artistName: 'The Band', onPlan: false, style: { accentColor: 'gold', headingFont: null } };
    render(
      <MemoryRouter initialEntries={['/artist-edit/the-band/appearance']}>
        <Routes><Route path="/artist-edit/:slug/appearance" element={<PageAppearancePage />} /></Routes>
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: 'Manage plan' });
    expect(link.getAttribute('href')).toBe('/plan/the-band');
    expect(screen.getByText(/comes back with the plan/)).not.toBeNull();
    await waitFor(() => expect(screen.queryByRole('radio')).toBeNull());
  });
});
