import { useMemo } from 'react';
import {
  AUTOPOST_KINDS,
  CREDIT_LINE,
  DEFAULT_TEMPLATES,
  releaseTemplateVars,
  renderTemplate,
  supportTemplateVars,
  templateProblems,
  usesCredit,
  withCredit,
  withoutCreditLine,
  type AutopostKind,
  type TemplateRelease,
} from '../../../../api/shared/autopost-templates';
import { KIND_COPY } from './PromoteTemplatesEditorUtils';

// "What to say" on the Promote page: each kind of post, switched on or off, with its variants in
// editable boxes and a live preview against the artist's newest release. The template language is
// the shared one (api/shared/autopost-templates.ts), so the preview is exactly what the sweep posts.
// A template without {credit} gets a one-click way to add it (2026-12-01): Unstream's own wording
// has it, but templates an artist wrote before it existed don't. All of that only for an account
// the `imageCredits` flag lets in: otherwise Unstream's wording is shown without its credit line,
// which prints nothing for them anyway.

/** Unstream's wording for a kind, with its credit line only for an account that has credits. */
function defaultsFor(kind: AutopostKind, credits: boolean): string[] {
  return credits ? DEFAULT_TEMPLATES[kind] : DEFAULT_TEMPLATES[kind].map(withoutCreditLine);
}

const MAX_VARIANTS = 5;

/** The variants a kind shows: the artist's own, or Unstream's until they edit them. */
function variantsShown(kind: AutopostKind, templates: Partial<Record<AutopostKind, string[]>>, credits: boolean): string[] {
  return templates[kind] ?? defaultsFor(kind, credits);
}

