import { matchPath } from 'react-router-dom';
import { PAGES, pageTitle, type PageMeta } from './seo';

// The title and description each route starts with, from the one table in seo.ts. Many pages never
// set document.title, which left a screen reader announcing the previous page's title after a
// navigation. RouteOrientation applies these when the path changes; a page that knows better (an
// artist's name once loaded, a search query) still sets its own afterwards and wins, because page
// effects run after RouteOrientation's.

function pageForPath(pathname: string): PageMeta | null {
  return PAGES.find(page => matchPath({ path: page.path, end: true }, pathname)) ?? null;
}

/** The starting title for a path, or null for `/` (App titles itself) and unknown paths. */
export function titleForPath(pathname: string): string | null {
  const page = pageForPath(pathname);
  return page ? pageTitle(page.name) : null;
}

/** The page's own description, or null when it uses the site default. */
export function descriptionForPath(pathname: string): string | null {
  return pageForPath(pathname)?.description ?? null;
}
