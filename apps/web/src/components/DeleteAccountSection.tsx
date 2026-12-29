import { useEffect, useRef, useState } from 'react';
import * as Sentry from '@sentry/react';
import { ApiError, apiRequest } from '../services/api';
import { RATE_LIMIT_MESSAGE, isRateLimited } from '../utils/rateLimit';

interface DeleteAccountSectionProps {
  accessToken: string;
  /** The account's address, as the session has it. The server checks what's typed against its own. */
  email: string;
  /** From the emailed link (`?delete_account=`): shows the last step instead of the first. */
  token: string | null;
  /** The link is used up, refused or turned down: forget it. */
  onTokenDone: () => void;
  onDeleted: () => void;
}

/** GET /api/me/account */
interface DeletionSummary {
  artists: { name: string; slug: string }[];
  /** Names of the artists whose paid plan would be cancelled. */
  plans: string[];
  pending: boolean;
  /** Set while a recent email change rules a deletion out. */
  heldUntil: string | null;
}

/** Answers that mean this link will never work; anything else is worth trying again. */
const LINK_REFUSED = [400, 403, 404, 410];

const listNames = new Intl.ListFormat('en', { type: 'conjunction' });

/**
 * The danger zone at the bottom of /settings (docs/specs/account-deletion-spec.md): ask for a link,
 * open it from the email, type "delete", press one last button. Only that button deletes anything, never the page
 * load the link causes, because mail scanners open links.
 *
 * It loads its own data and still works without it, so an account whose settings won't load can be
 * deleted too. What it can't name, it says in general terms.
 */
