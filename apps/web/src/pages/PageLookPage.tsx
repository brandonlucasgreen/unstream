import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import {
  ACCENT_COLORS,
  HEADING_FONTS,
  PAGE_STYLE_CLASS,
  headingFontFamily,
  type AccentColor,
  type HeadingFont,
  type PageStyle,
} from '../../../../api/shared/page-style';
import { useAuth } from '../contexts/AuthContext';
import { TabSkeleton } from './ArtistSettingsLayout';
import { useReportArtistName } from '../hooks/useReportArtistName';
import { usePrefersLightTheme } from '../hooks/usePrefersLightTheme';
import { ArtistStyle } from '../components/ArtistStyle';
import { PlanRequired } from '../components/PlanRequired';
import { ArtistPlanApiError, getPageStyle, planErrorText, savePageStyle } from '../services/artistPlan';

// /artist-edit/:slug/look — the artist's own accent color and heading font, a tab of Edit Page
// (docs/specs/artist-plan-spec.md, "Step 3"). Both come from fixed lists, so every choice is
// readable in both themes. Saving needs the artist plan; a choice made before the plan ended is
// kept and comes back with it.

const FONTS = Object.keys(HEADING_FONTS) as HeadingFont[];
const COLORS = Object.keys(ACCENT_COLORS) as AccentColor[];

export function PageLookPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { session, isLoading: authLoading } = useAuth();
  const prefersLight = usePrefersLightTheme();
  const [artistName, setArtistName] = useState<string | undefined>(undefined);
  const [onPlan, setOnPlan] = useState(false);
  const [saved, setSaved] = useState<PageStyle | null>(null);
  const [picked, setPicked] = useState<PageStyle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useReportArtistName(artistName);

  useEffect(() => {
    if (authLoading) return;
    if (!session) {
      if (slug) navigate(`/login?next=${encodeURIComponent(`/artist-edit/${encodeURIComponent(slug)}/look`)}`, { replace: true });
      return;
    }
    if (!slug) return;
    let cancelled = false;
    getPageStyle(session.access_token, slug)
      .then(state => {
        if (cancelled) return;
        setArtistName(state.artistName);
        setOnPlan(state.onPlan);
        setSaved(state.style);
        setPicked(state.style);
      })
      .catch(err => {
        if (cancelled) return;
        if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'PageLookPage.load', slug } });
        setLoadError(planErrorText(err, "Couldn't load your page's look. Try refreshing."));
      });
    return () => { cancelled = true; };
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (loadError) return <p className="text-sm text-error">{loadError}</p>;
  if (!saved || !picked || !session) return <TabSkeleton label="Loading your page's look" />;

  if (!onPlan) {
    return (
      <div className="space-y-4">
        <PlanRequired slug={slug}>
          With the artist plan, you can pick an accent color and a heading font for your page and your release pages.
        </PlanRequired>
        {(saved.accentColor || saved.headingFont) && (
          <p className="text-sm text-text-muted">The look you picked before is saved, and comes back with the plan.</p>
        )}
      </div>
    );
  }

  const pick = (change: Partial<PageStyle>) => {
    setPicked({ ...picked, ...change });
    setJustSaved(false);
    setError(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { style } = await savePageStyle(session.access_token, slug, picked);
      setSaved(style);
      setJustSaved(true);
    } catch (err) {
      if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'PageLookPage.save', slug } });
      setError(planErrorText(err, "Couldn't save your page's look."));
    } finally {
      setSaving(false);
    }
  };

  const unchanged = picked.accentColor === saved.accentColor && picked.headingFont === saved.headingFont;

  return (
    <form onSubmit={save} className="space-y-6">
      <ArtistStyle style={picked} fonts={FONTS} />
      <p className="text-sm text-text-secondary">
        Shows on your artist page and your release pages, on Unstream and on your own domain. Fans see the light or dark
        version, whichever their device uses.
      </p>

      <fieldset>
        <legend className="text-sm font-medium text-text-primary mb-2">Accent color</legend>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <Choice name="accent" checked={picked.accentColor === null} onPick={() => pick({ accentColor: null })}>
            <Dot color="var(--color-accent-primary)" />Unstream default
          </Choice>
          {COLORS.map(key => (
            <Choice key={key} name="accent" checked={picked.accentColor === key} onPick={() => pick({ accentColor: key })}>
              <Dot color={ACCENT_COLORS[key][prefersLight ? 'light' : 'dark']} />{ACCENT_COLORS[key].name}
            </Choice>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-sm font-medium text-text-primary mb-2">Heading font</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Choice name="font" checked={picked.headingFont === null} onPick={() => pick({ headingFont: null })}>
            <span className="font-display text-xl font-bold">Unstream default</span>
          </Choice>
          {FONTS.map(key => (
            <Choice key={key} name="font" checked={picked.headingFont === key} onPick={() => pick({ headingFont: key })}>
              <span style={{ fontFamily: headingFontFamily(key), fontSynthesis: 'none' }}>{HEADING_FONTS[key].name}</span>
            </Choice>
          ))}
        </div>
      </fieldset>

      <Preview artistName={artistName ?? ''} />

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary min-h-11" disabled={saving || unchanged}>
          {saving ? 'Saving…' : 'Save look'}
        </button>
        {justSaved && (
          <p className="text-sm text-success" role="status">
            Saved.{' '}
            <Link to={`/a/${encodeURIComponent(slug)}`} className="text-link underline">View page</Link>
          </p>
        )}
      </div>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
    </form>
  );
}

function Dot({ color }: { color: string }) {
  return <span aria-hidden="true" className="w-5 h-5 rounded-full shrink-0" style={{ backgroundColor: color }} />;
}

function Choice({ name, checked, onPick, children }: {
  name: string;
  checked: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={`flex items-center gap-2 min-h-11 px-3 py-2 rounded-lg border bg-bg-secondary text-sm text-text-primary cursor-pointer transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-primary ${
        checked ? 'border-accent-primary' : 'border-border hover:border-border-hover'
      }`}
    >
      <input type="radio" name={name} checked={checked} onChange={onPick} className="accent-accent-primary shrink-0" />
      {children}
    </label>
  );
}

/** What the choice does: the name, the badge, the button and a link as the real pages draw them. */
function Preview({ artistName }: { artistName: string }) {
  return (
    <div>
      <p id="look-preview" className="text-sm font-medium text-text-primary mb-2">Preview</p>
      <div role="img" aria-labelledby="look-preview" className={`${PAGE_STYLE_CLASS} rounded-lg border border-border bg-bg-primary p-6 space-y-4`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="artist-heading font-display text-2xl font-bold text-text-primary min-w-0 break-words">{artistName}</span>
          <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-accent-primary/15 text-link">Verified</span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center min-h-11 px-3 rounded-lg bg-accent-primary text-accent-foreground text-sm">Tip {artistName}</span>
          <span className="text-sm font-semibold text-link">Buy on Bandcamp →</span>
        </div>
      </div>
    </div>
  );
}
