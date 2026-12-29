import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import {
  ArtistPlanApiError,
  exportFanList,
  getFanList,
  planErrorText,
  removeFan,
  type FanListState,
} from '../services/artistPlan';

// /fans/:slug — the artist's fan list, a page of its own in the artist's menu (Brandon,
// 2026-12-06: it "might expand with export and messaging features", so it doesn't sit inside the
// plan's billing page). Fans join from the form on the artist page, which needs the later $5 plan;
// until that exists nothing links here, but the page stays, and a list stays readable and
// exportable whatever plan the artist is on (docs/specs/artist-plan-spec.md).

const SHOWN = 50;

export function ArtistFansPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { session, isLoading: authLoading } = useAuth();
  const [list, setList] = useState<FanListState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  useReportArtistName(list?.artistName);

  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      if (slug) navigate(`/login?next=${encodeURIComponent(`/fans/${encodeURIComponent(slug)}`)}`, { replace: true });
      return;
    }
    if (!slug) return;
    let cancelled = false;
    getFanList(session.access_token, slug)
      .then(l => { if (!cancelled) setList(l); })
      .catch(err => {
        if (cancelled) return;
        if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'ArtistFansPage.load', slug } });
        setLoadError(planErrorText(err, "Couldn't load your fan list. Try refreshing."));
      });
    return () => { cancelled = true; };
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (loadError) return <p className="text-sm text-error">{loadError}</p>;
  if (!list || !session) return <TabSkeleton label="Loading your fan list" />;

  const token = session.access_token;

  const download = async () => {
    setExporting(true);
    setError(null);
    try {
      const csv = await exportFanList(token, slug);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug}-fans.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(planErrorText(err, "Couldn't export the list."));
    } finally {
      setExporting(false);
    }
  };

  const remove = async (id: string, email: string) => {
    if (!window.confirm(`Remove ${email} from your list? They won't get a message.`)) return;
    setError(null);
    try {
      await removeFan(token, slug, id);
      setList(prev => prev && { ...prev, confirmed: prev.confirmed - 1, fans: prev.fans.filter(f => f.id !== id) });
    } catch (err) {
      setError(planErrorText(err, "Couldn't remove that fan."));
    }
  };

  return (
    <div className="space-y-4">
      {list.onPlan ? (
        <p className="text-sm text-text-secondary">
          Your page shows a sign-up form. Fans confirm by email before they join, and each email lets them leave in one click.
        </p>
      ) : (
        <p className="text-sm text-text-secondary">
          Your page isn't taking sign-ups. Fans who joined before stay on your list, and you can still export or remove them.
        </p>
      )}
      <p className="text-sm text-text-primary">
        {list.confirmed === 1 ? '1 fan' : `${list.confirmed} fans`}
        {list.pending > 0 && <span className="text-text-muted"> · {list.pending} waiting to confirm</span>}
      </p>
      {list.fans.length > 0 && (
        <>
          <ul className="divide-y divide-border text-sm">
            {list.fans.slice(0, SHOWN).map(fan => (
              <li key={fan.id} className="flex items-center justify-between gap-3 py-2">
                <span className="truncate">{fan.email}</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(fan.id, fan.email)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {list.fans.length > SHOWN && <p className="text-xs text-text-muted">The export has all {list.fans.length}.</p>}
          <button type="button" className="btn btn-secondary" disabled={exporting} onClick={download}>
            {exporting ? 'Exporting…' : 'Export as CSV'}
          </button>
        </>
      )}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
    </div>
  );
}
