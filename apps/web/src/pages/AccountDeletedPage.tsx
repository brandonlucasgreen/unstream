import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';

/**
 * Where a deleted account lands, signed out (docs/specs/account-deletion-spec.md).
 *
 * Imported eagerly in main.tsx, like NotFoundPage: it's shown once, right after something that
 * can't be repeated, so it shouldn't depend on fetching a chunk.
 */
export function AccountDeletedPage() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">
      <Header />

      <main className="flex-1 p-6">
        <div className="max-w-2xl mx-auto text-center py-16 space-y-3">
          <h1 className="text-2xl font-bold">Your account is deleted</h1>
          <p className="text-text-muted">
            You're signed out, and we've sent one last email to confirm it. Thanks for supporting artists.
          </p>
          <p className="text-text-muted text-sm">
            Search still works without an account, and you can sign up again any time with the same email.
          </p>
          <div className="pt-4 text-sm">
            <Link to="/" className="text-link hover:underline">Search for an artist</Link>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
