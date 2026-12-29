// @vitest-environment jsdom
// Deleting an account from /settings (docs/specs/account-deletion-spec.md). What has to hold: the
// emailed link deletes nothing by being opened, the section works when nothing else on the page
// loads, and a deleted account lands on its own page rather than on /login.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SettingsPage } from 'src/pages/SettingsPage';
import { AccountDeletedPage } from 'src/pages/AccountDeletedPage';

const auth = vi.hoisted(() => ({
  session: null as { access_token: string; user: { id: string; email: string } } | null,
  signOut: vi.fn(),
}));
vi.mock('src/contexts/AuthContext', () => ({
  useAuth: () => ({ session: auth.session, isLoading: false, signOut: auth.signOut }),
}));
vi.mock('@sentry/react', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
for (const name of [
  'Header', 'Footer', 'SharingControls', 'BandcampConnect', 'YourTips', 'NewsletterPrompt', 'NotificationPreferences',
  'UsernameField', 'LocationField', 'EmailChangeForm', 'PasswordChangeForm', 'TwoFactorSection', 'PasskeysSection',
]) vi.doMock(`src/components/${name}`, () => ({ [name]: () => null }));

const TOKEN = 'a'.repeat(64);
const settings = { username: 'fan', location: null, email: 'fan@example.com', hasPassword: true };

/** Each request as "METHOD path", and what to answer. */
let answers: Record<string, () => Response>;
let sent: { call: string; body: unknown }[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

function open(path = '/settings') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/account-deleted" element={<AccountDeletedPage />} />
        <Route path="/login" element={<p>sign in</p>} />
      </Routes>
    </MemoryRouter>,
  );
}
const where = () => screen.getByTestId('where').textContent;
const calls = () => sent.map(s => s.call);
const section = () => screen.findByRole('region', { name: /delete/i });

beforeEach(() => {
  auth.session = { access_token: 't', user: { id: 'u1', email: 'fan@example.com' } };
  auth.signOut.mockReset().mockResolvedValue(undefined);
  sent = [];
  answers = {
    'GET /api/me/settings': () => json(200, settings),
    'GET /api/me/account': () => json(200, { artists: [], plans: [], pending: false, heldUntil: null }),
  };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const call = `${init.method ?? 'GET'} ${path}`;
    sent.push({ call, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return (answers[call] ?? (() => json(404, {})))();
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('asking for the link', () => {
  it('needs the email address typed out, then says to check the inbox', async () => {
    answers['POST /api/me/account'] = () => json(202, { pending: true });
    open();
    fireEvent.click(within(await section()).getByRole('button', { name: 'Delete account' }));
    const submit = screen.getByRole('button', { name: 'Email me the link' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/type your email/i), { target: { value: 'someone@example.com' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/type your email/i), { target: { value: 'Fan@example.com' } });
    fireEvent.click(submit);
    expect((await screen.findByRole('status')).textContent).toContain('Nothing is deleted until then');
    expect(sent.at(-1)).toEqual({ call: 'POST /api/me/account', body: { email: 'Fan@example.com' } });
  });

  it('names the artists and the plan that go', async () => {
    answers['GET /api/me/account'] = () => json(200, {
      artists: [{ name: 'Band', slug: 'band' }, { name: 'Solo', slug: 'solo' }], plans: ['Band'], pending: false,
    });
    open();
    const region = await section();
    expect(await within(region).findByText('Band and Solo')).toBeTruthy();
    expect(region.textContent).toMatch(/paid plan for Band is cancelled now, with no automatic refund/);
  });

  it('shows a waiting request, which can be cancelled', async () => {
    answers['GET /api/me/account'] = () => json(200, { artists: [], plans: [], pending: true });
    answers['DELETE /api/me/account'] = () => json(200, { cancelled: true });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel this request' }));
    expect(await screen.findByRole('button', { name: 'Delete account' })).toBeTruthy();
    expect(calls()).toContain('DELETE /api/me/account');
  });

  it('is there, and usable, when neither settings nor its own details load', async () => {
    answers['GET /api/me/settings'] = () => json(500, {});
    answers['GET /api/me/account'] = () => json(500, {});
    open();
    const region = await section();
    expect(region.textContent).toMatch(/any artists you've claimed/i);
    expect(within(region).getByRole('button', { name: 'Delete account' })).toBeTruthy();
  });
});

/** Type the word, then press the button. */
async function confirmDeletion() {
  fireEvent.change(await screen.findByLabelText('Type "delete" to confirm'), { target: { value: 'Delete' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
}

describe('opening the link', () => {
  const link = `/settings?delete_account=${TOKEN}`;

  it('deletes nothing by itself, and drops the token from the address', async () => {
    open(link);
    expect(await screen.findByRole('button', { name: 'Delete my account' })).toBeTruthy();
    await waitFor(() => expect(where()).toBe('/settings'));
    expect(calls().every(c => c.startsWith('GET '))).toBe(true);
  });

  it('needs the word "delete" typed before the button works', async () => {
    open(link);
    const button = await screen.findByRole('button', { name: 'Delete my account' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type "delete" to confirm'), { target: { value: 'delet' } });
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Type "delete" to confirm'), { target: { value: 'delete' } });
    expect(button.disabled).toBe(false);
  });

  it('offers no button while a recent email change rules it out', async () => {
    answers['GET /api/me/account'] = () => json(200, { artists: [], plans: [], pending: false, heldUntil: '2027-01-05T12:00:00Z' });
    open(link);
    expect((await section()).textContent).toBeTruthy();
    expect(await screen.findByText('January 5, 2027')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('carries the link through sign-in', () => {
    auth.session = null;
    open(link);
    expect(where()).toBe(`/login?next=${encodeURIComponent(link)}`);
    expect(sent).toEqual([]);
  });

  it('deletes on the button, signs out, and lands on the deleted page even once the session is gone', async () => {
    answers['POST /api/me/account/confirm'] = () => json(200, { deleted: true });
    auth.signOut.mockImplementation(async () => { auth.session = null; });
    open(link);
    await confirmDeletion();
    expect(await screen.findByRole('heading', { name: 'Your account is deleted' })).toBeTruthy();
    expect(sent.at(-1)).toEqual({ call: 'POST /api/me/account/confirm', body: { token: TOKEN, confirm: 'delete' } });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(where()).toBe('/account-deleted');
  });

  it('keeps the button after a failure that can be tried again', async () => {
    answers['POST /api/me/account/confirm'] = () => json(500, { error: "We couldn't cancel your artist plan." });
    open(link);
    await confirmDeletion();
    expect((await screen.findByRole('alert')).textContent).toContain("couldn't cancel your artist plan");
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeTruthy();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('goes back to the first step when the link is spent', async () => {
    answers['POST /api/me/account/confirm'] = () => json(410, { error: 'That link has expired.' });
    open(link);
    await confirmDeletion();
    expect((await screen.findByRole('alert')).textContent).toContain('expired');
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete my account' })).toBeNull();
  });

  it('can be turned down, which cancels the request', async () => {
    answers['DELETE /api/me/account'] = () => json(200, { cancelled: true });
    open(link);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep my account' }));
    expect(await screen.findByRole('button', { name: 'Delete account' })).toBeTruthy();
    expect(calls()).toContain('DELETE /api/me/account');
  });
});
