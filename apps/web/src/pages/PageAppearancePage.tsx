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

// /artist-edit/:slug/appearance — the artist's own accent color and heading font, a tab of Edit Page
// (docs/specs/artist-plan-spec.md, "Step 3"). Both come from fixed lists, so every choice is
// readable in both themes. Saving needs the artist plan; a choice made before the plan ended is
// kept and comes back with it.

const FONTS = Object.keys(HEADING_FONTS) as HeadingFont[];
const FONT_GROUPS = [...new Set(FONTS.map(key => HEADING_FONTS[key].group))];
const COLORS = Object.keys(ACCENT_COLORS) as AccentColor[];

export function PageAppearancePage() {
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
      if (slug) navigate(`/login?next=${encodeURIComponent(`/artist-edit/${encodeURIComponent(slug)}/appearance`)}`, { replace: true });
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
        if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'PageAppearancePage.load', slug } });
        setLoadError(planErrorText(err, "Couldn't load your page's appearance. Try refreshing."));
      });
    return () => { cancelled = true; };
  }, [authLoading, session, slug, navigate]);

  if (!slug) return null;
  if (loadError) return <p className="text-sm text-error">{loadError}</p>;
  if (!saved || !picked || !session) return <TabSkeleton label="Loading your page's appearance" />;

  if (!onPlan) {
    return (
      <div className="space-y-4">
        <PlanRequired slug={slug}>
          With the artist plan, you can pick an accent color and a heading font for your page and your release pages.
        </PlanRequired>
        {(saved.accentColor || saved.headingFont) && (
          <p className="text-sm text-text-muted">The appearance you picked before is saved, and comes back with the plan.</p>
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
      if (!(err instanceof ArtistPlanApiError)) Sentry.captureException(err, { extra: { context: 'PageAppearancePage.save', slug } });
      setError(planErrorText(err, "Couldn't save your page's appearance."));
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

      <Preview artistName={artistName ?? ''} />

      <fieldset>
        <legend className="text-sm font-medium text-text-primary mb-2">
          Accent color:{' '}
          <span className="font-normal text-text-secondary">
            {picked.accentColor ? ACCENT_COLORS[picked.accentColor].name : 'Unstream default'}
          </span>
        </legend>
        <div className="flex flex-wrap gap-1">
          <Swatch
            name="Unstream default"
            color="var(--color-accent-primary)"
            checked={picked.accentColor === null}
            onPick={() => pick({ accentColor: null })}
          />
          {COLORS.map(key => (
            <Swatch
              key={key}
              name={ACCENT_COLORS[key].name}
              color={ACCENT_COLORS[key][prefersLight ? 'light' : 'dark']}
              checked={picked.accentColor === key}
              onPick={() => pick({ accentColor: key })}
            />
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-medium text-text-primary mb-2">Heading font</legend>
        <FontChoice checked={picked.headingFont === null} onPick={() => pick({ headingFont: null })}>
          <span className="font-display text-xl font-bold">Unstream default</span>
        </FontChoice>
        {FONT_GROUPS.map(group => (
          <div key={group} role="group" aria-label={group}>
            <p className="text-xs text-text-muted mb-2">{group}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {FONTS.filter(key => HEADING_FONTS[key].group === group).map(key => (
                <FontChoice key={key} checked={picked.headingFont === key} onPick={() => pick({ headingFont: key })}>
                  <span className="min-w-0 break-words" style={{ fontFamily: headingFontFamily(key), fontSynthesis: 'none' }}>
                    {HEADING_FONTS[key].name}
                  </span>
                </FontChoice>
              ))}
            </div>
          </div>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary min-h-11" disabled={saving || unchanged}>
          {saving ? 'Saving…' : 'Save appearance'}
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

/** A color as a dot to tap. Its name is the radio's label, a tooltip, and in the legend once picked. */
function Swatch({ name, color, checked, onPick }: { name: string; color: string; checked: boolean; onPick: () => void }) {
  return (
    <label
      title={name}
      className={`flex items-center justify-center w-11 h-11 rounded-full border-2 cursor-pointer transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-primary ${
        checked ? 'border-text-primary' : 'border-transparent hover:border-border-hover'
      }`}
    >
      <input type="radio" name="accent" checked={checked} onChange={onPick} className="sr-only" />
      <span className="sr-only">{name}</span>
      <span aria-hidden="true" className="w-7 h-7 rounded-full" style={{ backgroundColor: color }} />
    </label>
  );
}

function FontChoice({ checked, onPick, children }: { checked: boolean; onPick: () => void; children: ReactNode }) {
  return (
    <label
      className={`flex items-center min-h-11 px-3 py-2 rounded-lg border-2 bg-bg-secondary text-sm text-text-primary cursor-pointer transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-primary ${
        checked ? 'border-text-primary' : 'border-border hover:border-border-hover'
      }`}
    >
      <input type="radio" name="font" checked={checked} onChange={onPick} className="sr-only" />
      {children}
    </label>
  );
}

/**
 * What the choice does: the name, the badge, the button and a link as the real pages draw them. Stays
 * in view under the site header, since the lists below it run longer than a screen.
 */
function Preview({ artistName }: { artistName: string }) {
  return (
    <div className="sticky top-18 sm:top-15 z-10 bg-bg-primary py-2">
      <p id="appearance-preview" className="text-sm font-medium text-text-primary mb-2">Preview</p>
      <div role="img" aria-labelledby="appearance-preview" className={`${PAGE_STYLE_CLASS} rounded-lg border border-border bg-bg-primary p-4 space-y-3`}>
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
