// @vitest-environment jsdom
// Manage Plan for the $2 plan: the prices and features it sells, and no mention of the fan list,
// which comes with the later $5 plan (docs/specs/artist-plan-spec.md).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ArtistPlanPage } from 'src/pages/ArtistPlanPage';

const session = { access_token: 'token' };
vi.mock('src/contexts/AuthContext', () => ({ useAuth: () => ({ session, isLoading: false }) }));
vi.mock('src/hooks/useReportArtistName', () => ({ useReportArtistName: () => undefined }));
vi.mock('@sentry/react', () => ({ captureException: vi.fn() }));

const PRICES = { basic: { monthCents: 200, yearCents: 2000 } };
const mockFetch = vi.fn();
let plan: Record<string, unknown>;

function show() {
  render(
    <MemoryRouter initialEntries={['/plan/the-band']}>
      <Routes><Route path="/plan/:slug" element={<ArtistPlanPage />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  plan = { open: true, available: true, artistName: 'The Band', active: false, fans: false, plan: null, prices: PRICES };
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') return json({ error: 'Stopped here by the test' }, 400);
    if (url.startsWith('/api/artist-plan')) return json(plan);
    if (url.startsWith('/api/tracked-links')) return json({ artistName: 'The Band', onPlan: true, links: [] });
    if (url.startsWith('/api/custom-domain')) return json({ available: true, cnameTarget: 'x', onPlan: true, domain: null });
    if (url.startsWith('/api/artist-fans')) return json({ onPlan: true, confirmed: 3, pending: 0, fans: [] });
    return json({}, 404);
  });
  vi.stubGlobal('fetch', mockFetch);
});
afterEach(cleanup);

describe('Manage Plan', () => {
  it('sells the plan at $2 a month or $20 a year, without the fan list', async () => {
    show();
    // Yearly is the default: the primary button, and the first one.
    const yearly = await screen.findByRole('button', { name: '$20 a year' });
    expect(yearly.className).toContain('btn-primary');
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['$20 a year', '$2 a month']);
    expect(document.body.textContent).not.toMatch(/fan list|sign-up/i);
    // Everything that differs from free, and nothing that doesn't.
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Use a custom domain', 'Remove Unstream branding', 'Customize page colors',
      'Create tracked release links to see which posts bring clicks', 'Full analytics beyond the past 30 days',
    ]);

    fireEvent.click(yearly);
    await waitFor(() => expect(mockFetch.mock.calls.some(c => c[1]?.method === 'POST')).toBe(true));
    const post = mockFetch.mock.calls.find(c => c[1]?.method === 'POST')!;
    expect(JSON.parse(post[1].body)).toEqual({ slug: 'the-band', action: 'checkout', tier: 'basic', interval: 'year' });
  });

  it("leaves the fan list out of a $2 artist's usage, and doesn't ask for it", async () => {
    Object.assign(plan, { active: true, plan: { status: 'active', interval: 'month', currentPeriodEnd: null, cancelAtPeriodEnd: false } });
    show();
    expect(await screen.findByText('Not connected')).not.toBeNull();
    expect(document.body.textContent).not.toMatch(/fan list/i);
    // Bought, so no pitch: just what each feature is doing.
    expect(screen.queryByText('Use a custom domain')).toBeNull();
    expect(screen.getByRole('link', { name: 'Analytics' }).getAttribute('href')).toBe('/analytics/the-band');
    expect(mockFetch.mock.calls.some(c => String(c[0]).startsWith('/api/artist-fans'))).toBe(false);
  });

  it("shows the admin every feature as free, with checkout still there to try", async () => {
    Object.assign(plan, { free: true, fans: true });
    show();
    expect(await screen.findByText('3 fans')).not.toBeNull();
    expect(screen.getByText(/Free on your own artists/)).not.toBeNull();
    expect(screen.getByRole('button', { name: '$20 a year' })).not.toBeNull();
  });

  it('shows it once a plan includes one', async () => {
    Object.assign(plan, { active: true, fans: true, plan: { status: 'active', interval: 'month', currentPeriodEnd: null, cancelAtPeriodEnd: false } });
    show();
    expect(await screen.findByText('3 fans')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Fan list' }).getAttribute('href')).toBe('/fans/the-band');
  });
});
