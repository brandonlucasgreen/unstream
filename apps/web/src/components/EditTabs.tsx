import { useEffect, useState } from 'react';
import { Link, Outlet, useMatch, useOutletContext, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getArtistNav } from '../services/artistNav';
import type { ArtistSettingsContext } from '../pages/ArtistSettingsLayout';

// The tabs along the top of /artist-edit/:slug: the profile itself, then its appearance (second
// on purpose: Brandon, 2026-12-29), then tracked links and the custom domain (Brandon, 2026-12-06),
// both about the page's address rather than its billing. Each tab is its own route under
// /artist-edit/:slug, like Promote's (PromoteTabs.tsx).
//
// **The profile stays at /artist-edit/:slug itself**: the My Artists card, the artist menu and the
// claim wizard link there. The tabs show only while the artist plan is open to this account (the
// `artistPlan` flag, the admin always), read from the artist menu's answer, which is asked once per
// session; without it Edit Page is the profile alone, as before. The tab routes stay reachable
// either way, and their endpoints refuse an account the plan isn't open to.
//
// /artist-edit/:slug/releases, /tips and /promote are old addresses that redirect (main.tsx); a new
// tab can't take one of those paths.

/** `short` is the label on a phone, where four full ones don't fit. */
const TABS: { label: string; short?: string; path: string }[] = [
  { label: 'Profile', path: '' },
  { label: 'Appearance', path: 'appearance' },
  { label: 'Tracked links', path: 'links' },
  { label: 'Custom domain', short: 'Domain', path: 'domain' },
];

export function EditTabs({ slug }: { slug: string }) {
  const base = `/artist-edit/${encodeURIComponent(slug)}`;
  // Matched against the route pattern, which the encoded slug can't upset.
  const match = useMatch('/artist-edit/:slug/*');
  const current = match?.params['*']?.replace(/\/+$/, '') ?? '';
  // The baseline is an inset shadow for the same reason as PromoteTabs: a 1px overhang made the
  // strip scroll vertically on iOS. The spacing is tighter than theirs on a phone, so that all four
  // fit at 375px: with theirs, the last tab sat out of sight with nothing to say it was there.
  return (
    <nav
      aria-label="Edit page"
      className="flex gap-2 sm:gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-border)]"
    >
      {TABS.map(tab => (
        <Link
          key={tab.label}
          to={tab.path ? `${base}/${tab.path}` : base}
          aria-current={tab.path === current ? 'page' : undefined}
          className={`inline-flex items-center min-h-11 px-0 sm:px-3 border-b-2 text-sm whitespace-nowrap transition-colors ${
            tab.path === current
              ? 'border-accent-primary text-text-primary font-medium'
              : 'border-transparent text-text-muted hover:text-text-primary'
          }`}
        >
          {tab.short ? (
            <>
              <span className="sm:hidden">{tab.short}</span>
              <span className="max-sm:hidden">{tab.label}</span>
            </>
          ) : tab.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The tabs above whichever part of Edit Page is open, when the plan is open to this account.
 * Passes the settings frame's context on, so each tab can still hand the artist's name up to the
 * heading (useReportArtistName).
 */
export function EditTabsLayout() {
  const { slug } = useParams<{ slug: string }>();
  const context = useOutletContext<ArtistSettingsContext>();
  const { session } = useAuth();
  const [planOpen, setPlanOpen] = useState(false);
  const userId = session?.user?.id;
  const accessToken = session?.access_token;

  useEffect(() => {
    if (!userId || !accessToken) return;
    let cancelled = false;
    getArtistNav(userId, accessToken).then(nav => { if (!cancelled) setPlanOpen(nav?.plan === true); });
    return () => { cancelled = true; };
  }, [userId, accessToken]);

  if (!slug) return null;
  return (
    <div className="space-y-6">
      {planOpen && <EditTabs slug={slug} />}
      <Outlet context={context} />
    </div>
  );
}
