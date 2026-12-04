import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';
import { pageTitle } from '../data/seo';
import { confirmFanList, leaveFanList } from '../services/artistPlan';

// /fan-list/confirm and /fan-list/leave: where the links in a fan-list email land.
//
// The link only opens this page; confirming or leaving is a POST the page makes, so a mail
// scanner that opens every link can't join or remove anyone. Leaving happens on arrival, as a
// fan who clicked "leave" expects; confirming does too, since the scanner never runs this script.
// Mail clients that support one-click unsubscribe POST to /api/fan-list/unsubscribe directly.

type State =
  | { kind: 'working' }
  | { kind: 'done'; artistName: string; slug?: string }
  | { kind: 'error'; message: string; slug?: string };

export function FanListPage({ action }: { action: 'confirm' | 'leave' }) {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [state, setState] = useState<State>(() => token
    ? { kind: 'working' }
    : { kind: 'error', message: 'This link is incomplete. Open it again from the email.' });
  const started = useRef(false);

  useEffect(() => {
    const previous = document.title;
    document.title = pageTitle(action === 'confirm' ? 'Confirm your email' : 'Leave a list');
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      document.title = previous;
      meta.remove();
    };
  }, [action]);

  useEffect(() => {
    // StrictMode runs effects twice in development; a token works once.
    if (started.current) return;
    started.current = true;
    if (!token) return;
    const run: Promise<{ artistName: string; slug?: string }> = action === 'confirm' ? confirmFanList(token) : leaveFanList(token);
    run
      .then(result => setState({ kind: 'done', artistName: result.artistName, slug: result.slug }))
      .catch(err => setState({ kind: 'error', message: err instanceof Error ? err.message : 'Something went wrong. Try again.' }));
  }, [action, token]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 px-4 py-16">
        <div className="max-w-md mx-auto panel space-y-4 text-center">
          {state.kind === 'working' ? (
            <p className="text-text-secondary" role="status">{action === 'confirm' ? 'Confirming…' : 'Taking you off the list…'}</p>
          ) : state.kind === 'error' ? (
            <p className="notice notice-error" role="alert">{state.message}</p>
          ) : action === 'confirm' ? (
            <>
              <h1 className="page-title">You're on the list</h1>
              <p className="text-text-secondary">{state.artistName} can now reach you by email. Every one of those emails lets you leave in one click.</p>
              {state.slug && (
                <Link to={`/a/${encodeURIComponent(state.slug)}`} className="btn btn-secondary">Back to {state.artistName}</Link>
              )}
            </>
          ) : (
            <>
              <h1 className="page-title">You've left the list</h1>
              <p className="text-text-secondary">You won't get any more email from {state.artistName} through Unstream.</p>
            </>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}

export function FanListConfirmPage() {
  return <FanListPage action="confirm" />;
}

export function FanListLeavePage() {
  return <FanListPage action="leave" />;
}
