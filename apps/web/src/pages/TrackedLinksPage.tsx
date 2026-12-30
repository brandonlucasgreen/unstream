import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import { PlanRequired } from '../components/PlanRequired';
import {
  ArtistPlanApiError,
  archiveTrackedLink,
  createTrackedLink,
  getTrackedLinks,
  planErrorText,
  type TrackedLink,
  type TrackedLinksState,
} from '../services/artistPlan';

// /artist-edit/:slug/links — tracked links, a tab of Edit Page (Brandon, 2026-12-06), since each
// one is the page's own address, or a release page's, with a name on it. Making a link needs the artist plan; links made
// before the plan ended can still be read, copied and archived (docs/specs/artist-plan-spec.md).

export function TrackedLinksPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { session, isLoading: authLoading } = useAuth();
  const [artistName, setArtistName] = useState<string | undefined>(undefined);
  const [onPlan, setOnPlan] = useState(false);
  const [links, setLinks] = useState<TrackedLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [releases, setReleases] = useState<TrackedLinksState['releases']>([]);
  // '' is the artist page. Kept after making a link: the next one is often for the same release.
  const [releaseId, setReleaseId] = useState('');
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useReportArtistName(artistName);

  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      if (slug) navigate(`/login?next=${encodeURIComponent(`/artist-edit/${encodeURIComponent(slug)}/links`)}`, { replace: true });
      return;
    }
    if (!slug) return;
    let cancelled = false;
    getTrackedLinks(session.access_token, slug)
      .then(state => {
        if (cancelled) return;
        setArtistName(state.artistName);
        setOnPlan(state.onPlan);
        setLinks(state.links);
        setReleases(state.releases);
      })
      .catch(err => {
        if (cancelled) return;
        if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'TrackedLinksPage.load', slug } });
        setLoadError(planErrorText(err, "Couldn't load your tracked links. Try refreshing."));
      });
    return () => { cancelled = true; };
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (loadError) return <p className="text-sm text-error">{loadError}</p>;
  if (!links || !session) return <TabSkeleton label="Loading your tracked links" />;

  const token = session.access_token;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    setSaving(true);
    setError(null);
    try {
      setLinks(await createTrackedLink(token, slug, label.trim(), releaseId || null));
      setLabel('');
    } catch (err) {
      setError(planErrorText(err, "Couldn't make that link."));
    } finally {
      setSaving(false);
    }
  };

  const archive = async (link: TrackedLink) => {
    if (!window.confirm(`Archive "${link.label}"? It stops counting; its numbers so far stay in your analytics.`)) return;
    setError(null);
    try {
      setLinks(await archiveTrackedLink(token, slug, link.id));
    } catch (err) {
      setError(planErrorText(err, "Couldn't archive that link."));
    }
  };

  const copy = async (link: TrackedLink) => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(link.id);
    } catch {
      setError('Copying was blocked. Select the address and copy it instead.');
    }
  };

  return (
    <div className="space-y-4">
      {onPlan ? (
        <>
          <p className="text-sm text-text-secondary">
            Name a link for each place you share your page or a release. Each counts visits, and clicks on
            every store and platform the page links to.
            No cookies, and no one is followed around.
          </p>
          <form onSubmit={create} className="space-y-3">
            {releases.length > 0 && (
              <div>
                <label htmlFor="link-target" className="text-sm font-medium text-text-primary mb-1 block">Goes to</label>
                <select id="link-target" className="field" value={releaseId} onChange={e => setReleaseId(e.target.value)}>
                  <option value="">Your artist page</option>
                  <optgroup label="Releases">
                    {releases.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
                  </optgroup>
                </select>
              </div>
            )}
            <div>
              <label htmlFor="link-label" className="text-sm font-medium text-text-primary mb-1 block">Name</label>
              <input
                id="link-label"
                className="field"
                maxLength={80}
                placeholder="Instagram bio"
                value={label}
                onChange={e => setLabel(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={saving || !label.trim()}>
              {saving ? 'Making link…' : 'Make link'}
            </button>
          </form>
        </>
      ) : (
        <PlanRequired slug={slug}>
          With Deluxe, you can make named links to your page and releases, one per place you share them, and see what each brings in.
        </PlanRequired>
      )}
      {links.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {links.map(link => (
            <li key={link.id} className="py-3 space-y-1">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium text-text-primary truncate">{link.label}</span>
                <span className="text-text-muted shrink-0">{link.visits} visits · {link.clicks} clicks</span>
              </div>
              {link.stores.length > 0 && (
                <p className="text-sm text-text-secondary">
                  {link.stores.map(store => `${store.name} ${store.clicks}`).join(' · ')}
                </p>
              )}
              {link.releaseTitle && <p className="text-xs text-text-muted">Goes to {link.releaseTitle}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-xs text-text-secondary break-all">{link.url}</code>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(link)}>
                  {copied === link.id ? 'Copied' : 'Copy'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => archive(link)}>
                  Archive
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
    </div>
  );
}
