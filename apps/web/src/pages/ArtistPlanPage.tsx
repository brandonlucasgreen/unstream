import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { ACCENT_COLORS, HEADING_FONTS, type PageStyle } from '../../../../api/shared/page-style';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import {
  ArtistPlanApiError,
  formatPlanPrice,
  getArtistPlan,
  getCustomDomain,
  getFanList,
  getPageStyle,
  getTrackedLinks,
  openPlanPortal,
  planErrorText,
  startPlanCheckout,
  type ArtistPlanState,
  type PlanInterval,
} from '../services/artistPlan';

// /plan/:slug — Manage Plan, inside ArtistSettingsLayout (docs/specs/artist-plan-spec.md): billing
// for this one artist, and while the plan is on, a line on what each of its features is doing.
// The features live where they're used (Brandon, 2026-12-06): tracked links, the custom domain
// and the look are tabs of Edit Page, and all-time analytics is on /analytics/:slug. The fan list is its own
// page (/fans/:slug) and comes with the later $5 plan, so it shows here only when `fans` is true.
//
// **One plan per artist.** The subscription belongs to the artist page, not the account: someone
// who manages two artists pays for each, from each artist's own Manage Plan. Stripe's checkout and
// return addresses are this page, so its address stays /plan/:slug.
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
        setLoadError(planErrorText(err, "Couldn't load the plan right now. Try refreshing."));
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
      {(plan.active || plan.free) && <PlanUsage slug={slug} token={token} fans={plan.fans === true} />}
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
        : await startPlanCheckout(token, slug, 'basic', action);
    } catch (err) {
      if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: `ArtistPlanPage.${action}`, slug } });
      setError(planErrorText(err, "Couldn't reach Stripe. Try again."));
      setBusy(null);
    }
  };

  const prices = plan.prices?.basic;
  const status = plan.plan?.status;
  const ends = plan.plan?.currentPeriodEnd ? new Date(plan.plan.currentPeriodEnd).toLocaleDateString() : null;

  return (
    <section className="panel space-y-4" aria-labelledby="plan-heading">
      <h2 id="plan-heading" className="card-title">Billing</h2>
      <p className="text-sm text-text-secondary">
        The artist plan covers {plan.artistName} only: each artist you manage has a plan of their own. It adds:
      </p>
      <ul className="list-disc pl-5 space-y-1 text-sm text-text-secondary">
        <li>A custom domain for your page and each release, like www.yourband.com</li>
        <li>The choice to leave Unstream's branding off that domain</li>
        <li>Your own accent color and heading font</li>
        <li>Tracked links that count visits and store clicks</li>
        <li>Your analytics back to the start, not just the last 30 days</li>
      </ul>
      <p className="text-sm text-text-secondary">
        Your page, support links, tips and release alerts stay free either way.
      </p>

      {plan.free && (
        <p className="notice notice-info">
          Free on your own artists: every feature is on, the fan list included. Buying the plan here still works, and
          charges you like anyone else.
        </p>
      )}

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
          {/* Yearly is the one to pick by default: Stripe's fees take 5% of $20, but 18% of $2. */}
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => go('year')}>
            {busy === 'year' ? 'Opening Stripe…' : `${formatPlanPrice(prices.yearCents)} a year`}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => go('month')}>
            {busy === 'month' ? 'Opening Stripe…' : `${formatPlanPrice(prices.monthCents)} a month`}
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

interface Usage {
  fans?: string;
  links: string;
  look: string;
  domain: string;
}

/** "Gold, Playfair Display", or that nothing's been picked. */
function describeLook({ accentColor, headingFont }: PageStyle): string {
  const picked = [accentColor && ACCENT_COLORS[accentColor].name, headingFont && HEADING_FONTS[headingFont].name].filter(Boolean);
  return picked.length > 0 ? picked.join(', ') : 'Unstream default';
}

/**
 * What the plan is doing for this artist, one line per feature with the way to it. Read from the
 * features' own endpoints, so it says what they say; a line that can't be read says so rather than
 * holding up the rest.
 */
function PlanUsage({ slug, token, fans: hasFans }: { slug: string; token: string; fans: boolean }) {
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    let cancelled = false;
    const unread = "Couldn't read this right now.";
    Promise.allSettled([hasFans ? getFanList(token, slug) : null, getTrackedLinks(token, slug), getCustomDomain(token, slug), getPageStyle(token, slug)])
      .then(([fans, links, domain, look]) => {
        if (cancelled) return;
        const linkTotals = links.status === 'fulfilled'
          ? links.value.links.reduce((t, l) => ({ visits: t.visits + l.visits, clicks: t.clicks + l.clicks }), { visits: 0, clicks: 0 })
          : null;
        const d = domain.status === 'fulfilled' ? domain.value.domain : null;
        setUsage({
          fans: fans.status === 'fulfilled'
            ? fans.value
              ? `${fans.value.confirmed === 1 ? '1 fan' : `${fans.value.confirmed} fans`}${fans.value.pending > 0 ? `, ${fans.value.pending} waiting to confirm` : ''}`
              : undefined
            : unread,
          links: links.status === 'fulfilled' && linkTotals
            ? links.value.links.length === 0
              ? 'No links yet'
              : `${links.value.links.length === 1 ? '1 link' : `${links.value.links.length} links`}: ${linkTotals.visits} visits, ${linkTotals.clicks} store clicks`
            : unread,
          domain: domain.status === 'fulfilled'
            ? !d
              ? 'Not connected'
              : d.state === 'live' ? `${d.hostname} is live` : d.state === 'problem' ? `${d.hostname} has a problem` : `${d.hostname} is waiting for its DNS record`
            : unread,
          look: look.status === 'fulfilled' ? describeLook(look.value.style) : unread,
        });
      });
    return () => { cancelled = true; };
  }, [token, slug, hasFans]);

  const s = encodeURIComponent(slug);
  const rows: { label: string; to: string; value?: string }[] = [
    ...(hasFans ? [{ label: 'Fan list', to: `/fans/${s}`, value: usage?.fans }] : []),
    { label: 'Tracked links', to: `/artist-edit/${s}/links`, value: usage?.links },
    { label: 'Custom domain', to: `/artist-edit/${s}/domain`, value: usage?.domain },
    { label: 'Appearance', to: `/artist-edit/${s}/appearance`, value: usage?.look },
  ];

  return (
    <section className="panel space-y-4" aria-labelledby="usage-heading">
      <h2 id="usage-heading" className="card-title">What the plan is doing</h2>
      <ul className="divide-y divide-border text-sm">
        {rows.map(row => (
          <li key={row.label} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
            <Link to={row.to} className="text-link hover:underline">{row.label}</Link>
            <span className="text-text-secondary">{row.value ?? 'Loading…'}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
