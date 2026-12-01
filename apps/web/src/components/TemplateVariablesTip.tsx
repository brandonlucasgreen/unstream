import type { TemplateVariable, TemplateVars } from '../../../../api/shared/autopost-templates';

// The facts Promote's posts can use, listed where the artist writes them: on the Autopost tab's
// "What to say" and in the campaign editor (Brandon, 2026-12-01). One list for both, since both
// write in the same template language (api/shared/autopost-templates.ts). Each row shows what the
// variable would say for the artist's newest release (or the campaign's), so it reads as an
// example rather than a definition.

const ROWS: { variable: TemplateVariable; says: string }[] = [
  { variable: 'title', says: 'The release’s title' },
  { variable: 'type', says: 'What it is: album, EP or single' },
  { variable: 'date', says: 'When it comes out, or came out' },
  { variable: 'year', says: 'The year it came out' },
  { variable: 'age', says: 'How long ago it came out, like “five years ago”' },
  { variable: 'where', says: 'Where to buy it, the platforms that pay you most first' },
  { variable: 'price', says: 'What it costs, like “from $8”' },
  { variable: 'link', says: 'Its page on Unstream; “link in bio” on Instagram and TikTok' },
  { variable: 'name', says: 'Your artist name' },
  { variable: 'note', says: 'Your line about the release, written on Manage Releases' },
  { variable: 'credit', says: 'Who made the post’s image, from its credit' },
];

export function TemplateVariablesTip({ example, imageCredits, supportPosts = false }: {
  /** What each fact says for one release, shown beside it; null when there's no release to show. */
  example: TemplateVars | null;
  /** Whether {credit} is offered: the `imageCredits` flag, answered by the server. */
  imageCredits: boolean;
  /** Autopost's "Ways to support you" posts, which aren't about a release, can use fewer. */
  supportPosts?: boolean;
}) {
  const rows = ROWS.filter(row => imageCredits || row.variable !== 'credit');
  return (
    <details open className="rounded-lg border border-border bg-bg-secondary/40 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium text-text-primary">Facts your posts can use</summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {rows.map(({ variable, says }) => {
          const value = example?.[variable];
          return (
            <div key={variable} className="contents">
              <dt><code className="text-text-primary">{`{${variable}}`}</code></dt>
              <dd className="min-w-0 text-text-secondary">
                {says}
                {value && <span className="block truncate text-text-muted" title={value}>Now: {value}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="mt-2 text-text-muted">
        Put anything that might be missing in square brackets, and it’s left out when it is:{' '}
        <code>{'{title}[, from {year}]'}</code> works for a release with no date.
        {imageCredits && <> <code>{'{credit}'}</code> always goes in brackets, since most images have no credit.</>}
      </p>
      {supportPosts && (
        <p className="mt-1 text-text-muted">
          “Ways to support you” posts aren’t about a release, so they can use only <code>{'{name}'}</code> and{' '}
          <code>{'{link}'}</code>{imageCredits && <> and <code>{'{credit}'}</code></>}.
        </p>
      )}
    </details>
  );
}
