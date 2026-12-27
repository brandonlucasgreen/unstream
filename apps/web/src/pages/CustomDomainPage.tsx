import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import { PlanRequired } from '../components/PlanRequired';
import {
  ArtistPlanApiError,
  connectCustomDomain,
  disconnectCustomDomain,
  getCustomDomain,
  planErrorText,
  setCustomDomainBranding,
  type CustomDomainState,
} from '../services/artistPlan';

// /artist-edit/:slug/domain — the custom domain, a tab of Edit Page (Brandon, 2026-12-06): the
// artist page, with its release pages, at the artist's own address, optionally without Unstream's
// branding. Connecting one needs the artist plan; the Worker and the Cloudflare side are in
// workers/custom-domains and docs/specs/artist-plan-spec.md.

export function CustomDomainPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { session, isLoading: authLoading } = useAuth();

  useEffect(() => {
    if (authLoading || session || !slug) return;
    navigate(`/login?next=${encodeURIComponent(`/artist-edit/${encodeURIComponent(slug)}/domain`)}`, { replace: true });
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (!session) return <TabSkeleton label="Loading your domain" />;
  return <CustomDomainPanel slug={slug} token={session.access_token} />;
}

function CustomDomainPanel({ slug, token }: { slug: string; token: string }) {
  const [state, setState] = useState<CustomDomainState | null>(null);
  const [hostname, setHostname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useReportArtistName(state?.artistName);

  const load = useCallback(() => {
    return getCustomDomain(token, slug).then(setState);
  }, [token, slug]);

  useEffect(() => {
    load().catch(err => {
      if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'CustomDomainPage.load', slug } });
      setError(planErrorText(err, "Couldn't load your domain."));
    });
  }, [load, slug]);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setState(await connectCustomDomain(token, slug, hostname.trim()));
      setHostname('');
    } catch (err) {
      setError(planErrorText(err, "Couldn't connect that domain."));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!state?.domain || !window.confirm(`Disconnect ${state.domain.hostname}? It stops showing your page straight away.`)) return;
    setBusy(true);
    setError(null);
    try {
      setState(await disconnectCustomDomain(token, slug));
    } catch (err) {
      setError(planErrorText(err, "Couldn't disconnect the domain."));
    } finally {
      setBusy(false);
    }
  };

  const setBranding = async (hideBranding: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setState(await setCustomDomainBranding(token, slug, hideBranding));
    } catch (err) {
      setError(planErrorText(err, "Couldn't save that."));
    } finally {
      setBusy(false);
    }
  };

  const recheck = async () => {
    setBusy(true);
    setError(null);
    try {
      await load();
    } catch (err) {
      setError(planErrorText(err, "Couldn't check the domain."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {!state ? (
        error ? <p className="text-sm text-error">{error}</p> : <TabSkeleton label="Loading your domain" />
      ) : !state.available ? (
        <p className="text-sm text-text-muted">Custom domains aren't set up yet. Check back soon.</p>
      ) : state.domain ? (
        <div className="space-y-3">
          <p className="text-sm text-text-primary">
            <span className="font-medium">{state.domain.hostname}</span>{' '}
            {state.domain.state === 'live' ? (
              <span className="text-success">is live.</span>
            ) : state.domain.state === 'problem' ? (
              <span className="text-error">has a problem.</span>
            ) : (
              <span className="text-warning">is waiting for its DNS record.</span>
            )}
          </p>
          {!state.domain.live && (
            <DnsInstructions hostname={state.domain.hostname} target={state.cnameTarget} />
          )}
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={state.domain.hideBranding}
              disabled={busy}
              onChange={e => setBranding(e.target.checked)}
              className="w-4 h-4 mt-0.5 rounded accent-accent-primary flex-shrink-0"
            />
            <span className="text-sm text-text-primary">
              Hide Unstream branding
              <span className="block text-xs text-text-muted">
                Leaves Unstream's header, footer and name off your page and release pages on this domain, so it can
                stand as your own website. Fans can still sign up to your list and reach your support links.
              </span>
            </span>
          </label>
          {state.domain.errors.length > 0 && (
            <ul className="notice notice-warning list-disc pl-6 text-sm">
              {state.domain.errors.map(e => <li key={e}>{e}</li>)}
            </ul>
          )}
          <div className="flex flex-wrap gap-3">
            {!state.domain.live && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={recheck}>
                {busy ? 'Checking…' : 'Check again'}
              </button>
            )}
            <button type="button" className="btn btn-danger" disabled={busy} onClick={disconnect}>
              Disconnect
            </button>
          </div>
        </div>
      ) : state.onPlan ? (
        <form onSubmit={connect} className="space-y-3">
          <div>
            <label htmlFor="domain-host" className="text-sm font-medium text-text-primary mb-1 block">Domain</label>
            <input
              id="domain-host"
              className="field"
              placeholder="www.yourband.com"
              autoCapitalize="none"
              spellCheck={false}
              value={hostname}
              onChange={e => setHostname(e.target.value)}
              aria-describedby="domain-hint"
            />
            <p id="domain-hint" className="text-xs text-text-muted mt-1">
              Use the www address: it works with any DNS provider. Then set your registrar to forward
              yourband.com to www.yourband.com, so both addresses reach your page. If your DNS host can point the
              root at another name, like Cloudflare, Netlify DNS or DNSimple, you can connect yourband.com directly.
            </p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy || !hostname.trim()}>
            {busy ? 'Connecting…' : 'Connect domain'}
          </button>
        </form>
      ) : (
        <PlanRequired slug={slug}>
          With the artist plan, your page can live at your own address, like www.yourband.com.
        </PlanRequired>
      )}
      {state && error && <p className="notice notice-error" role="alert">{error}</p>}
    </div>
  );
}

function DnsInstructions({ hostname, target }: { hostname: string; target: string }) {
  return (
    <div className="text-sm text-text-secondary space-y-1">
      <p>At your DNS provider, add this record. The certificate follows on its own, usually within minutes.</p>
      <p className="font-mono text-xs text-text-primary bg-bg-secondary rounded-lg p-3 break-all">
        {hostname} CNAME {target}
      </p>
      {hostname.startsWith('www.') && (
        <p>Then set your registrar to forward {hostname.slice(4)} to {hostname}, so both addresses reach your page.</p>
      )}
    </div>
  );
}
