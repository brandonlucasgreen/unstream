import { useRef, useState, type ChangeEvent } from 'react';
import { ACCENT_COLORS, PAGE_STYLE_CLASS, type AccentColor, type PageLogo } from '../../../../api/shared/page-style';
import { usePrefersLightTheme } from '../hooks/usePrefersLightTheme';
import { prepareLogo } from '../services/logoImage';
import { ArtistLogo } from './ArtistLogo';
import { ArtistStyle } from './ArtistStyle';

// The two fields of Edit Page that come with the artist plan: a logo in place of the artist's name,
// and an accent color (docs/specs/artist-plan-spec.md, "Step 3"). Both only report a change; the
// page's own Save button sends it.

const COLORS = Object.keys(ACCENT_COLORS) as AccentColor[];

export function LogoField({ logo, artistName, onChange }: {
  logo: PageLogo | null;
  artistName: string;
  onChange: (logo: PageLogo | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // So choosing the same file again still counts as a change.
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      onChange(await prepareLogo(file));
    } catch {
      setError(`Couldn’t read ${file.name}. Use a PNG, JPEG or WebP.`);
    }
  };

  return (
    <section className="space-y-3" aria-labelledby="logo-heading">
      <h2 id="logo-heading" className="text-sm font-medium">Logo</h2>
      <p className="text-xs text-text-muted">
        Shows in place of your name at the top of your artist page. A PNG with a transparent background works best.
      </p>
      {logo && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {/* Fans see whichever their device uses, and a one-color logo can vanish on one of them. */}
            {([['dark', 'bg-black'], ['light', 'bg-white']] as const).map(([theme, background]) => (
              <figure key={theme}>
                <div className={`flex items-center justify-center min-h-36 p-4 rounded-lg border border-border ${background}`}>
                  <ArtistLogo logo={logo} name={artistName} />
                </div>
                <figcaption className="mt-1 text-xs text-text-muted">In {theme} mode</figcaption>
              </figure>
            ))}
          </div>
          <p className="text-xs text-text-muted">Check it’s readable on both: fans see the one their device uses.</p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={choose}
          className="hidden"
          aria-label="Logo file"
        />
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => input.current?.click()}>
          {logo ? 'Replace logo' : 'Upload logo'}
        </button>
        {logo && (
          <button type="button" className="text-xs text-error hover:underline" onClick={() => { setError(null); onChange(null); }}>
            Remove logo
          </button>
        )}
      </div>
      {error && <p className="text-xs text-error" role="alert">{error}</p>}
    </section>
  );
}

export function AccentColorField({ color, artistName, onChange }: {
  color: AccentColor | null;
  artistName: string;
  onChange: (color: AccentColor | null) => void;
}) {
  const prefersLight = usePrefersLightTheme();
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">
        Accent color:{' '}
        <span className="font-normal text-text-secondary">{color ? ACCENT_COLORS[color].name : 'Unstream default'}</span>
      </legend>
      <p className="text-xs text-text-muted">For the buttons and links on your artist page and release pages.</p>
      <div className="flex flex-wrap gap-1">
        <Swatch
          name="Unstream default"
          color="var(--color-accent-primary)"
          checked={color === null}
          onPick={() => onChange(null)}
        />
        {COLORS.map(key => (
          <Swatch
            key={key}
            name={ACCENT_COLORS[key].name}
            color={ACCENT_COLORS[key][prefersLight ? 'light' : 'dark']}
            checked={color === key}
            onPick={() => onChange(key)}
          />
        ))}
      </div>
      <ArtistStyle style={{ accentColor: color }} />
      <div role="img" aria-label="Preview of a button and a link in this color" className={`${PAGE_STYLE_CLASS} flex flex-wrap items-center gap-4`}>
        <span className="inline-flex items-center min-h-11 px-3 rounded-lg bg-accent-primary text-accent-foreground text-sm">Tip {artistName}</span>
        <span className="text-sm font-semibold text-link">Buy on Bandcamp →</span>
      </div>
    </fieldset>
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
