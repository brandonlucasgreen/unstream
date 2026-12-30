// @vitest-environment jsdom
// Tracked links: a new link goes to the artist page unless a release is picked.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const session = vi.hoisted(() => ({ access_token: 'token' }));
vi.mock('../../src/contexts/AuthContext', () => ({ useAuth: () => ({ session, isLoading: false }) }));
vi.mock('../../src/hooks/useReportArtistName', () => ({ useReportArtistName: () => {} }));

import { TrackedLinksPage } from '../../src/pages/TrackedLinksPage';

const link = {
  id: '1', code: 'poster', label: 'Poster', releaseTitle: 'Night Market',
  url: 'https://unstream.stream/a/the-band/night-market?l=poster', createdAt: '2026-12-29', visits: 3, clicks: 3,
  stores: [{ name: 'Bandcamp', clicks: 2 }, { name: 'Mirlo', clicks: 1 }],
};
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(
  init?.method === 'POST' ? { links: [link] } : { artistName: 'The Band', onPlan: true, links: [], releases: [{ id: 'r1', title: 'Night Market' }] },
), { headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => { fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(cleanup);

it('makes a link to the artist page, or to the release picked', async () => {
  render(
    <MemoryRouter initialEntries={['/artist-edit/the-band/links']}>
      <Routes><Route path="/artist-edit/:slug/links" element={<TrackedLinksPage />} /></Routes>
    </MemoryRouter>,
  );
  const make = () => {
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Poster' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make link' }));
  };
  const sent = () => fetchMock.mock.calls.filter(c => c[1]?.method === 'POST').map(c => JSON.parse(String(c[1]!.body)));

  const target = await screen.findByLabelText('Goes to');
  make();
  await waitFor(() => expect(sent()).toEqual([{ slug: 'the-band', label: 'Poster', releaseId: null }]));

  expect(await screen.findByText('Goes to Night Market')).not.toBeNull();
  expect(screen.getByText('Bandcamp 2 · Mirlo 1')).not.toBeNull();
  fireEvent.change(target, { target: { value: 'r1' } });
  make();
  await waitFor(() => expect(sent()[1]).toEqual({ slug: 'the-band', label: 'Poster', releaseId: 'r1' }));
});