export function DeleteAccountSection({ accessToken, email, token, onTokenDone, onDeleted }: DeleteAccountSectionProps) {
  const [summary, setSummary] = useState<DeletionSummary | null>(null);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const confirming = token !== null;

  useEffect(() => {
    let current = true;
    apiRequest<DeletionSummary>(accessToken, '/api/me/account')
      .then(data => {
        if (!current) return;
        setSummary(data);
        setPending(data.pending);
      })
      .catch(e => {
        if (!isRateLimited(e)) Sentry.captureException(e, { extra: { context: 'settings.deletionSummary' } });
      });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per visit, not on every token refresh
  }, []);

  // The link lands at the top of a long page, and the button is at the bottom.
  useEffect(() => {
    if (!confirming) return;
    sectionRef.current?.scrollIntoView?.({ block: 'center' });
    sectionRef.current?.focus({ preventScroll: true });
  }, [confirming]);

  /** Runs one request; true when it worked. Its failure is shown beside the buttons. */
  async function send(path: string, options: { method: string; body?: unknown; failureMessage: string }): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(accessToken, path, options);
      return true;
    } catch (e) {
      if (isRateLimited(e) && !(e as ApiError).body.error) {
        setError(RATE_LIMIT_MESSAGE);
      } else if (e instanceof ApiError) {
        setError(e.status === 401
          ? "You've been signed out. If you just deleted your account, it's done: check your email. Otherwise sign in and try again."
          : e.message);
        if (confirming && LINK_REFUSED.includes(e.status)) onTokenDone();
      } else {
        Sentry.captureException(e, { extra: { context: 'settings.deleteAccount' } });
        setError('Network error. Check your connection and try again.');
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function requestLink(event: React.FormEvent) {
    event.preventDefault();
    const sent = await send('/api/me/account', {
      method: 'POST',
      body: { email: typed.trim() },
      failureMessage: "We couldn't start the deletion. Please try again.",
    });
    if (!sent) return;
    setPending(true);
    setOpen(false);
    setTyped('');
  }

  async function cancelRequest() {
    const cancelled = await send('/api/me/account', {
      method: 'DELETE',
      failureMessage: "We couldn't cancel the request. Please try again.",
    });
    if (!cancelled) return;
    setPending(false);
    onTokenDone();
  }

  async function deleteAccount(event: React.FormEvent) {
    event.preventDefault();
    const deleted = await send('/api/me/account/confirm', {
      method: 'POST',
      body: { token, confirm: word.trim().toLowerCase() },
      failureMessage: "We couldn't delete your account. Please try again in a few minutes.",
    });
    if (deleted) onDeleted();
  }

  const wordMatches = word.trim().toLowerCase() === 'delete';
  const heldUntil = summary?.heldUntil ?? null;
  const emailMatches = typed.trim().toLowerCase() === email.toLowerCase() && email !== '';

  return (
    <section
      ref={sectionRef}
      id="delete-account"
      tabIndex={-1}
      aria-labelledby="delete-account-title"
      className="scroll-mt-24 rounded-lg border border-error/30 bg-error/5 p-6 space-y-4 focus:outline-none"
    >
      <h2 id="delete-account-title" className="text-lg font-semibold text-error">
        {confirming ? 'Delete your account?' : 'Delete account'}
      </h2>

      <WhatHappens summary={summary} />

      {error && <p role="alert" className="notice notice-error">{error}</p>}

      {heldUntil ? (
        <p className="notice notice-info">
          This account's email address changed recently, so it can't be deleted until{' '}
          <strong>{new Date(heldUntil).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</strong>.
          This protects you if someone else got into your account. If you can't wait, email{' '}
          <a href="mailto:support@unstream.stream" className="text-link hover:underline">support@unstream.stream</a>.
        </p>
      ) : confirming ? (
        <form onSubmit={deleteAccount} className="space-y-3">
          <p className="text-sm text-text-primary">
            This deletes the account for <strong className="break-words">{email}</strong> right away. It can't be undone.
          </p>
          <div>
            <label htmlFor="delete-account-word" className="text-sm font-medium text-text-primary mb-1 block">
              Type "delete" to confirm
            </label>
            <input
              id="delete-account-word"
              type="text"
              value={word}
              onChange={e => setWord(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="field"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy || !wordMatches} className="btn btn-danger min-h-11">
              {busy ? 'Working…' : 'Delete my account'}
            </button>
            <button type="button" onClick={cancelRequest} disabled={busy} className="btn btn-secondary min-h-11">
              Keep my account
            </button>
          </div>
        </form>
      ) : pending ? (
        <div className="space-y-3">
          <p role="status" className="notice notice-info">
            We've emailed a link to <strong className="break-words">{email}</strong>. Open it within an hour to finish.
            Nothing is deleted until then.
          </p>
          <button type="button" onClick={cancelRequest} disabled={busy} className="btn btn-secondary min-h-11">
            {busy ? 'Cancelling…' : 'Cancel this request'}
          </button>
        </div>
      ) : !open ? (
        <button type="button" onClick={() => setOpen(true)} className="btn btn-danger min-h-11">
          Delete account
        </button>
      ) : (
        <form onSubmit={requestLink} className="space-y-3">
          <div>
            <label htmlFor="delete-account-email" className="text-sm font-medium text-text-primary mb-1 block">
              Type your email address to confirm
            </label>
            <input
              id="delete-account-email"
              type="email"
              value={typed}
              onChange={e => setTyped(e.target.value)}
              autoComplete="off"
              aria-describedby="delete-account-hint"
              className="field"
            />
            <p id="delete-account-hint" className="text-xs text-text-muted mt-1">
              We'll email a link to <span className="break-words">{email}</span>. Nothing is deleted until you open it and confirm.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy || !emailMatches} className="btn btn-danger min-h-11">
              {busy ? 'Sending…' : 'Email me the link'}
            </button>
            <button
              type="button"
              onClick={() => { setOpen(false); setTyped(''); setError(null); }}
              disabled={busy}
              className="btn btn-secondary min-h-11"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function WhatHappens({ summary }: { summary: DeletionSummary | null }) {
  const artists = summary?.artists.map(a => a.name) ?? [];
  const plans = summary?.plans ?? [];
  return (
    <div className="space-y-4 text-sm text-text-secondary">
      <div className="space-y-2">
        <h3 className="font-medium text-text-primary">What goes</h3>
        <ul className="list-disc ml-5 space-y-1">
          <li>Your saved artists, your collection, your username and public page, your settings and your connections.</li>
          {!summary && (
            <li>
              Any artists you've claimed: their pages go back to unclaimed and keep their platform links. A paid plan is
              cancelled now, with no automatic refund.
            </li>
          )}
          {artists.length > 0 && (
            <li>
              Your {artists.length === 1 ? 'claim' : 'claims'} on <strong className="text-text-primary">{listNames.format(artists)}</strong>.{' '}
              {artists.length === 1 ? 'The page goes' : 'Those pages go'} back to unclaimed and{' '}
              {artists.length === 1 ? 'keeps its' : 'keep their'} platform links. Fan lists, custom domains, uploaded
              images and everything else you set up there are deleted, so export a fan list first if you want it.
            </li>
          )}
          {plans.length > 0 && (
            <li>
              The paid plan for <strong className="text-text-primary">{listNames.format(plans)}</strong> is cancelled now,
              with no automatic refund.
            </li>
          )}
        </ul>
      </div>
      <div className="space-y-2">
        <h3 className="font-medium text-text-primary">What stays</h3>
        <ul className="list-disc ml-5 space-y-1">
          <li>Records of tips, no longer linked to you.</li>
          {(!summary || artists.length > 0) && (
            <li>Your own Stripe account, and any posts already sent to Buffer.</li>
          )}
          <li>
            Your newsletter subscription, and any artist's fan list you joined yourself. Every email from either has its
            own unsubscribe link.
          </li>
        </ul>
      </div>
      <p>Backup copies of your data are erased within 30 days.</p>
    </div>
  );
}
