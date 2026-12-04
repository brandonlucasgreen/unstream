import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import {
  ArtistPlanApiError,
  archiveTrackedLink,
  connectCustomDomain,
  createTrackedLink,
  disconnectCustomDomain,
  setCustomDomainBranding,
  exportFanList,
  formatPlanPrice,
  getArtistPlan,
  getCustomDomain,
  getFanList,
  getTrackedLinks,
  openPlanPortal,
  removeFan,
  startPlanCheckout,
  type ArtistPlanState,
  type CustomDomainState,
  type FanListState,
  type PlanInterval,
  type TrackedLink,
} from '../services/artistPlan';

// /plan/:slug — the artist plan, inside ArtistSettingsLayout (docs/specs/artist-plan-spec.md):
// billing, then the three things it adds (fan list, tracked links, custom domain). All-time
// analytics needs nothing here; /analytics/:slug shows it.
//
// What stays after cancelling is decided server-side: the fan list can still be read and
// exported, tracked links can be read and archived, and only new links, new fans and a new domain
// need the plan. Each section below asks its own endpoint, so it shows what the server says.

function errorText(err: unknown, fallback: string): string {
  return err instanceof ArtistPlanApiError || err instanceof Error ? err.message : fallback;
}

export function ArtistPlanPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { session, isLoading: authLoading } = useAuth();
  const [plan, setPlan] = useState<ArtistPlanState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read once: Stripe's return marker leaves the address straight away.
  const [checkoutDone] = useState(() => searchParams.get('checkout') === 'done');
  useReportArtistName(plan?.artistName);

  useEffect(() => {
    if (!searchParams.has('checkout')) return;
    const rest = new URLSearchParams(searchParams);
    rest.delete('checkout');
    setSearchParams(rest, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      if (slug) navigate(`/login?next=${encodeURIComponent(`/plan/${encodeURIComponent(slug)}`)}`, { replace: true });
      return;
    }
    if (!slug) return;
    let cancelled = false;
    getArtistPlan(session.access_token, slug)
      .then(p => { if (!cancelled) setPlan(p); })
      .catch(err => {
        if (cancelled) return;
        if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'ArtistPlanPage.load', slug } });
        setLoadError(errorText(err, "Couldn't load the plan right now. Try refreshing."));
      });
    return () => { cancelled = true; };
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (loadError) return <p className="text-sm text-error">{loadError}</p>;
  if (!plan || !session) return <TabSkeleton label="Loading the plan" />;
  if (!plan.open) return <p className="text-sm text-text-muted">The artist plan isn't available on Unstream yet.</p>;

  const token = session.access_token;
  return (
    <div className="space-y-10">
      {checkoutDone && !plan.active && (
        <p className="notice notice-info" role="status">
          Thanks! Stripe is confirming the payment. This page shows the plan once it has, usually within a minute.
        </p>
      )}
      <PlanSection slug={slug} token={token} plan={plan} />
      <FanListSection slug={slug} token={token} />
      <TrackedLinksSection slug={slug} token={token} />
      <CustomDomainSection slug={slug} token={token} />
    </div>
  );
}

function PlanSection({ slug, token, plan }: { slug: string; token: string; plan: ArtistPlanState }) {
  const [busy, setBusy] = useState<PlanInterval | 'portal' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const go = async (action: PlanInterval | 'portal') => {
    setBusy(action);
    setError(null);
    try {
      window.location.href = action === 'portal'
        ? await openPlanPortal(token, slug)
        : await startPlanCheckout(token, slug, action);
    } catch (err) {
      if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: `ArtistPlanPage.${action}`, slug } });
      setError(errorText(err, "Couldn't reach Stripe. Try again."));
      setBusy(null);
    }
  };

  const prices = plan.prices;
  const status = plan.plan?.status;
  const ends = plan.plan?.currentPeriodEnd ? new Date(plan.plan.currentPeriodEnd).toLocaleDateString() : null;

  return (
    <section className="panel space-y-4" aria-labelledby="plan-heading">
      <h2 id="plan-heading" className="card-title">Artist plan</h2>
      <p className="text-sm text-text-secondary">
        A fan list with its own sign-up form, tracked links, a custom domain for your page, and your analytics
        back to the start. Your page, support links, tips and release alerts stay free either way.
      </p>

      {!plan.available ? (
        <p className="text-sm text-text-muted">Billing isn't set up yet. Check back soon.</p>
      ) : plan.active ? (
        <div className="space-y-3">
          <p className="text-sm text-text-primary">
            {status === 'past_due'
              ? "Your last payment didn't go through. Update your card to keep the plan."
              : plan.plan?.cancelAtPeriodEnd
                ? `On the plan until ${ends ?? 'the end of this period'}, then it ends.`
                : `On the plan, billed ${plan.plan?.interval === 'year' ? 'yearly' : 'monthly'}${ends ? `. Renews ${ends}` : ''}.`}
          </p>
          {plan.foreignSubscription ? (
            <p className="text-xs text-text-muted">Billing is managed by the person who started the plan.</p>
          ) : (
            <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => go('portal')}>
              {busy === 'portal' ? 'Opening Stripe…' : 'Manage billing'}
            </button>
          )}
        </div>
      ) : prices ? (
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => go('month')}>
            {busy === 'month' ? 'Opening Stripe…' : `${formatPlanPrice(prices.monthCents)} a month`}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => go('year')}>
            {busy === 'year' ? 'Opening Stripe…' : `${formatPlanPrice(prices.yearCents)} a year`}
          </button>
        </div>
      ) : null}

      {plan.livemode === false && (
        <p className="text-xs text-text-muted">Stripe test mode: no real money moves.</p>
      )}
      {error && <p className="notice notice-error" role="alert">{error}</p>}
    </section>
  );
}

