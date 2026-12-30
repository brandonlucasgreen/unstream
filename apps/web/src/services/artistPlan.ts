// Client for the artist plan (docs/specs/artist-plan-spec.md): the plan and its billing
// (/api/artist-plan), the fan list (/api/artist-fans), tracked links (/api/tracked-links), the
// custom domain (/api/custom-domain). Every call is the signed-in owner's; the server decides whether
// the plan is open to them (the `artistPlan` flag, the admin always). The accent color
// (/api/page-style) is here too, though it's free for everyone.

import type { SoldPlanTier } from '../../../../api/shared/artist-plan';
import type { PageStyle } from '../../../../api/shared/page-style';
import { ApiError, apiRequest, type ApiRequestOptions } from './api';

export type PlanInterval = 'month' | 'year';

export interface ArtistPlanState {
  /** Whether the plan is open to this account at all (flag or admin). */
  open: boolean;
  /** Whether billing is set up on the server (both prices configured). */
  available: boolean;
  artistName: string;
  livemode?: boolean;
  /** A subscription is paying for the plan. */
  active?: boolean;
  /** The admin's own artist: every feature is on whether or not a subscription is. */
  free?: boolean;
  /** Whether this artist's plan includes the fan list: the later $5 plan, or free. */
  fans?: boolean;
  /** True when someone else on this page started the plan, so only they can manage billing. */
  foreignSubscription?: boolean;
  plan?: {
    status: string;
    interval: PlanInterval | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  prices?: Record<SoldPlanTier, { monthCents: number; yearCents: number }>;
}

export interface FanListState {
  /** Only on a read, not after a change. */
  artistName?: string;
  /** On a plan that includes the fan list, so the artist page shows the sign-up form. */
  onPlan: boolean;
  confirmed: number;
  pending: number;
  fans: Array<{ id: string; email: string; source: 'artist_page' | 'release_page'; joinedAt: string | null }>;
}

export interface TrackedLink {
  id: string;
  code: string;
  label: string;
  /** The release it goes to, or null for the artist page. */
  releaseTitle: string | null;
  url: string;
  createdAt: string;
  visits: number;
  clicks: number;
  /** The clicks split by store or platform, most clicked first. */
  stores: Array<{ name: string; clicks: number }>;
}

export interface CustomDomainState {
  /** Only on a read, not after a change. */
  artistName?: string;
  /** Whether custom domains are set up on the server (Cloudflare configured). */
  available: boolean;
  cnameTarget: string;
  onPlan: boolean;
  domain: {
    hostname: string;
    live: boolean;
    state: 'live' | 'pending' | 'problem';
    errors: string[];
    /** Unstream's header, footer and name left off the pages on this domain. */
    hideBranding: boolean;
  } | null;
}

export class ArtistPlanApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(token: string, url: string, options: ApiRequestOptions = {}): Promise<T> {
  try {
    return await apiRequest<T>(token, url, options);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    const { error } = err.body as { error?: string };
    throw new ArtistPlanApiError(error ?? `HTTP ${err.status}`, err.status);
  }
}

/** What a failed call shows: the server's own message where it gave one. */
export function planErrorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

const q = (slug: string) => `slug=${encodeURIComponent(slug)}`;

/** Whether the plan page and menu item show for this account. */
export async function getArtistPlanOpen(token: string): Promise<boolean> {
  const { open } = await call<{ open: boolean }>(token, '/api/artist-plan?summary=1');
  return open;
}

export function getArtistPlan(token: string, slug: string): Promise<ArtistPlanState> {
  return call(token, `/api/artist-plan?${q(slug)}`);
}

/** A Stripe Checkout address to send the artist to. */
export async function startPlanCheckout(token: string, slug: string, tier: SoldPlanTier, interval: PlanInterval): Promise<string> {
  const { url } = await call<{ url: string }>(token, '/api/artist-plan', { method: 'POST', body: { slug, action: 'checkout', tier, interval } });
  return url;
}

/** A Stripe customer portal address: change card, switch interval, cancel. */
export async function openPlanPortal(token: string, slug: string): Promise<string> {
  const { url } = await call<{ url: string }>(token, '/api/artist-plan', { method: 'POST', body: { slug, action: 'portal' } });
  return url;
}

export function getFanList(token: string, slug: string): Promise<FanListState> {
  return call(token, `/api/artist-fans?${q(slug)}`);
}

export function removeFan(token: string, slug: string, id: string): Promise<{ ok: true }> {
  return call(token, '/api/artist-fans', { method: 'DELETE', body: { slug, id } });
}

/** The confirmed list as CSV text, for a download. */
export async function exportFanList(token: string, slug: string): Promise<string> {
  const res = await fetch(`/api/artist-fans?${q(slug)}&format=csv`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new ArtistPlanApiError(`Couldn't export the list (${res.status})`, res.status);
  return res.text();
}

export interface TrackedLinksState {
  artistName: string;
  onPlan: boolean;
  links: TrackedLink[];
  /** What a new link can go to besides the artist page. */
  releases: Array<{ id: string; title: string }>;
}

export function getTrackedLinks(token: string, slug: string): Promise<TrackedLinksState> {
  return call<TrackedLinksState>(token, `/api/tracked-links?${q(slug)}`);
}

export async function createTrackedLink(token: string, slug: string, label: string, releaseId: string | null): Promise<TrackedLink[]> {
  const { links } = await call<{ links: TrackedLink[] }>(token, '/api/tracked-links', { method: 'POST', body: { slug, label, releaseId } });
  return links;
}

export async function archiveTrackedLink(token: string, slug: string, id: string): Promise<TrackedLink[]> {
  const { links } = await call<{ links: TrackedLink[] }>(token, '/api/tracked-links', { method: 'DELETE', body: { slug, id } });
  return links;
}

export interface PageStyleState {
  artistName: string;
  style: PageStyle;
  onPlan: boolean;
  /** The live custom domain the colors show on, or null while there isn't one. */
  domain: string | null;
}

export function getPageStyle(token: string, slug: string): Promise<PageStyleState> {
  return call(token, `/api/page-style?${q(slug)}`);
}

export function savePageStyle(token: string, slug: string, style: PageStyle): Promise<{ style: PageStyle }> {
  return call(token, '/api/page-style', { method: 'PUT', body: { slug, ...style } });
}

export function getCustomDomain(token: string, slug: string): Promise<CustomDomainState> {
  return call(token, `/api/custom-domain?${q(slug)}`);
}

export function connectCustomDomain(token: string, slug: string, hostname: string): Promise<CustomDomainState> {
  return call(token, '/api/custom-domain', { method: 'POST', body: { slug, hostname } });
}

export function setCustomDomainBranding(token: string, slug: string, hideBranding: boolean): Promise<CustomDomainState> {
  return call(token, '/api/custom-domain', { method: 'PUT', body: { slug, hideBranding } });
}

export function disconnectCustomDomain(token: string, slug: string): Promise<CustomDomainState> {
  return call(token, '/api/custom-domain', { method: 'DELETE', body: { slug } });
}

/** "$2" or "$20", from cents. */
export function formatPlanPrice(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** The fan-facing public endpoints: no sign-in. */
export async function joinFanList(slug: string, email: string, releaseId?: string): Promise<void> {
  const res = await fetch('/api/fan-list/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug, email, ...(releaseId ? { releaseId } : {}) }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new ArtistPlanApiError(body.error ?? "Couldn't join right now. Try again.", res.status);
  }
}

export async function confirmFanList(token: string): Promise<{ artistName: string; slug: string }> {
  return postToken<{ artistName: string; slug: string }>('/api/fan-list/confirm', token);
}

export async function leaveFanList(token: string): Promise<{ artistName: string }> {
  return postToken<{ artistName: string }>('/api/fan-list/unsubscribe', token);
}

async function postToken<T>(path: string, token: string): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const body = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new ArtistPlanApiError(body.error ?? `HTTP ${res.status}`, res.status);
  return body;
}
