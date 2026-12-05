// @vitest-environment jsdom
// The artist-facing release curation page (spec §11).
//
// What's worth locking: the merge button on a flagged pair sends the *current* release as
// keepId and its flagged counterpart as dropId (never swapped — that would merge away the
// release the artist is looking at), and the add-release form actually reaches the network
// with the fields the artist typed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Sentry from '@sentry/react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ArtistReleasesPage } from 'src/pages/ArtistReleasesPage';
import { applyPendingOrder } from 'src/utils/releaseOrder';

const mockSession = { access_token: 'user-token' };
vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ session: mockSession }),
}));

vi.mock('src/components/Header', () => ({
  Header: () => null,
}));

vi.mock('@sentry/react', () => ({
  captureException: vi.fn(),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function releaseItem(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    title: 'Ruined Castle',
    slug: 'ruined-castle',
    releaseType: 'album',
    releaseDate: '2024-06-01',
    datePrecision: 'day',
    artworkUrl: null,
    isHidden: false,
    needsReview: false,
    flaggedAgainst: null,
    displayOrder: null,
    sources: [{ platform: 'bandcamp', url: 'https://x.bandcamp.com/album/ruined-castle' }],
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/releases/kid-lightbulbs']}>
      <Routes>
        <Route path="/releases/:slug" element={<ArtistReleasesPage />} />
      </Routes>
    </MemoryRouter>
  );
}

function setupFetchMock(releases: unknown[], catalog?: unknown, imageCredits = false) {
  mockFetch.mockReset();
  mockFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (!init || init.method === undefined) {
      // GET
      return Promise.resolve({ ok: true, json: async () => ({ releases, catalog, imageCredits }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
  });
}

describe('ArtistReleasesPage', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('lists releases fetched for this artist', async () => {
    setupFetchMock([releaseItem()]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Ruined Castle')).toBeTruthy());
  });

  it('shows a needs-review release with its flagged counterpart', async () => {
    setupFetchMock([
      releaseItem({
        id: '11111111-1111-1111-1111-111111111111',
        needsReview: true,
        flaggedAgainst: { id: '22222222-2222-2222-2222-222222222222', title: 'Ruined Castle (Deluxe)' },
      }),
    ]);
    renderPage();

    await waitFor(() => {
      expect(screen.getByText(/Possible duplicate of/)).toBeTruthy();
      expect(screen.getByText('Ruined Castle (Deluxe)')).toBeTruthy();
    });
  });

  // The one bug that would matter: the merge call must keep the release being viewed, not
  // swap in its counterpart as the survivor.
  it('merges keeping the current release, dropping its flagged counterpart', async () => {
    setupFetchMock([
      releaseItem({
        id: '11111111-1111-1111-1111-111111111111',
        needsReview: true,
        flaggedAgainst: { id: '22222222-2222-2222-2222-222222222222', title: 'Ruined Castle (Deluxe)' },
      }),
    ]);
    renderPage();

    await waitFor(() => screen.getByText('Same release — keep this one'));
    fireEvent.click(screen.getByText('Same release — keep this one'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall![1].body);
      expect(body).toMatchObject({
        action: 'merge',
        keepId: '11111111-1111-1111-1111-111111111111',
        dropId: '22222222-2222-2222-2222-222222222222',
      });
    });
  });

  it('toggles hide/unhide with the right release id', async () => {
    setupFetchMock([releaseItem()]);
    renderPage();

    await waitFor(() => screen.getByText('Hide'));
    fireEvent.click(screen.getByText('Hide'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall![1].body)).toMatchObject({
        action: 'hide',
        releaseId: '11111111-1111-1111-1111-111111111111',
      });
    });
  });

  it('submits the add-release form with the typed fields', async () => {
    setupFetchMock([]);
    renderPage();

    await waitFor(() => screen.getByText('+ Add a release we missed'));
    fireEvent.click(screen.getByText('+ Add a release we missed'));

    fireEvent.change(screen.getByPlaceholderText('Release title'), { target: { value: 'A New EP' } });
    const urlInputs = screen.getAllByPlaceholderText('https://...');
    fireEvent.change(urlInputs[urlInputs.length - 1], { target: { value: 'https://x.bandcamp.com/album/new-ep' } });

    fireEvent.click(screen.getByText('Add release'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall![1].body);
      expect(body.action).toBe('create');
      expect(body.title).toBe('A New EP');
      expect(body.url).toBe('https://x.bandcamp.com/album/new-ep');
    });
  });

  // Adding a link is the action most likely to be typed slightly wrong, and it used to fail
  // invisibly: the server rejects a scheme-less URL, and the only report of that was a banner
  // above the whole release list, off-screen from the form.
  it('adds a link, sending a scheme-less address as https', async () => {
    setupFetchMock([releaseItem()]);
    renderPage();

    await waitFor(() => screen.getByText('Edit / add link'));
    fireEvent.click(screen.getByText('Edit / add link'));

    const urlInputs = screen.getAllByPlaceholderText('https://...');
    fireEvent.change(urlInputs[urlInputs.length - 1], {
      target: { value: 'subvert.fm/kid-lightbulbs/infinite-normal' },
    });
    fireEvent.click(screen.getByText('Add link'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall![1].body);
      expect(body.action).toBe('addLink');
      expect(body.url).toBe('https://subvert.fm/kid-lightbulbs/infinite-normal');
    });
    await waitFor(() => expect(screen.getByText('Link added.')).toBeTruthy());
  });

  it('reports a rejected link beside the field and keeps what was typed', async () => {
    mockFetch.mockReset();
    mockFetch.mockImplementation((_url: string, init?: RequestInit) => {
      if (!init || init.method === undefined) {
        return Promise.resolve({ ok: true, json: async () => ({ releases: [releaseItem()] }) });
      }
      return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: 'Unknown platform' }) });
    });
    renderPage();

    await waitFor(() => screen.getByText('Edit / add link'));
    fireEvent.click(screen.getByText('Edit / add link'));

    const urlInputs = screen.getAllByPlaceholderText('https://...') as HTMLInputElement[];
    const urlInput = urlInputs[urlInputs.length - 1];
    fireEvent.change(urlInput, { target: { value: 'https://subvert.fm/a/b' } });
    fireEvent.click(screen.getByText('Add link'));

    await waitFor(() => expect(screen.getByText(/Couldn't add that link/)).toBeTruthy());
    expect(urlInput.value).toBe('https://subvert.fm/a/b');
  });

  // Behind the imageCredits flag: the field follows the server's answer, never isAdmin.
  it('offers the artwork credit to a non-admin once the server says yes, and only then', async () => {
    setupFetchMock([releaseItem({ artworkCredit: 'Cover art by Jane Doe' })]);
    renderPage();
    fireEvent.click(await screen.findByText('Edit / add link'));
    expect(screen.queryByLabelText('Artwork credit')).toBeNull();
    expect(screen.queryByText('Cover art by Jane Doe')).toBeNull();
    cleanup();

    setupFetchMock([releaseItem({ artworkCredit: 'Cover art by Jane Doe' })], undefined, true);
    renderPage();
    fireEvent.click(await screen.findByText('Edit / add link'));
    const field = screen.getByLabelText('Artwork credit') as HTMLInputElement;
    expect(field.value).toBe('Cover art by Jane Doe');
    fireEvent.change(field, { target: { value: 'Art by Sam Lee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes to Ruined Castle' }));
    await waitFor(() => {
      const save = mockFetch.mock.calls.find(c => c[1]?.method === 'POST');
      expect(JSON.parse(save![1].body)).toMatchObject({ action: 'update', artworkCredit: 'Art by Sam Lee' });
    });
  });

  it('shows an empty state when there is nothing catalogued', async () => {
    setupFetchMock([]);
    renderPage();
    await waitFor(() => expect(screen.getByText('No releases catalogued yet.')).toBeTruthy());
  });
});