function FanListSection({ slug, token }: { slug: string; token: string }) {
  const [list, setList] = useState<FanListState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getFanList(token, slug)
      .then(l => { if (!cancelled) setList(l); })
      .catch(err => { if (!cancelled) setError(errorText(err, "Couldn't load your fan list.")); });
    return () => { cancelled = true; };
  }, [token, slug]);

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
      setError(errorText(err, "Couldn't export the list."));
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
      setError(errorText(err, "Couldn't remove that fan."));
    }
  };

  return (
    <section className="panel space-y-4" aria-labelledby="fans-heading">
      <h2 id="fans-heading" className="card-title">Fan list</h2>
      {!list ? (
        error ? <p className="notice notice-error" role="alert">{error}</p> : <p className="text-sm text-text-muted">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-text-secondary">
            {list.onPlan
              ? 'Your page shows a sign-up form. Fans confirm by email before they join, and each email lets them leave in one click.'
              : 'With the plan, your page shows a sign-up form for fans who want to hear from you directly.'}
          </p>
          <p className="text-sm text-text-primary">
            {list.confirmed === 1 ? '1 fan' : `${list.confirmed} fans`}
            {list.pending > 0 && <span className="text-text-muted"> · {list.pending} waiting to confirm</span>}
          </p>
          {list.fans.length > 0 && (
            <>
              <ul className="divide-y divide-border text-sm">
                {list.fans.slice(0, 50).map(fan => (
                  <li key={fan.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="truncate">{fan.email}</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(fan.id, fan.email)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
              {list.fans.length > 50 && <p className="text-xs text-text-muted">The export has all {list.fans.length}.</p>}
              <button type="button" className="btn btn-secondary" disabled={exporting} onClick={download}>
                {exporting ? 'Exporting…' : 'Export as CSV'}
              </button>
            </>
          )}
          {error && <p className="notice notice-error" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}

function TrackedLinksSection({ slug, token }: { slug: string; token: string }) {
  const [links, setLinks] = useState<TrackedLink[] | null>(null);
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getTrackedLinks(token, slug)
      .then(l => { if (!cancelled) setLinks(l); })
      .catch(err => { if (!cancelled) setError(errorText(err, "Couldn't load your tracked links.")); });
    return () => { cancelled = true; };
  }, [token, slug]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    setSaving(true);
    setError(null);
    try {
      setLinks(await createTrackedLink(token, slug, label.trim()));
      setLabel('');
    } catch (err) {
      setError(errorText(err, "Couldn't make that link."));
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
      setError(errorText(err, "Couldn't archive that link."));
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
    <section className="panel space-y-4" aria-labelledby="links-heading">
      <h2 id="links-heading" className="card-title">Tracked links</h2>
      <p className="text-sm text-text-secondary">
        Your page's address with a name on it, one per place you share it. Each counts visits and store clicks.
        No cookies, and no one is followed around.
      </p>
      <form onSubmit={create} className="space-y-3">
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
      {links && links.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {links.map(link => (
            <li key={link.id} className="py-3 space-y-1">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium text-text-primary truncate">{link.label}</span>
                <span className="text-text-muted shrink-0">{link.visits} visits · {link.clicks} clicks</span>
              </div>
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
    </section>
  );
}

function CustomDomainSection({ slug, token }: { slug: string; token: string }) {
  const [state, setState] = useState<CustomDomainState | null>(null);
  const [hostname, setHostname] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    return getCustomDomain(token, slug).then(setState);
  }, [token, slug]);

  useEffect(() => {
    load().catch(err => setError(errorText(err, "Couldn't load your domain.")));
  }, [load]);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setState(await connectCustomDomain(token, slug, hostname.trim()));
      setHostname('');
    } catch (err) {
      setError(errorText(err, "Couldn't connect that domain."));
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
      setError(errorText(err, "Couldn't disconnect the domain."));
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
      setError(errorText(err, "Couldn't save that."));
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
      setError(errorText(err, "Couldn't check the domain."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel space-y-4" aria-labelledby="domain-heading">
      <h2 id="domain-heading" className="card-title">Custom domain</h2>
      {!state ? (
        error ? <p className="notice notice-error" role="alert">{error}</p> : <p className="text-sm text-text-muted">Loading…</p>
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
              placeholder="music.yourband.com"
              autoCapitalize="none"
              spellCheck={false}
              value={hostname}
              onChange={e => setHostname(e.target.value)}
              aria-describedby="domain-hint"
            />
            <p id="domain-hint" className="text-xs text-text-muted mt-1">
              A subdomain works with any DNS provider. A root domain (yourband.com) needs one that can point the
              root at another name, like Cloudflare, Netlify DNS or DNSimple.
            </p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy || !hostname.trim()}>
            {busy ? 'Connecting…' : 'Connect domain'}
          </button>
        </form>
      ) : (
        <p className="text-sm text-text-secondary">With the plan, your page can live at your own address, like music.yourband.com.</p>
      )}
      {state && error && <p className="notice notice-error" role="alert">{error}</p>}
    </section>
  );
}

function DnsInstructions({ hostname, target }: { hostname: string; target: string }) {
  return (
    <div className="text-sm text-text-secondary space-y-1">
      <p>At your DNS provider, add this record. The certificate follows on its own, usually within minutes.</p>
      <p className="font-mono text-xs text-text-primary bg-bg-secondary rounded-lg p-3 break-all">
        {hostname} CNAME {target}
      </p>
    </div>
  );
}
