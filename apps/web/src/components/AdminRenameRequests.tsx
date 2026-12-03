// Claimed artists' requests to change their name or page address, on the Artist Review page.
//
// A claim proves one artist, so becoming another one waits for a person (api/functions/
// artist-rename.ts). What to check before approving: that the new name is still this artist (a
// band renaming itself, not a page turning into a better-known one), from their links and the
// site their claim was verified on. Approval checks again that the name and address are free,
// keeps the old address working, and emails the artist; so does a decline, with the note.

import { useState, useEffect } from 'react';
import type { Session } from '@supabase/supabase-js';
import * as Sentry from '@sentry/react';
import { apiRequest } from '../services/api';

interface RenameRequest {
  id: string;
  email: string;
  fromName: string;
  fromSlug: string;
  toName: string | null;
  toSlug: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  reviewerNotes: string | null;
  requestedAt: string;
  decidedAt: string | null;
}

const STATUS_CLASS: Record<RenameRequest['status'], string> = {
  pending: 'text-text-muted',
  approved: 'text-success',
  rejected: 'text-error',
  withdrawn: 'text-text-muted',
};

function Change({ request }: { request: RenameRequest }) {
  return (
    <div className="space-y-1 text-sm text-text-secondary">
      {request.toName && (
        <p>
          <span className="text-text-muted">Name:</span> {request.fromName} → <strong className="text-text-primary">{request.toName}</strong>
        </p>
      )}
      {request.toSlug && (
        <p>
          <span className="text-text-muted">Address:</span> /a/{request.fromSlug} → <strong className="text-text-primary">/a/{request.toSlug}</strong>
        </p>
      )}
    </div>
  );
}

interface RenameLists {
  pending: RenameRequest[];
  decided: RenameRequest[];
  error: string | null;
}

/** Both lists, or why they couldn't be read. Never throws. */
async function readRenameRequests(token: string): Promise<RenameLists> {
  try {
    const data = await apiRequest<{ pending?: RenameRequest[]; decided?: RenameRequest[] }>(token, '/api/admin/renames', {
      failureMessage: status => `Couldn’t load rename requests (${status})`,
    });
    return { pending: data.pending ?? [], decided: data.decided ?? [], error: null };
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'admin.renames.load' } });
    return { pending: [], decided: [], error: err instanceof Error ? err.message : 'Couldn’t load rename requests.' };
  }
}

export function AdminRenameRequests({ session }: { session: Session | null }) {
  const token = session?.access_token;
  const [lists, setLists] = useState<RenameLists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    readRenameRequests(token).then(result => {
      if (cancelled) return;
      setLists(result);
      setError(result.error);
    });
    return () => { cancelled = true; };
  }, [token]);

  async function decide(id: string, action: 'approve' | 'reject') {
    if (!token) return;
    setBusy(id);
    setError(null);
    try {
      await apiRequest(token, '/api/admin/renames', {
        method: 'POST',
        body: { action, requestId: id, reviewerNotes: notes[id]?.trim() || undefined },
        failureMessage: status => `Couldn’t ${action === 'approve' ? 'approve' : 'decline'} (${status})`,
      });
      const result = await readRenameRequests(token);
      setLists(result);
      setError(result.error);
    } catch (err) {
      Sentry.captureException(err, { extra: { context: `admin.renames.${action}` } });
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  }

  if (!lists) return null;
  const { pending, decided } = lists;

  return (
    <section className="space-y-4">
      <h2 className="font-display text-lg font-semibold text-text-primary">
        Renames waiting ({pending.length})
      </h2>
      <p className="text-sm text-text-muted">
        A claimed artist’s new name or address shows only once approved. Check it’s still the artist who claimed the page.
      </p>

      {error && <div className="notice notice-error">{error}</div>}

      {pending.length === 0 ? (
        <p className="text-text-muted text-sm">No renames waiting.</p>
      ) : (
        pending.map(request => (
          <div key={request.id} className="p-4 rounded-xl bg-surface border border-border space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-semibold text-text-primary">
                  <a href={`/a/${request.fromSlug}`} target="_blank" rel="noopener noreferrer" className="hover:underline">
                    {request.fromName}
                  </a>
                </h3>
                <p className="text-text-muted text-sm">{request.email}</p>
              </div>
              <span className="text-text-muted text-xs whitespace-nowrap">
                {new Date(request.requestedAt).toLocaleDateString()}
              </span>
            </div>

            <Change request={request} />

            <textarea
              value={notes[request.id] || ''}
              onChange={e => setNotes(prev => ({ ...prev, [request.id]: e.target.value }))}
              placeholder="Note for the artist (optional, sent with a decline)…"
              rows={2}
              maxLength={1000}
              aria-label={`Note for ${request.fromName}`}
              className="field resize-none text-sm"
            />

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => decide(request.id, 'approve')}
                disabled={busy === request.id}
                className="btn btn-primary btn-sm"
              >
                {busy === request.id ? 'Working…' : 'Approve'}
              </button>
              <button
                type="button"
                onClick={() => decide(request.id, 'reject')}
                disabled={busy === request.id}
                className="btn btn-danger btn-sm"
              >
                Decline
              </button>
            </div>
          </div>
        ))
      )}

      {decided.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-text-muted">Recent decisions ({decided.length})</summary>
          <div className="mt-3 space-y-2">
            {decided.map(request => (
              <div key={request.id} className="p-3 rounded-lg bg-surface/50 border border-border/50 space-y-1">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-text-primary">{request.fromName}</span>
                  <span className={`text-xs font-medium ${STATUS_CLASS[request.status]}`}>{request.status}</span>
                </div>
                <Change request={request} />
                {request.reviewerNotes && <p className="text-text-muted">Note: {request.reviewerNotes}</p>}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