describe('applyPendingOrder', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const c = { id: 'c' };

  // Audit 2026-10-25 #7: a failed load used to show its error *and* "No releases catalogued yet"
  // with the add-release controls, a claim about a catalogue the page never received.
  it('shows a retry, not an empty catalogue, when the releases fail to load', async () => {
    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'Database unavailable' }) })
      .mockResolvedValue({ ok: true, json: async () => ({ releases: [releaseItem()] }) });
    renderPage();

    const retry = await screen.findByRole('button', { name: /try loading your releases again/i });
    expect(screen.getByText('Database unavailable')).toBeTruthy();
    expect(screen.queryByText('No releases catalogued yet.')).toBeNull();
    expect(screen.queryByText('+ Add a release we missed')).toBeNull();

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByText('Ruined Castle')).toBeTruthy());
  });

  // A stale slug or an unverified claim is the server's 404/403, not a fault worth paging Sentry.
  it('shows a missing artist without reporting it to Sentry', async () => {
    vi.mocked(Sentry.captureException).mockClear();
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Artist not found' }) });
    renderPage();

    expect(await screen.findByText('Artist not found')).toBeTruthy();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('still reports a server failure to Sentry', async () => {
    vi.mocked(Sentry.captureException).mockClear();
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'Database unavailable' }) });
    renderPage();

    await screen.findByText('Database unavailable');
    expect(Sentry.captureException).toHaveBeenCalled();
  });

  it('leaves the server order alone when nothing is pending', () => {
    expect(applyPendingOrder([a, b, c], null)).toEqual([a, b, c]);
  });

  it('applies the artist\'s arrangement', () => {
    expect(applyPendingOrder([a, b, c], ['c', 'a', 'b'])).toEqual([c, a, b]);
  });

  // The case this helper exists for: any other action on the page refetches, and a release
  // catalogued since the page loaded arrives with no place in the pending arrangement. It has to
  // land at the end, in its server order — not in the middle of an order it was never part of,
  // and not by way of a NaN comparator that leaves the whole list arbitrary.
  it('puts releases the artist has not placed after the ones they have, in server order', () => {
    const d = { id: 'd' };
    expect(applyPendingOrder([a, b, c, d], ['c', 'a'])).toEqual([c, a, b, d]);
  });
});

