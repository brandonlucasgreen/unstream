import { lazy, Suspense, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { prefetchTipPage } from '../services/tips';

// Loaded on the first press: the sheet carries the tip form, and the form the whole FAQ (its link
// anchor is read from it), none of which a fan who never tips needs in the entry chunk.
const TipSheet = lazy(() => import('./TipSheet').then((module) => ({ default: module.TipSheet })));

// The Tip button (docs/specs/artist-patronage-spec.md §3.1), shown only for an artist taking tips.
// It opens the tip window over the current page. It's still a real link to /tip/{slug}, so opening it
// in a new tab, or copying it, gives the full tip page.

/** A link to an artist's tip page that opens the tip window instead on a plain click. */
export function TipLink({ slug, artistName, goalId, className, children }: {
  slug: string;
  artistName: string;
  goalId?: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const href = goalId ? `/tip/${slug}?goal=${encodeURIComponent(goalId)}` : `/tip/${slug}`;

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation();
    // Cmd/Ctrl/Shift-click and middle-click keep their usual meaning: a new tab or window.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setOpen(true);
  };

  // The sheet waits on a ~0.5s function call before the form shows. Starting that call while the
  // fan is still aiming at the button (or tabbing to it) hides the wait; the sheet joins the
  // in-flight request. No hover on touch screens — there it just loads as before.
  const warm = () => {
    prefetchTipPage(slug);
    // The chunk too, so the press doesn't wait on it. A failure here is retried by the lazy import
    // on the press, which reports it; nothing to do about it twice.
    import('./TipSheet').catch(() => {});
  };

  return (
    <>
      <Link to={href} onClick={onClick} onMouseEnter={warm} onFocus={warm} className={className}>
        {children}
      </Link>
      {open && (
        <Suspense fallback={null}>
          <TipSheet slug={slug} artistName={artistName} goalId={goalId} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

export function TipButton({ slug, artistName }: { slug: string; artistName: string }) {
  return (
    <TipLink
      slug={slug}
      artistName={artistName}
      className="inline-flex items-center gap-1.5 min-h-11 px-3 py-2 rounded-lg border border-accent-primary bg-accent-primary text-accent-foreground text-sm hover:bg-accent-primary/90 transition-colors"
    >
      <span aria-hidden="true">♥</span>
      Tip {artistName}
    </TipLink>
  );
}
