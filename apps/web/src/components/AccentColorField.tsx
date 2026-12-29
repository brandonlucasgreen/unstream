import { ACCENT_COLORS, PAGE_STYLE_CLASS, type AccentColor } from '../../../../api/shared/page-style';
import { usePrefersLightTheme } from '../hooks/usePrefersLightTheme';
import { ArtistStyle } from './ArtistStyle';

// Edit Page's accent color, free for every artist (docs/specs/artist-plan-spec.md, "Step 3"). It only reports a change; the page's own Save button sends it.

const COLORS = Object.keys(ACCENT_COLORS) as AccentColor[];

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