describe('ArtistReleasesPage — manual ordering', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  const FIRST = releaseItem({ id: '11111111-1111-1111-1111-111111111111', title: 'Ruined Castle' });
  const SECOND = releaseItem({ id: '22222222-2222-2222-2222-222222222222', title: 'Infinite Normal' });

  /** Titles in DOM order — what the artist actually sees, rather than what state holds. */
  function titlesInOrder() {
    return screen.getAllByText(/^(Ruined Castle|Infinite Normal)$/).map(el => el.textContent);
  }

  it('offers no arrows when there is only one release to arrange', async () => {
    setupFetchMock([FIRST]);
    renderPage();
    await waitFor(() => screen.getByText('Ruined Castle'));
    expect(screen.queryByLabelText(/Move Ruined Castle/)).toBeNull();
  });

  it('moves a release down and saves the whole arrangement in order', async () => {
    setupFetchMock([FIRST, SECOND]);
    renderPage();

    await waitFor(() => screen.getByLabelText('Move Ruined Castle down'));
    fireEvent.click(screen.getByLabelText('Move Ruined Castle down'));

    // Nothing is written until the artist says so — the arrows rearrange locally.
    expect(mockFetch.mock.calls.some(call => call[1]?.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByText('Save order'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall![1].body)).toEqual({
        slug: 'kid-lightbulbs',
        action: 'reorder',
        releaseIds: [SECOND.id, FIRST.id],
      });
    });
  });

  it('discards an unsaved arrangement without writing anything', async () => {
    setupFetchMock([FIRST, SECOND]);
    renderPage();

    await waitFor(() => screen.getByLabelText('Move Infinite Normal up'));
    fireEvent.click(screen.getByLabelText('Move Infinite Normal up'));
    fireEvent.click(screen.getByText('Discard'));

    expect(screen.queryByText('Save order')).toBeNull();
    expect(mockFetch.mock.calls.some(call => call[1]?.method === 'POST')).toBe(false);
  });

  // An unsaved arrangement must survive the refetch that every other action triggers, or the
  // artist loses their work to a click on "Hide".
  it('keeps an unsaved arrangement across another action\'s refetch', async () => {
    setupFetchMock([FIRST, SECOND]);
    renderPage();

    await waitFor(() => screen.getByLabelText('Move Infinite Normal up'));
    fireEvent.click(screen.getByLabelText('Move Infinite Normal up'));
    fireEvent.click(screen.getAllByText('Hide')[0]);

    await waitFor(() => expect(mockFetch.mock.calls.filter(call => !call[1]?.method).length).toBe(2));
    expect(screen.getByText('Save order')).toBeTruthy();
    expect(titlesInOrder()).toEqual(['Infinite Normal', 'Ruined Castle']);
  });

  it('offers a reset only once an order has been stored, and clears it', async () => {
    setupFetchMock([FIRST, SECOND]);
    renderPage();
    await waitFor(() => screen.getByText('Ruined Castle'));
    expect(screen.queryByText('Reset to newest first')).toBeNull();

    cleanup();
    setupFetchMock([{ ...FIRST, displayOrder: 0 }, { ...SECOND, displayOrder: 1 }]);
    renderPage();

    await waitFor(() => screen.getByText('Reset to newest first'));
    fireEvent.click(screen.getByText('Reset to newest first'));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall![1].body)).toEqual({ slug: 'kid-lightbulbs', action: 'resetOrder' });
    });
  });
});

