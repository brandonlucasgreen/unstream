import { useReducer, useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { sources } from '../services/sources';

import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import { SortableList } from '../components/SortableList';
import { AVATAR_PLATFORMS } from '../components/ClaimPageUtils';
import { getArtistNav } from '../services/artistNav';
import { DEFAULT_SECTION_ORDER, normalizeSectionOrder, type PageSectionKey } from '../../../../api/shared/page-sections';
import { MAX_CREDIT_LENGTH } from '../../../../api/shared/image-credit';
import type { PageStyle } from '../../../../api/shared/page-style';
import { AccentColorField, LogoField } from '../components/PageStyleFields';
import { PlanRequired } from '../components/PlanRequired';
import { ArtistPlanApiError, getPageStyle, planErrorText, savePageStyle, type PageStyleState } from '../services/artistPlan';
import type { SourceId } from '../types';
import { ApiError, apiRequest } from '../services/api';
import { describePendingRename, getPendingRename, withdrawPendingRename, type PendingRename } from '../services/artistRename';

// A divider entry is a horizontal rule on the public artist page, not a link.
// It lives in this list so it can be reordered alongside the links; the API
// stores it as a position in the link order (see api/shared/link-dividers.ts).
const DIVIDER_PLATFORM = 'divider';

interface LinkEntry {
  /** This page's own handle on the row, for drag and drop. Never sent to the server. */
  id: string;
  platform: string;
  url: string;
  displayName?: string;
}

let nextLinkId = 0;
const newLinkId = () => `link-${++nextLinkId}`;

const SECTION_LABELS: Record<PageSectionKey, string> = {
  patronage: 'Patronage — tips first, then supporter platforms',
  bio: 'Bio',
  featured: 'Featured Release',
  marketplaces: 'Marketplaces — Bandcamp, Mirlo, and stores',
  social: 'Social — Follow links',
  releases: 'Releases',
  subscribe: 'Email sign-up — fans join your list',
  official: 'Official — your website, Wikipedia, Faircamp, newsletter',
};

// All platforms available for adding (sourced from the shared catalog).
// The "other" entry is overridden here so its dropdown label reads "Other"
// instead of the search-result label "Link".
const ALL_PLATFORMS: { id: string; name: string; category: string }[] = [
  ...(Object.values(sources) as { id: SourceId; name: string; category: string }[])
    .filter(s => s.id !== 'other')
    .map(s => ({ id: s.id, name: s.name, category: s.category })),
  { id: 'other', name: 'Other', category: 'other' },
];

// The preview shows an iframe built from the pasted code's src and height, never the pasted
// HTML itself: rendering it raw ran whatever was pasted (an `<img onerror>` "embed code" sent
// by someone posing as support) with the artist signed in. The server's sanitizeEmbed decides
// what is actually saved.
function embedPreviewFrame(raw: string): { src: string; height: string } | null {
  const srcMatch = raw.match(/<iframe[^>]*\ssrc=["']([^"']+)["']/i);
  if (!srcMatch) return null;
  try {
    if (new URL(srcMatch[1]).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const height =
    raw.match(/\bheight=["'](\d+)(?:px)?["']/i)?.[1] ??
    raw.match(/height:\s*(\d+)px/i)?.[1] ??
    '120';
  return { src: srcMatch[1], height };
}

// Streaming service URL patterns for soft warnings
const STREAMING_PATTERNS: { pattern: RegExp; name: string }[] = [
  { pattern: /open\.spotify\.com|spotify\.link/i, name: 'Spotify' },
  { pattern: /music\.apple\.com|itunes\.apple\.com/i, name: 'Apple Music' },
  { pattern: /music\.amazon\.|amazon\.com\/music/i, name: 'Amazon Music' },
  { pattern: /deezer\.com/i, name: 'Deezer' },
  { pattern: /tidal\.com\/(?:browse|track|album|artist)/i, name: 'Tidal' },
  { pattern: /music\.youtube\.com/i, name: 'YouTube Music' },
];

function getStreamingWarning(url: string): string | null {
  if (!url.trim()) return null;
  for (const { pattern, name } of STREAMING_PATTERNS) {
    if (pattern.test(url)) {
      return `This looks like a ${name} link. Unstream focuses on platforms where artists earn a higher share of revenue. You can still add this link, but consider leading with platforms where fans buy your music or support you directly.`;
    }
  }
  return null;
}

// Check how similar two strings are (0-1 scale, Levenshtein-based)
function stringSimilarity(a: string, b: string): number {
  const la = a.toLowerCase().replace(/[^a-z0-9]/g, '');
  const lb = b.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (la === lb) return 1;
  if (!la || !lb) return 0;
  const longer = la.length >= lb.length ? la : lb;
  const shorter = la.length >= lb.length ? lb : la;
  const matrix: number[][] = [];
  for (let i = 0; i <= shorter.length; i++) matrix[i] = [i];
  for (let j = 0; j <= longer.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= shorter.length; i++) {
    for (let j = 1; j <= longer.length; j++) {
      matrix[i][j] = shorter[i - 1] === longer[j - 1]
        ? matrix[i - 1][j - 1]
        : Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
    }
  }
  return 1 - matrix[shorter.length][longer.length] / longer.length;
}

function getNameChangeWarning(original: string, updated: string): 'error' | 'warn' | null {
  if (!updated.trim()) return 'error';
  if (original.toLowerCase().replace(/[^a-z0-9]/g, '') === updated.toLowerCase().replace(/[^a-z0-9]/g, '')) return null;
  const sim = stringSimilarity(original, updated);
  if (sim >= 0.7) return null;
  return 'warn';
}

interface FormState {
  loading: boolean;
  saving: boolean;
  error: string | null;
  success: string | null;
  originalName: string;
  artistName: string;
  nameWarningConfirmed: boolean;
  currentSlug: string;
  newSlug: string;
  bio: string;
  showBio: boolean;
  featuredEmbed: string;
  imageUrl: string | null;
  customImageUrl: string | null;
  /** Who took their photo, shown under it and used as {credit} in Promote posts. */
  imageCredit: string;
  fetchingAvatar: string | null;
  links: LinkEntry[];
  sectionOrder: PageSectionKey[];
  // True once the artist moved a section this session — the only signal distinguishable from
  // "loaded". Without it a revert-to-default can't be saved: the payload would equal the
  // default and look like "nothing changed" (UNS-221 save bug Brandon hit).
  sectionOrderTouched: boolean;
  city: string;
  country: string;
  removeOpen: boolean;
  removeConfirmText: string;
  removing: boolean;
}

type FormAction =
  | { type: 'SET'; field: keyof FormState; value: FormState[keyof FormState] }
  | { type: 'LOAD_DATA'; data: Partial<FormState> };

function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case 'SET':
      return { ...state, [action.field]: action.value };
    case 'LOAD_DATA':
      return { ...state, ...action.data };
  }
}

const initialFormState: FormState = {
  loading: true,
  saving: false,
  error: null,
  success: null,
  originalName: '',
  artistName: '',
  nameWarningConfirmed: false,
  currentSlug: '',
  newSlug: '',
  bio: '',
  showBio: true,
  featuredEmbed: '',
  imageUrl: null,
  customImageUrl: null,
  imageCredit: '',
  fetchingAvatar: null,
  links: [],
  sectionOrder: [...DEFAULT_SECTION_ORDER],
  // Loaded state resets it; only reorderSections sets it true. Note LOAD_DATA spreads later, so
  // LOAD_DATA must also reset it (see the load dispatch) or a prior session's flag could leak.
  sectionOrderTouched: false,
  city: '',
  country: '',
  removeOpen: false,
  removeConfirmText: '',
  removing: false,
};

export function ArtistEditPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { session, isLoading: authLoading } = useAuth();
  const accessToken = session?.access_token;
  const [form, dispatch] = useReducer(formReducer, initialFormState);
  // The saved name, not the field being typed in, so the header doesn't change mid-edit.
  useReportArtistName(form.originalName || undefined);

  // Convenience setters
  const set = <K extends keyof FormState>(field: K, value: FormState[K]) =>
    dispatch({ type: 'SET', field, value });

  // A change of name or address this artist asked for, waiting on the admin.
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const [withdrawingRename, setWithdrawingRename] = useState(false);
  useEffect(() => {
    if (!accessToken || !slug) return;
    let cancelled = false;
    getPendingRename(accessToken, slug).then(pending => { if (!cancelled) setPendingRename(pending); });
    return () => { cancelled = true; };
  }, [accessToken, slug]);

  // The sign-up form is a section only for an account whose plan can include a fan list; anyone else
  // would be arranging something their page never shows.
  const [fanListOpen, setFanListOpen] = useState(false);
  // The logo and accent color, which come with the artist plan. Null until loaded, and for an
  // account the plan isn't open to, which sees nothing of them.
  const [pageStyle, setPageStyle] = useState<PageStyleState | null>(null);
  const [pageStyleError, setPageStyleError] = useState<string | null>(null);
  // Only what changed since the last save; a logo here is a data: URL.
  const [styleEdits, setStyleEdits] = useState<Partial<PageStyle>>({});
  const userId = session?.user?.id;
  useEffect(() => {
    if (!userId || !accessToken) return;
    let cancelled = false;
    getArtistNav(userId, accessToken).then(async nav => {
      if (cancelled) return;
      setFanListOpen(nav?.fans === true);
      if (!nav?.plan || !slug) return;
      try {
        const loaded = await getPageStyle(accessToken, slug);
        if (!cancelled) setPageStyle(loaded);
      } catch (e) {
        if (cancelled) return;
        if (!(e instanceof ArtistPlanApiError)) Sentry.captureException(e, { extra: { context: 'artistEdit.loadPageStyle' } });
        setPageStyleError('Couldn’t load your logo and accent color. Try refreshing.');
      }
    });
    return () => { cancelled = true; };
  }, [userId, accessToken, slug]);

  async function handleWithdrawRename() {
    if (!accessToken || !slug) return;
    set('error', null);
    setWithdrawingRename(true);
    try {
      await withdrawPendingRename(accessToken, slug);
      setPendingRename(null);
      set('success', 'Request withdrawn.');
    } catch (e) {
      set('error', e instanceof Error ? e.message : 'Couldn’t withdraw the request. Please try again.');
    }
    setWithdrawingRename(false);
  }

  // Load current artist data
  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      navigate('/artist-login', { replace: true });
      return;
    }
    if (!slug) return;

    async function load() {
      try {
        // fresh=1: never the CDN's copy. A stale one shows the edit as unsaved, and saving the
        // form it filled writes the old values back (2026-12-13).
        const response = await fetch(`/api/artist?slug=${encodeURIComponent(slug!)}&fresh=1`, { cache: 'no-store' });
        if (!response.ok) {
          dispatch({ type: 'LOAD_DATA', data: { error: 'Artist not found', loading: false } });
          return;
        }

        const data = await response.json();
        const storedLinks: LinkEntry[] = (data.platforms || []).map(
          (p: { sourceId: string; url: string; displayName?: string }) => ({
            id: newLinkId(),
            platform: p.sourceId.startsWith('other') ? 'other' : p.sourceId,
            url: p.url,
            displayName: p.displayName || '',
          })
        );

        // Dividers are stored as positions in the link order ("2" means after
        // the second link), so put them back into the editable list.
        const dividerPositions: number[] = data.profile?.linkDividers || [];
        const existingLinks: LinkEntry[] = [];
        storedLinks.forEach((link, index) => {
          if (dividerPositions.includes(index)) {
            existingLinks.push({ id: newLinkId(), platform: DIVIDER_PLATFORM, url: '' });
          }
          existingLinks.push(link);
        });

        dispatch({
          type: 'LOAD_DATA',
          data: {
            originalName: data.name || '',
            artistName: data.name || '',
            currentSlug: slug!,
            newSlug: slug!,
            imageUrl: data.imageUrl || null,
            customImageUrl: data.profile?.customImageUrl || null,
            imageCredit: data.profile?.imageCredit ?? '',
            bio: data.profile?.bio ?? '',
            showBio: data.profile?.showBio !== false,
            featuredEmbed: data.profile?.featuredEmbed ?? '',
            links: existingLinks,
            // The saved arrangement (or the default when none). Normalized so unknown keys
            // from an older payload can't linger in state.
            sectionOrder: normalizeSectionOrder(data.profile?.sectionOrder) ?? [...DEFAULT_SECTION_ORDER],
            sectionOrderTouched: false,
            city: data.location?.city ?? '',
            country: data.location?.country ?? data.location?.countryCode ?? '',
            loading: false,
          },
        });
      } catch (e) {
        Sentry.captureException(e, { extra: { context: 'artistEdit.loadArtist' } });
        dispatch({ type: 'LOAD_DATA', data: { error: 'Failed to load artist data', loading: false } });
      }
    }
    load();
  }, [slug, session?.user?.id, authLoading, navigate]);

  function addLink() {
    const usedPlatforms = new Set(form.links.map(l => l.platform));
    const available = ALL_PLATFORMS.find(p => !usedPlatforms.has(p.id));
    set('links', [...form.links, { id: newLinkId(), platform: available?.id || 'other', url: '', displayName: '' }]);
  }

  function addOtherLink() {
    set('links', [...form.links, { id: newLinkId(), platform: 'other', url: '', displayName: '' }]);
  }

  function addDivider() {
    set('links', [...form.links, { id: newLinkId(), platform: DIVIDER_PLATFORM, url: '' }]);
  }

  function updateLink(index: number, field: 'platform' | 'url' | 'displayName', value: string) {
    const updated = [...form.links];
    updated[index] = { ...updated[index], [field]: value };
    set('links', updated);
  }

  function removeLink(index: number) {
    set('links', form.links.filter((_, i) => i !== index));
  }

  async function handleFetchAvatar(platform: string, url: string) {
    set('fetchingAvatar', platform);
    set('error', null);

    if (!session) {
      set('error', 'Session expired. Please sign in again.');
      set('fetchingAvatar', null);
      return;
    }

    try {
      const response = await fetch('/api/claim', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ action: 'fetch-avatar', platform, url }),
      });

      const data = await response.json();
      if (response.ok && data.imageUrl) {
        set('customImageUrl', data.imageUrl);
      } else {
        set('error', data.error || 'Could not find a profile photo on that page');
      }
    } catch (e) {
      Sentry.captureException(e, { extra: { context: 'artistEdit.fetchAvatar' } });
      set('error', 'Network error. Please try again.');
    }
    set('fetchingAvatar', null);
  }

  function reorderSections(updated: PageSectionKey[]) {
    dispatch({ type: 'SET', field: 'sectionOrder', value: updated });
    // Only a reorder sets this — so Save always sends the arrangement the artist actually
    // arranged, including a revert back to the default order (which would otherwise look
    // unchanged and never save — the bug Brandon hit, UNS-221).
    dispatch({ type: 'SET', field: 'sectionOrderTouched', value: true });
  }

  async function handleSave() {
    set('error', null);
    set('success', null);
    set('saving', true);

    if (!session) {
      set('error', 'Session expired. Please sign in again.');
      set('saving', false);
      return;
    }

    const nameLevel = getNameChangeWarning(form.originalName, form.artistName);
    if (nameLevel === 'error') {
      set('error', 'Artist name cannot be empty.');
      set('saving', false);
      return;
    }
    if (nameLevel === 'warn' && !form.nameWarningConfirmed) {
      set('error', `This is a significant name change from "${form.originalName}". Click save again to confirm.`);
      set('nameWarningConfirmed', true);
      set('saving', false);
      return;
    }

    // Auto-prepend https:// if missing
    for (const link of form.links) {
      if (link.url.trim() && !link.url.match(/^https?:\/\//i)) {
        link.url = 'https://' + link.url;
      }
    }

    // Dividers ride along in the same ordered list — they have no URL to check.
    const validLinks = form.links.filter(l => l.platform === DIVIDER_PLATFORM || l.url.trim());
    for (const link of validLinks) {
      if (link.platform === DIVIDER_PLATFORM) continue;
      try {
        new URL(link.url);
      } catch {
        const name = link.platform === 'other'
          ? (link.displayName || 'Other')
          : (sources[link.platform as SourceId]?.name || link.platform);
        set('error', `Invalid URL for ${name}: ${link.url}`);
        set('saving', false);
        return;
      }
      if (link.platform === 'other' && !link.displayName?.trim()) {
        set('error', 'Please provide a name for each custom link.');
        set('saving', false);
        return;
      }
    }

    try {
      const response = await fetch('/api/artist-profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          slug: form.currentSlug,
          newSlug: form.newSlug !== form.currentSlug ? form.newSlug : undefined,
          newName: form.artistName !== form.originalName ? form.artistName.trim() : undefined,
          bio: form.bio,
          showBio: form.showBio,
          featuredEmbed: form.featuredEmbed || null,
          customImageUrl: form.customImageUrl,
          imageCredit: form.imageCredit.trim(),
          location: { city: form.city, country: form.country },
          // UNS-221: only sent when the artist actually arranged sections this session —
          // an untouched save writes nothing (no artist gets pinned to today's default by a
          // coincidental save), while a touched revert-to-default DOES save (explicitly
          // storing the default list is equivalent to clearing, since normalization makes
          // a complete default list render identically).
          sectionOrder: form.sectionOrderTouched ? form.sectionOrder : undefined,
          links: validLinks.map(l => l.platform === DIVIDER_PLATFORM
            ? { platform: DIVIDER_PLATFORM }
            : {
                platform: l.platform,
                url: l.url,
                displayName: l.displayName || undefined,
              }),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        if (response.status === 403 && data.error?.includes('not yet verified')) {
          set('error', 'Your profile hasn\'t been verified yet. Please complete the claim flow first at /claim/' + form.currentSlug);
        } else if (response.status === 403) {
          set('error', 'You don\'t have permission to edit this profile.');
        } else {
          set('error', data.error || 'Failed to save changes');
        }
        set('saving', false);
        return;
      }

      // A real change of name or address waits for the admin, so the page goes on showing what
      // is live; the same name written differently was saved at once.
      const pending: PendingRename | null = data.pendingRename ?? null;
      setPendingRename(pending);
      const sentName = form.artistName.trim();
      if (sentName !== form.originalName) {
        if (pending?.toName === sentName) {
          set('artistName', form.originalName);
        } else {
          set('originalName', sentName);
        }
        set('nameWarningConfirmed', false);
      }
      if (form.newSlug !== form.currentSlug) set('newSlug', form.currentSlug);

      if (pageStyle?.onPlan && Object.keys(styleEdits).length > 0) {
        const { accentColor, logo } = { ...pageStyle.style, ...styleEdits };
        try {
          const saved = await savePageStyle(session.access_token, form.currentSlug, {
            accentColor,
            logo: styleEdits.logo === undefined ? undefined : logo && logo.url.slice(logo.url.indexOf(',') + 1),
          });
          setPageStyle({ ...pageStyle, style: saved.style });
          setStyleEdits({});
        } catch (e) {
          if (!(e instanceof ArtistPlanApiError)) Sentry.captureException(e, { extra: { context: 'artistEdit.savePageStyle' } });
          set('error', `Everything was saved except your logo and accent color. ${planErrorText(e, 'Please try again.')}`);
          set('saving', false);
          return;
        }
      }

      set('success', pending
        ? `Saved. Changing ${describePendingRename(pending)} needs our approval first; we’ll email you when it’s done.`
        : 'Changes saved!');
    } catch (e) {
      Sentry.captureException(e, { extra: { context: 'artistEdit.saveProfile' } });
      set('error', 'Network error. Please try again.');
    }
    set('saving', false);
  }

  async function handleRemoveArtist() {
    set('error', null);
    set('success', null);

    if (!session) {
      set('error', 'Session expired. Please sign in again.');
      return;
    }

    set('removing', true);
    try {
      await apiRequest(session.access_token, `/api/artist-profile?slug=${encodeURIComponent(form.currentSlug)}`, {
        method: 'DELETE',
        failureMessage: 'Failed to remove this artist. Please try again.',
      });

      navigate('/my-artists', { replace: true });
    } catch (e) {
      if (e instanceof ApiError) {
        set('error', e.message);
      } else {
        Sentry.captureException(e, { extra: { context: 'artistEdit.removeArtist' } });
        set('error', 'Network error. Please try again.');
      }
      set('removing', false);
    }
  }

  if (form.loading) return <TabSkeleton label="Loading artist profile" />;

  const usedPlatforms = new Set(form.links.map(l => l.platform));
  const look: PageStyle | null = pageStyle?.onPlan ? { ...pageStyle.style, ...styleEdits } : null;

  // Case-insensitive: the point of typing the name is deliberation, not spelling.
  const removeConfirmed =
    form.removeConfirmText.trim().length > 0 &&
    form.removeConfirmText.trim().toLowerCase() === form.originalName.trim().toLowerCase();

  return (
    <div className="space-y-8">
      {form.error && (
        <div className="notice notice-error">
          {form.error}
        </div>
      )}

      {form.success && (
        <div className="notice notice-success">
          {form.success}
        </div>
      )}

      {pendingRename && (
        <div className="notice notice-info space-y-2" role="status">
          <p>
            Waiting for our approval: changing {describePendingRename(pendingRename)}. We’ll email you
            when it’s done, usually within a few days.
          </p>
          <button
            type="button"
            onClick={handleWithdrawRename}
            disabled={withdrawingRename}
            className="btn btn-secondary btn-sm"
          >
            {withdrawingRename ? 'Withdrawing…' : 'Withdraw request'}
          </button>
        </div>
      )}

      {/* Artist Name */}
      <section className="space-y-2">
        <label htmlFor="name" className="block text-sm font-medium">
          Artist Name
        </label>
        <input
          id="name"
          type="text"
          value={form.artistName}
          onChange={e => {
            set('artistName', e.target.value);
            set('nameWarningConfirmed', false);
          }}
          className="w-full px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary focus:outline-none focus:border-accent-primary"
        />
        {form.artistName !== form.originalName && (() => {
          const level = getNameChangeWarning(form.originalName, form.artistName);
          if (level === 'error') {
            return <p className="text-xs text-error">Artist name cannot be empty.</p>;
          }
          if (level === 'warn') {
            return <p className="text-xs text-warning">This is a significant change from "{form.originalName}". You'll be asked to confirm when saving.</p>;
          }
          return (
            <p className="text-xs text-text-muted">
              Changing from "{form.originalName}". A new name needs our approval before it shows; fixing
              capitals, accents or punctuation doesn’t.
            </p>
          );
        })()}
      </section>

      {pageStyleError && <p className="text-sm text-error">{pageStyleError}</p>}
      {pageStyle && !pageStyle.onPlan && (
        <PlanRequired slug={form.currentSlug}>
          With the artist plan, you can show your logo in place of your name and pick an accent color.
          {(pageStyle.style.logo || pageStyle.style.accentColor) && ' What you chose before is saved, and comes back with the plan.'}
        </PlanRequired>
      )}
      {look && (
        <LogoField
          logo={look.logo}
          artistName={form.originalName}
          onChange={logo => setStyleEdits(edits => ({ ...edits, logo }))}
        />
      )}

      {/* Profile Photo */}
      <section className="space-y-3">
        <h2 className="text-sm font-medium">Profile Photo</h2>
        <div className="flex items-start gap-4">
          {(form.customImageUrl || form.imageUrl) ? (
            <img
              src={form.customImageUrl || form.imageUrl || ''}
              alt={form.artistName}
              className="w-20 h-20 rounded-full object-cover border border-border"
            />
          ) : (
            <div className="w-20 h-20 rounded-full bg-bg-secondary border border-border flex items-center justify-center text-text-muted text-2xl">
              {form.artistName.charAt(0).toUpperCase()}
            </div>
          )}
          <div className="flex-1 space-y-2">
            <p className="text-xs text-text-muted">
              Pull a photo from one of your linked platforms, or it will use the default from your search results.
            </p>
            <div className="flex flex-wrap gap-2">
              {form.links
                .filter(l => AVATAR_PLATFORMS.has(l.platform) && l.url.trim())
                .map(l => {
                  const platformLabel = ALL_PLATFORMS.find(p => p.id === l.platform)?.name || l.platform;
                  return (
                    <button
                      key={l.platform}
                      onClick={() => handleFetchAvatar(l.platform, l.url)}
                      disabled={form.fetchingAvatar !== null}
                      className="px-3 py-1.5 rounded-lg bg-bg-secondary border border-border text-sm text-text-muted hover:text-text-primary hover:border-border-hover transition-colors disabled:opacity-50"
                    >
                      {form.fetchingAvatar === l.platform ? 'Loading...' : `Use ${platformLabel} photo`}
                    </button>
                  );
                })}
              {form.links.filter(l => AVATAR_PLATFORMS.has(l.platform) && l.url.trim()).length === 0 && (
                <p className="text-xs text-text-muted">
                  Add a Bandcamp, YouTube, or Mirlo link to pull a photo from that platform.
                </p>
              )}
            </div>
            {form.customImageUrl && (
              <button
                onClick={() => set('customImageUrl', null)}
                className="text-xs text-error hover:text-red-300 transition-colors"
              >
                Remove custom photo
              </button>
            )}
            <label htmlFor="image-credit" className="block pt-1 text-xs font-medium text-text-secondary">Photo credit</label>
            <input
              id="image-credit"
              type="text"
              value={form.imageCredit}
              maxLength={MAX_CREDIT_LENGTH}
              onChange={e => set('imageCredit', e.target.value)}
              placeholder="Photo by Jane Doe"
              aria-describedby="image-credit-hint"
              className="w-full px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary text-sm placeholder-text-muted focus:outline-none focus:border-accent-primary"
            />
            <p id="image-credit-hint" className="text-xs text-text-muted">
              Who took this photo, written how they’d like it. Shown under it on your page, and in Promote posts that use it.
            </p>
          </div>
        </div>
      </section>

      {/* Slug */}
      <section className="space-y-2">
        <label htmlFor="slug" className="block text-sm font-medium">
          Profile URL
        </label>
        <div className="flex items-center gap-1">
          <span className="text-text-muted text-sm">unstream.stream/a/</span>
          <input
            id="slug"
            type="text"
            value={form.newSlug}
            onChange={e => set('newSlug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
            className="flex-1 px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary focus:outline-none focus:border-accent-primary"
          />
        </div>
        {form.newSlug !== form.currentSlug && (
          <p className="text-xs text-text-muted">
            A new address needs our approval before it changes. Once it does, links to the old one send
            people to the new one.
          </p>
        )}
      </section>

      {look && (
        <AccentColorField
          color={look.accentColor}
          artistName={form.originalName}
          onChange={accentColor => setStyleEdits(edits => ({ ...edits, accentColor }))}
        />
      )}

      {/* Page section order (UNS-221) */}
      <section className="space-y-3">
        <h2 className="text-sm font-medium">Page Sections</h2>
        <p className="text-xs text-text-muted">
          Choose the order of the sections on your artist page.
        </p>

        <SortableList
          items={form.sectionOrder.filter(section => section !== 'subscribe' || fanListOpen)}
          getId={(section) => section}
          getLabel={(section) => SECTION_LABELS[section].split(' — ')[0]}
          onReorder={reorderSections}
          className="space-y-2"
          renderItem={(section, handle, isDragging) => (
            <div
              className={`flex items-center gap-3 p-3 rounded-lg bg-bg-secondary border ${
                isDragging ? 'shadow-lg border-accent-primary/60' : 'border-border'
              }`}
            >
              {handle}
              <span className="flex-1 text-sm text-text-primary">{SECTION_LABELS[section]}</span>
            </div>
          )}
        />
      </section>

      {/* Bio */}
      <section className="space-y-2">
        <label htmlFor="bio" className="block text-sm font-medium">
          Bio <span className="text-text-muted font-normal">({form.bio.length}/500)</span>
        </label>
        <textarea
          id="bio"
          value={form.bio}
          onChange={e => set('bio', e.target.value.slice(0, 500))}
          rows={3}
          placeholder="Tell fans about your music..."
          className="w-full px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary resize-none"
        />
        <label className="flex items-start gap-2 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={form.showBio}
            onChange={e => set('showBio', e.target.checked)}
            className="w-4 h-4 mt-0.5 rounded accent-accent-primary flex-shrink-0"
          />
          <span className="text-sm">
            Show bio on search results
            <span className="block text-xs text-text-muted">
              If you haven't written one, we'll use your Bandcamp, Discogs or Wikipedia bio.
            </span>
          </span>
        </label>
      </section>

      {/* Location */}
      <section className="space-y-2">
        <label className="block text-sm font-medium">Location</label>
        <p className="text-xs text-text-muted">
          Helps fans find you and disambiguates you from other artists with the same name.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            id="city"
            type="text"
            value={form.city}
            onChange={e => set('city', e.target.value.slice(0, 100))}
            placeholder="City"
            aria-label="City"
            className="field"
          />
          <input
            id="country"
            type="text"
            value={form.country}
            onChange={e => set('country', e.target.value.slice(0, 100))}
            placeholder="Country"
            aria-label="Country"
            className="field"
          />
        </div>
      </section>

      {/* Featured Embed */}
      <section className="space-y-2">
        <label htmlFor="embed" className="block text-sm font-medium">
          Featured Release
        </label>
        <p className="text-xs text-text-muted">
          Paste an embed code from Bandcamp, Faircamp, Spotify, SoundCloud, or other platforms. Only <code className="bg-bg-secondary px-1 rounded">&lt;iframe&gt;</code> embeds are supported.
        </p>
        <textarea
          id="embed"
          value={form.featuredEmbed}
          onChange={e => set('featuredEmbed', e.target.value)}
          rows={3}
          placeholder='<iframe style="border: 0; width: 100%; height: 120px;" src="https://bandcamp.com/EmbeddedPlayer/..." seamless></iframe>'
          className="w-full px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary resize-none font-mono text-xs"
        />
        {form.featuredEmbed && (
          <div className="space-y-2">
            <p className="text-xs text-text-muted">Preview:</p>
            <div className="rounded-lg overflow-hidden border border-border">
              {(() => {
                const frame = embedPreviewFrame(form.featuredEmbed);
                return frame ? (
                  <iframe
                    src={frame.src}
                    title="Embed preview"
                    width="100%"
                    height={frame.height}
                    style={{ border: 0, display: 'block' }}
                    loading="lazy"
                    sandbox="allow-scripts allow-same-origin allow-popups"
                  />
                ) : (
                  <p className="p-3 text-xs text-text-muted">
                    This doesn't look like an iframe embed code with an https address.
                  </p>
                );
              })()}
            </div>
            <button
              onClick={() => set('featuredEmbed', '')}
              className="text-xs text-error hover:text-red-300 transition-colors"
            >
              Remove embed
            </button>
          </div>
        )}
      </section>

      {/* Platform Links */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">Platform Links</h2>
          <div className="flex items-center gap-3">
            <button
              onClick={addLink}
              className="text-sm text-link hover:underline"
            >
              + Add platform
            </button>
            <button
              onClick={addOtherLink}
              className="text-sm text-text-muted hover:text-text-primary transition-colors"
            >
              + Add other link
            </button>
            <button
              onClick={addDivider}
              className="text-sm text-text-muted hover:text-text-primary transition-colors"
              title="Add a horizontal divider to group your links"
            >
              + Add divider
            </button>
          </div>
        </div>

        <p className="text-xs text-text-muted">
          Unstream highlights platforms where artists earn a larger share. We recommend prioritizing platforms where fans buy your music outright, like Bandcamp, Mirlo, and Faircamp, over major streaming services.
        </p>

        <p className="text-xs text-text-muted">
          Dividers draw a horizontal line between links on your artist page, so you can group them. Drag them by the handle like any other row — social links always appear in their own "Follow" section, so a divider next to one moves to the nearest gap.
        </p>

        {form.links.length === 0 && (
          <p className="text-text-muted text-sm py-4 text-center">
            No links yet. Click "Add platform" to add your first link.
          </p>
        )}

        <SortableList
          items={form.links}
          getId={(link) => link.id}
          getLabel={(link) => link.platform === DIVIDER_PLATFORM
            ? 'divider'
            : link.platform === 'other'
              ? (link.displayName || 'custom link')
              : (sources[link.platform as SourceId]?.name || link.platform)}
          onReorder={(links) => set('links', links)}
          className="space-y-2"
          renderItem={(link, handle, isDragging) => {
            const index = form.links.indexOf(link);
            const streamingWarning = getStreamingWarning(link.url);
            const isOther = link.platform === 'other';
            const isDivider = link.platform === DIVIDER_PLATFORM;

            return (
              <div className="space-y-1">
                <div
                  className={`flex items-center gap-2 p-3 rounded-lg bg-bg-secondary border ${
                    isDragging ? 'shadow-lg border-accent-primary/60' : streamingWarning ? 'border-amber-500/30' : 'border-border'
                  }`}
                >
                  {handle}

                  {isDivider ? (
                    /* Divider: renders as a horizontal rule on the public page */
                    <div className="flex-1 flex items-center gap-3 min-w-0">
                      <span className="text-xs uppercase tracking-wider text-text-muted">Divider</span>
                      <span className="flex-1 border-t border-border" />
                    </div>
                  ) : isOther ? (
                    /* Custom link: name input + URL */
                    <div className="flex-1 flex items-center gap-2 min-w-0">
                      <input
                        type="text"
                        value={link.displayName || ''}
                        onChange={e => updateLink(index, 'displayName', e.target.value)}
                        placeholder="Link name"
                        aria-label={`Link ${index + 1} name`}
                        className="w-28 px-2 py-1.5 rounded bg-bg-primary border border-border text-text-primary placeholder-text-muted text-sm focus:outline-none focus:border-accent-primary"
                      />
                      <input
                        type="url"
                        value={link.url}
                        onChange={e => updateLink(index, 'url', e.target.value)}
                        placeholder="https://..."
                        aria-label={`Link ${index + 1} URL`}
                        className="flex-1 px-2 py-1.5 rounded bg-bg-primary border border-border text-text-primary placeholder-text-muted text-sm focus:outline-none focus:border-accent-primary min-w-0"
                      />
                    </div>
                  ) : (
                    /* Platform link: selector + URL */
                    <>
                      <select
                        value={link.platform}
                        onChange={e => updateLink(index, 'platform', e.target.value)}
                        aria-label={`Link ${index + 1} platform`}
                        className="px-2 py-1.5 rounded bg-bg-primary border border-border text-text-primary text-sm focus:outline-none focus:border-accent-primary"
                      >
                        {ALL_PLATFORMS.filter(p => p.id !== 'other').map(p => (
                          <option
                            key={p.id}
                            value={p.id}
                            disabled={usedPlatforms.has(p.id) && p.id !== link.platform}
                          >
                            {p.name}
                          </option>
                        ))}
                      </select>

                      <input
                        type="url"
                        value={link.url}
                        onChange={e => updateLink(index, 'url', e.target.value)}
                        placeholder="https://..."
                        aria-label={`Link ${index + 1} URL`}
                        className="flex-1 px-2 py-1.5 rounded bg-bg-primary border border-border text-text-primary placeholder-text-muted text-sm focus:outline-none focus:border-accent-primary min-w-0"
                      />
                    </>
                  )}

                  {/* Remove button */}
                  <button
                    onClick={() => removeLink(index)}
                    aria-label={isDivider ? `Remove divider ${index + 1}` : `Remove link ${index + 1}`}
                    className="text-text-muted hover:text-error transition-colors p-1"
                    title={isDivider ? 'Remove divider' : 'Remove link'}
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                {/* Streaming service warning */}
                {streamingWarning && (
                  <p className="text-xs text-warning px-3">
                    {streamingWarning}
                  </p>
                )}
              </div>
            );
          }}
        />
      </section>

      {/* Save */}
      <div className="flex items-center gap-4 pt-4 border-t border-border">
        <button
          onClick={handleSave}
          disabled={form.saving}
          className="px-6 py-2 rounded-lg bg-accent-primary text-accent-foreground font-medium hover:bg-accent-primary/90 transition-colors disabled:opacity-50"
        >
          {form.saving ? 'Saving...' : 'Save changes'}
        </button>
        <Link
          to="/my-artists"
          className="text-sm text-text-muted hover:text-text-primary transition-colors"
        >
          Cancel
        </Link>
      </div>

      {/* Danger zone — removing the claim lives here rather than on the dashboard, where it
          sat one click away from Edit and View. */}
      <section className="rounded-lg border border-red-500/30 bg-red-500/5 p-4 space-y-3">
        <h2 className="text-sm font-semibold text-error">Danger zone</h2>
        <p className="text-xs text-text-muted">
          Removing {form.originalName} takes this artist off your account. Your bio, profile
          photo, logo, accent color, fan list, tracked links, uploaded images and post schedule are
          deleted, and unstream.stream/a/{form.currentSlug} goes back to being an unclaimed page
          built from search results. A paid plan is cancelled now, with no automatic refund, and a
          custom domain stops working. Export your fan list first if you want to keep it.
          Your platform links stay on it. You can claim the page again later.
        </p>

        {!form.removeOpen ? (
          <button
            onClick={() => set('removeOpen', true)}
            className="px-4 py-2 rounded-lg border border-red-500/40 text-error text-sm font-medium hover:bg-red-500/10 transition-colors"
          >
            Remove this artist
          </button>
        ) : (
          <div className="space-y-3">
            <label htmlFor="remove-confirm" className="block text-xs text-text-muted">
              Type <span className="font-medium text-text-primary">{form.originalName}</span> to confirm.
            </label>
            <input
              id="remove-confirm"
              type="text"
              value={form.removeConfirmText}
              onChange={e => set('removeConfirmText', e.target.value)}
              autoComplete="off"
              className="w-full px-3 py-2 rounded-lg bg-bg-secondary border border-border text-text-primary focus:outline-none focus:border-red-500/50"
            />
            <div className="flex items-center gap-4">
              <button
                onClick={handleRemoveArtist}
                disabled={form.removing || !removeConfirmed}
                className="px-4 py-2 rounded-lg bg-red-500 text-white text-sm font-medium hover:bg-red-500/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {form.removing ? 'Removing...' : 'Remove this artist'}
              </button>
              <button
                onClick={() => {
                  set('removeOpen', false);
                  set('removeConfirmText', '');
                }}
                disabled={form.removing}
                className="text-sm text-text-muted hover:text-text-primary transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