export function PromoteTemplatesEditor({ templates, kindsOff, previewRelease, previewCredits, imageCredits = false, artist, takesTips, onChange, problems }: {
  /** Only kinds the artist has edited; the rest show Unstream's wording. */
  templates: Partial<Record<AutopostKind, string[]>>;
  kindsOff: AutopostKind[];
  previewRelease: TemplateRelease | null;
  /**
   * The credits the preview fills {credit} with: the newest release's cover for release posts,
   * the artist's photo for support posts. Absent from a page loaded before they existed.
   */
  previewCredits?: { cover: string | null; photo: string | null } | null;
  /** Whether this account has image credits (the `imageCredits` flag, answered by the server). */
  imageCredits?: boolean;
  artist: { name: string; slug: string };
  takesTips: boolean;
  onChange: (next: { templates: Partial<Record<AutopostKind, string[]>>; kindsOff: AutopostKind[] }) => void;
  /** What the server refused, per kind. */
  problems?: Record<string, string[]>;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const releaseVars = useMemo(
    () => (previewRelease
      ? withCredit(releaseTemplateVars(previewRelease, artist, { postDate: today, instagram: false }), previewCredits?.cover)
      : null),
    [previewRelease, previewCredits?.cover, artist, today],
  );
  const supportVars = useMemo(
    () => withCredit(supportTemplateVars(artist, { takesTips, instagram: false }), previewCredits?.photo),
    [artist, takesTips, previewCredits?.photo],
  );

  const setVariants = (kind: AutopostKind, variants: string[]) => {
    const next = { ...templates };
    // Back to exactly Unstream's wording means "use the defaults", which keeps getting improvements.
    if (variants.join('\n') === defaultsFor(kind, imageCredits).join('\n')) delete next[kind];
    else next[kind] = variants;
    onChange({ templates: next, kindsOff });
  };
  const setOn = (kind: AutopostKind, on: boolean) =>
    onChange({ templates, kindsOff: on ? kindsOff.filter(k => k !== kind) : [...kindsOff, kind] });

  // The artist's own templates that don't print the image's credit: Unstream's wording does, but
  // templates written before credits existed don't, and adding it is their choice to make.
  const withoutCredit = (variant: string) => Boolean(variant.trim()) && !usesCredit(variant);
  const ownWithoutCredit = AUTOPOST_KINDS.filter(kind => templates[kind]?.some(withoutCredit));
  const creditAll = () => {
    const next = { ...templates };
    for (const kind of ownWithoutCredit) next[kind] = templates[kind]!.map(v => (withoutCredit(v) ? v.trimEnd() + CREDIT_LINE : v));
    onChange({ templates: next, kindsOff });
  };
  /** Where the credit a kind's preview would carry is set, when it has none yet. */
  const creditSource = (kind: AutopostKind) => kind === 'support'
    ? 'your photo on the Edit page, or an image in the Asset library'
    : 'the release on Manage Releases';
  const sampleCredit = (kind: AutopostKind) => (kind === 'support' ? previewCredits?.photo : previewCredits?.cover) ?? null;

  return (
    <div className="space-y-5">
      <p className="text-xs text-text-muted">
        Facts in curly brackets are filled in for each post: <code>{'{title}'}</code>, <code>{'{type}'}</code>, <code>{'{date}'}</code>,{' '}
        <code>{'{year}'}</code>, <code>{'{age}'}</code>, <code>{'{where}'}</code>, <code>{'{price}'}</code>, <code>{'{link}'}</code>,{' '}
        <code>{'{name}'}</code>{imageCredits ? (
          <>, <code>{'{note}'}</code> and <code>{'{credit}'}</code>, the credit of the image the post goes out with.</>
        ) : (
          <> and <code>{'{note}'}</code>.</>
        )} Anything in square brackets is left out when a fact inside it is missing, so{' '}
        <code>{'{title}[, from {year}]'}</code> works for undated releases too{imageCredits ? (
          <>, and <code>{'[{credit}]'}</code> prints nothing for an image with no credit.</>
        ) : '.'}
      </p>
      {imageCredits && ownWithoutCredit.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-bg-secondary/40 px-3 py-2 text-xs">
          <span className="text-text-secondary">
            Your own wording for {ownWithoutCredit.map(k => KIND_COPY[k].label).join(', ')} doesn’t credit whoever made the image.
          </span>
          <button type="button" onClick={creditAll} className="text-link hover:underline">
            Add the credit line to them
          </button>
        </div>
      )}
      {AUTOPOST_KINDS.map(kind => {
        const on = !kindsOff.includes(kind);
        const variants = variantsShown(kind, templates, imageCredits);
        const vars = kind === 'support' ? supportVars : releaseVars;
        const edited = Boolean(templates[kind]);
        return (
          <fieldset key={kind} className="space-y-2 border-t border-border pt-4">
            <legend className="sr-only">{KIND_COPY[kind].label}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={on} onChange={e => setOn(kind, e.target.checked)} className="mt-1" />
              <span>
                <span className="font-medium text-text-primary">{KIND_COPY[kind].label}</span>
                <span className="block text-xs text-text-muted">{KIND_COPY[kind].when}</span>
              </span>
            </label>
            {on && (
              // Folded away until wanted: most artists keep the defaults, and seven kinds of post with
              // every variant open is a wall. Opens by itself when something needs fixing.
              <details className="pl-6" open={Boolean(problems?.[kind]) || variants.some(v => templateProblems(v).length > 0) || undefined}>
                <summary className="cursor-pointer text-xs text-link hover:underline">Edit templates</summary>
                <div className="space-y-2 pt-2">
                  {variants.map((variant, i) => {
                    const found = templateProblems(variant);
                    const preview = vars ? renderTemplate(variant, vars) : null;
                    return (
                      <div key={i} className="space-y-1">
                        <div className="flex gap-2">
                          <textarea
                            value={variant}
                            aria-label={`${KIND_COPY[kind].label}, template ${i + 1}`}
                            // Every line showing, so a credit line below the text isn't hidden; where
                            // the browser supports it, wrapped lines too.
                            rows={Math.max(2, variant.split('\n').length)}
                            onChange={e => setVariants(kind, variants.map((v, j) => (j === i ? e.target.value : v)))}
                            className="flex-1 px-2 py-1 text-sm bg-bg-primary border border-border rounded-lg [field-sizing:content]"
                          />
                          {variants.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setVariants(kind, variants.filter((_, j) => j !== i))}
                              className="self-start text-xs text-text-muted hover:text-text-primary px-1"
                              aria-label={`Remove ${KIND_COPY[kind].label} template ${i + 1}`}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                        {found.length > 0 ? (
                          <p className="text-xs text-error">{found.join(' · ')}</p>
                        ) : vars ? (
                          <p className="text-xs text-text-secondary whitespace-pre-line">
                            {preview ?? 'Can’t be filled for your newest release, so the next template would be used.'}
                          </p>
                        ) : null}
                        {imageCredits && found.length === 0 && usesCredit(variant) && !sampleCredit(kind) && (
                          <p className="text-xs text-text-muted">
                            No credit set yet, so the credit line is left out. Add one on {creditSource(kind)}.
                          </p>
                        )}
                        {imageCredits && withoutCredit(variant) && (
                          <button
                            type="button"
                            onClick={() => setVariants(kind, variants.map((v, j) => (j === i ? v.trimEnd() + CREDIT_LINE : v)))}
                            className="text-xs text-link hover:underline"
                          >
                            Add the credit line
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {problems?.[kind] && <p className="text-xs text-error">{problems[kind].join(' · ')}</p>}
                  <div className="flex gap-3 text-xs">
                    {variants.length < MAX_VARIANTS && (
                      <button type="button" onClick={() => setVariants(kind, [...variants, ''])} className="text-link hover:underline">
                        Add a template
                      </button>
                    )}
                    {edited && (
                      <button type="button" onClick={() => setVariants(kind, defaultsFor(kind, imageCredits))} className="text-link hover:underline">
                        Back to Unstream’s wording
                      </button>
                    )}
                  </div>
                </div>
              </details>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