describe('ArtistReleasesPage — self-serve catalog scan', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  const SCAN_LABEL = 'Scan my links for releases';

  it('hides the scan control entirely when the response carries no catalog block at all', async () => {
    setupFetchMock([]);
    renderPage();
    await waitFor(() => screen.getByText('No releases catalogued yet.'));
    expect(screen.queryByText(SCAN_LABEL)).toBeNull();
  });

  // Every verified owner gets the control now — the admin-only rollout gate is gone, and what
  // replaced it is a once-a-day limit rather than a limit on who may press the button.
  it('shows the scan control to any owner, ready to run', async () => {
    setupFetchMock([], { state: null, stateError: null, nextScanAvailableAt: null });
    renderPage();
    await waitFor(() => expect(screen.getByText(SCAN_LABEL)).toBeTruthy());
    expect((screen.getByText(SCAN_LABEL) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(/once a day/)).toBeTruthy();
    expect(screen.getByText('Never catalogued')).toBeTruthy();
  });

  // The cooldown is the server's answer, not a rule re-derived here — and a scan that would come
  // back 429 has to read as "not yet" rather than a button that errors when pressed.
  it('disables the scan control while the server says a scan is not due yet', async () => {
    const readyAt = new Date(Date.now() + 5 * 3600_000).toISOString();
    setupFetchMock([], { state: null, stateError: null, nextScanAvailableAt: readyAt });
    renderPage();
    await waitFor(() => expect(screen.getByText(SCAN_LABEL)).toBeTruthy());
    expect((screen.getByText(SCAN_LABEL) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/you can scan again in about 5 hours/)).toBeTruthy();
  });

  it('summarizes a previous run', async () => {
    setupFetchMock([], {
      state: { last_catalogued_at: '2026-08-01T00:00:00Z', releases_found: 12, releases_detailed: 9, last_error: null },
      stateError: null,
      nextScanAvailableAt: null,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('12 releases found, 9 with prices')).toBeTruthy());
  });

  // "We couldn't ask" must not render as a confident "Never catalogued".
  it('reports an unreadable state instead of claiming never-catalogued', async () => {
    setupFetchMock([], { state: null, stateError: 'Could not read catalog state', nextScanAvailableAt: null });
    renderPage();
    await waitFor(() => expect(screen.getByText('Could not read catalog state')).toBeTruthy());
    expect(screen.queryByText('Never catalogued')).toBeNull();
  });

  it('reports a failed previous run rather than a count', async () => {
    setupFetchMock([], {
      state: { last_catalogued_at: '2026-08-01T00:00:00Z', releases_found: 0, releases_detailed: 0, last_error: 'bandcamp bot challenge' },
      stateError: null,
      nextScanAvailableAt: null,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText(/Last run failed: bandcamp bot challenge/)).toBeTruthy());
  });

  it('posts the catalog action for this artist when clicked', async () => {
    setupFetchMock([], { state: null, stateError: null, nextScanAvailableAt: null });
    renderPage();
    await waitFor(() => screen.getByText(SCAN_LABEL));

    fireEvent.click(screen.getByText(SCAN_LABEL));

    await waitFor(() => {
      const postCall = mockFetch.mock.calls.find(call => call[1]?.method === 'POST');
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall![1].body)).toEqual({ slug: 'kid-lightbulbs', action: 'catalog' });
    });
  });

  // The endpoint reports refusals it can predict (cataloging disabled, missing secret) as real
  // errors; those must surface rather than leaving the UI stuck on "Scanning…".
  it('surfaces a refusal from the endpoint', async () => {
    mockFetch.mockReset();
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (!init || init.method === undefined) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            releases: [],
            catalog: { state: null, stateError: null, nextScanAvailableAt: null },
          }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 503,
        json: async () => ({ error: 'Cataloging is disabled on this deploy (RELEASE_CATALOG_ENABLED is not set).' }),
      });
    });

    renderPage();
    await waitFor(() => screen.getByText(SCAN_LABEL));
    fireEvent.click(screen.getByText(SCAN_LABEL));

    await waitFor(() => expect(screen.getByText(/RELEASE_CATALOG_ENABLED/)).toBeTruthy());
    // Re-enabled rather than stuck mid-scan, so it can be retried once configuration is fixed.
    expect((screen.getByText(SCAN_LABEL) as HTMLButtonElement).disabled).toBe(false);
  });
});
