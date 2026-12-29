import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ACCENT_COLORS,
  BACKGROUND_COLORS,
  PAGE_STYLE_CLASS,
  pageStyleCss,
  pageSurface,
  type AccentColor,
  type BackgroundColor,
  type PageStyle,
} from '../../../../api/shared/page-style';
import { usePrefersLightTheme } from '../hooks/usePrefersLightTheme';
import { PlanRequired } from './PlanRequired';

// Edit Page's colors, part of the artist plan: they show on the artist's own domain and never on
// unstream.stream (docs/specs/artist-plan-spec.md, "Step 3"). Edit Page renders this only while the
// plan is open to the account. It only reports a change; the page's own Save button sends it.

const ACCENTS = Object.keys(ACCENT_COLORS) as AccentColor[];
const BACKGROUNDS = Object.keys(BACKGROUND_COLORS) as BackgroundColor[];

export function PageColorsField({ slug, artistName, onPlan, domain, style, onChange }: {
  slug: string;
  artistName: string;
  onPlan: boolean;
  domain: string | null;
  style: PageStyle;
  onChange: (style: PageStyle) => void;
}) {
  const prefersLight = usePrefersLightTheme();
  const { accentColor, backgroundColor } = style;
  // Each accent has a value for dark pages and one for light; show the one this background gets.
  const theme = pageSurface(style)?.theme ?? (prefersLight ? 'light' : 'dark');

  return (
    <section className="space-y-4" aria-labelledby="page-colors-heading">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h2 id="page-colors-heading" className="text-sm font-medium">Page colors</h2>
          <span className="text-xs text-link border border-border rounded-full px-2">Premium</span>
        </div>
        {onPlan && (
          <p className="text-xs text-text-muted">
            {domain ? <>For your page and releases on {domain}. </> : (
              <>
                These show on your own domain, so{' '}
                <Link to={`/artist-edit/${encodeURIComponent(slug)}/domain`} className="text-link underline">connect one</Link> to use them.{' '}
              </>
            )}
            Your page on unstream.stream keeps Unstream’s colors.
          </p>
        )}
      </div>

      {!onPlan ? (
        <PlanRequired slug={slug}>
          With the artist plan, your page and releases can wear your own colors on your own domain.
        </PlanRequired>
      ) : (
        <>
          <Swatches
            group="background"
            label="Background"
            picked={backgroundColor ? BACKGROUND_COLORS[backgroundColor].name : 'Follows light or dark mode'}
          >
            <Swatch
              group="background"
              name="Follows light or dark mode"
              fill="linear-gradient(135deg, #fafafa 50%, #121212 50%)"
              checked={backgroundColor === null}
              onPick={() => onChange({ ...style, backgroundColor: null })}
            />
            {BACKGROUNDS.map(key => (
              <Swatch
                key={key}
                group="background"
                name={BACKGROUND_COLORS[key].name}
                fill={BACKGROUND_COLORS[key].color}
                checked={backgroundColor === key}
                onPick={() => onChange({ ...style, backgroundColor: key })}
              />
            ))}
          </Swatches>

          <Swatches
            group="accent"
            label="Buttons and links"
            picked={accentColor ? ACCENT_COLORS[accentColor].name : 'Unstream orange'}
          >
            <Swatch
              group="accent"
              name="Unstream orange"
              fill="var(--color-accent-primary)"
              checked={accentColor === null}
              onPick={() => onChange({ ...style, accentColor: null })}
            />
            {ACCENTS.map(key => (
              <Swatch
                key={key}
                group="accent"
                name={ACCENT_COLORS[key].name}
                fill={ACCENT_COLORS[key][theme]}
                checked={accentColor === key}
                onPick={() => onChange({ ...style, accentColor: key })}
              />
            ))}
          </Swatches>

          <style>{pageStyleCss(style)}</style>
          <div
            role="img"
            aria-label="Preview of your page in these colors"
            className={`${PAGE_STYLE_CLASS} rounded-lg border border-border p-4 space-y-3`}
          >
            <p className="font-display text-2xl font-bold text-text-primary">{artistName}</p>
            <p className="rounded-lg bg-bg-secondary border border-border p-3">
              <span className="block text-sm font-medium text-text-primary">Your latest release</span>
              <span className="block text-xs text-text-muted">Out now · from $8</span>
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center min-h-11 px-3 rounded-lg bg-accent-primary text-accent-foreground text-sm">Tip {artistName}</span>
              <span className="text-sm font-semibold text-link">Buy on Bandcamp →</span>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Swatches({ group, label, picked, children }: { group: string; label: string; picked: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-2" aria-labelledby={`${group}-legend`}>
      <legend id={`${group}-legend`} className="text-sm text-text-primary">
        {label}: <span className="text-text-secondary">{picked}</span>
      </legend>
      <div className="flex flex-wrap gap-1">{children}</div>
    </fieldset>
  );
}

/** A color as a dot to tap. Its name is the radio's label, a tooltip, and in the legend once picked. */
function Swatch({ group, name, fill, checked, onPick }: { group: string; name: string; fill: string; checked: boolean; onPick: () => void }) {
  return (
    <label
      title={name}
      className={`flex items-center justify-center w-11 h-11 rounded-full border-2 cursor-pointer transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-primary ${
        checked ? 'border-text-primary' : 'border-transparent hover:border-border-hover'
      }`}
    >
      <input type="radio" name={group} checked={checked} onChange={onPick} className="sr-only" />
      <span className="sr-only">{name}</span>
      {/* The outline keeps a swatch visible when it matches the page behind it. */}
      <span aria-hidden="true" className="w-7 h-7 rounded-full border border-border-hover" style={{ background: fill }} />
    </label>
  );
}
