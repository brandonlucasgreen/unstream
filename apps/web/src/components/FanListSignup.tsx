import { useState, type FormEvent } from 'react';
import { joinFanList } from '../services/artistPlan';

// The fan-list form on an artist page, a section the artist can place, shown only when the artist's plan includes it, the later $5 plan
// (`fanList` in /api/artist-page). A fan joins by typing their address here, next to a line saying
// the artist will see it, and confirms from an email (docs/specs/artist-plan-spec.md, "Rules that
// are decided"). The server answers the same whatever the address, so the page does too.

export function FanListSignup({ slug, artistName, releaseId }: { slug: string; artistName: string; releaseId?: string }) {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      await joinFanList(slug, email.trim(), releaseId);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't join right now. Try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="panel space-y-3 mb-6" aria-labelledby="fan-list-heading">
      <h2 id="fan-list-heading" className="card-title">Hear from {artistName} directly</h2>
      {sent ? (
        <p className="notice notice-success" role="status">
          Check your email to confirm. You're not on the list until you do.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label htmlFor="fan-list-email" className="text-sm font-medium text-text-primary mb-1 block">Email</label>
            <input
              id="fan-list-email"
              type="email"
              required
              autoComplete="email"
              className="field"
              placeholder="you@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              aria-describedby="fan-list-hint"
            />
            <p id="fan-list-hint" className="text-xs text-text-muted mt-1">
              {artistName} will see your email address. Every email they send through Unstream lets you leave in one click.
            </p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={sending || !email.trim()}>
            {sending ? 'Joining…' : 'Join the list'}
          </button>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}
