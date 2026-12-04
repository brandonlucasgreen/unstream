import { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';

import { Header } from './Header';
import { Footer } from './Footer';
import { Skeleton, SkeletonScreen } from './Skeleton';
import { ArtistRowsSkeleton } from './LoadingSkeletons';
import { LoadErrorCard } from './LoadErrorCard';
import {
  avatarImageUrl,
  filterArtists,
  groupByLetter,
  makeSearchable,
  MATCHES_SHOWN,
  type DirectoryArtist,
} from './ArtistIndexPageUtils';

interface ArtistIndexPageProps {
  title: string;
  subtitle: (count: number) => string;
  fetchUrl: string;
  loadingLabel: string;
  /** Route prefix for an artist's page — '/a' for claimed profiles, '/artist' for pre-generated pages. */
  linkPrefix: string;
  /** Optional line shown under the subtitle (UNS-223: the artist-claim CTA on /artists only). */
  cta?: React.ReactNode;
}

const SEARCH_INPUT_ID = 'artist-index-search';

// Shared by the "Indie Artist Index" (/artists, claimed profiles) and
// "Artists You Know" (/known-artists, pre-generated unclaimed pages) —
// identical fetch/search/render behavior, differing only in copy, data
// source, and which artist-page route the cards link to.
export function ArtistIndexPage({ title, subtitle, fetchUrl, loadingLabel, linkPrefix, cta }: ArtistIndexPageProps) {
  const [artists, setArtists] = useState<DirectoryArtist[]>([]);
  const [loading, setLoading] = useState(true);
  // A load that never succeeded, kept apart from an empty directory: it used to fall through to
  // "0 verified artists", which tells a fan Unstream has nobody. `reloadKey` drives Retry.
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // The search lives in the address (?q=), so a search can be shared and survives Back. Each
  // keystroke replaces the entry rather than adding one, or Back would undo a letter at a time.
  const [searchParams, setSearchParams] = useSearchParams();
  const query = searchParams.get('q') ?? '';
  // The field shows each keystroke at once; the list follows when React has a moment, so typing
  // into a 5,500-artist list never waits on drawing it.
  const listQuery = useDeferredValue(query);
  const searching = listQuery.trim() !== '';
  // Reset to the first MATCHES_SHOWN whenever the search changes.
  const [showAllFor, setShowAllFor] = useState<string | null>(null);

  function updateQuery(value: string) {
    setSearchParams(
      params => {
        if (value) params.set('q', value);
        else params.delete('q');
        return params;
      },
      { replace: true },
    );
  }

  useEffect(() => {
    async function load() {
      setLoading(true);
      setLoadFailed(false);
      let loaded = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(fetchUrl);
          const ctype = res.headers.get('content-type') || '';
          if (res.ok && ctype.includes('application/json')) {
            const data = await res.json();
            setArtists(data.artists || []);
            loaded = true;
            break;
          }
          if (attempt === 0 && res.status >= 500) continue;
        } catch (e) {
          Sentry.captureException(e, { extra: { context: 'artistIndex.fetch', fetchUrl } });
          if (attempt === 0) continue;
        }
        break;
      }
      setLoadFailed(!loaded);
      setLoading(false);
    }
    load();
  }, [fetchUrl, reloadKey]);

  const groups = useMemo(() => groupByLetter(artists), [artists]);
  const searchable = useMemo(() => makeSearchable(artists), [artists]);
  const matches = useMemo(() => (searching ? filterArtists(searchable, listQuery) : []), [searchable, listQuery, searching]);
  const shownMatches = showAllFor === listQuery ? matches : matches.slice(0, MATCHES_SHOWN);

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">

      <Header />

      <main className="flex-1 flex flex-col">
        <div className="pt-8 pb-8 text-center px-6">
          <h1 className="page-title mb-2">{title}</h1>
          {!loading && !loadFailed && (
            <p className="text-text-muted text-sm">
              {subtitle(artists.length)}
            </p>
          )}
          {!loading && cta && (
            <p className="text-sm max-w-xl mx-auto mt-3">
              {cta}
            </p>
          )}
        </div>

        {loading ? (
          <SkeletonScreen label={loadingLabel} className="max-w-3xl mx-auto w-full px-6 pb-12">
            <Skeleton className="h-10 w-full rounded-lg mb-6" />
            <div className="flex flex-wrap gap-1.5 justify-center mb-8">
              {Array.from({ length: 12 }, (_, i) => (
                <Skeleton key={i} className="w-8 h-8 rounded-lg" />
              ))}
            </div>
            <Skeleton className="h-6 w-8 mb-3" />
            <ArtistRowsSkeleton count={8} />
          </SkeletonScreen>
        ) : loadFailed ? (
          <LoadErrorCard title="We couldn't load this list" onRetry={() => setReloadKey(n => n + 1)} />
        ) : artists.length === 0 ? (
          <div className="max-w-3xl mx-auto w-full px-6 pb-12">
            <p className="panel text-sm text-text-secondary">Nobody is listed here yet.</p>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto w-full px-6 pb-12">
            <div role="search" className="mb-6">
              <label htmlFor={SEARCH_INPUT_ID} className="text-sm font-medium text-text-primary mb-1 block">
                Find an artist in this index
              </label>
              <input
                id={SEARCH_INPUT_ID}
                type="search"
                value={query}
                onChange={event => updateQuery(event.target.value)}
                placeholder="e.g. Kid Lightbulbs"
                autoComplete="off"
                spellCheck={false}
                className="field"
              />
              {/* Announced as it changes, so a screen reader hears how many matched. */}
              <p role="status" className="text-xs text-text-muted mt-1 min-h-4">
                {searching && matches.length > 0
                  ? `${matches.length} artist${matches.length !== 1 ? 's' : ''} match${matches.length === 1 ? 'es' : ''}`
                  : ''}
              </p>
            </div>

            {searching ? (
              matches.length > 0 ? (
                <>
                  <div className="grid gap-0.5">
                    {shownMatches.map(artist => <ArtistRow key={artist.slug} artist={artist} linkPrefix={linkPrefix} />)}
                  </div>
                  {shownMatches.length < matches.length && (
                    <button type="button" className="btn btn-secondary w-full mt-4" onClick={() => setShowAllFor(listQuery)}>
                      Show all {matches.length} matches
                    </button>
                  )}
                </>
              ) : (
                <div className="panel space-y-2">
                  <p className="text-sm text-text-primary">
                    No artist in this index matches “{listQuery.trim()}”.
                  </p>
                  <p className="text-sm text-text-secondary">
                    They may still sell their music directly.{' '}
                    <Link to={`/?q=${encodeURIComponent(listQuery.trim())}`} className="text-link hover:underline">
                      Search every platform for “{listQuery.trim()}”
                    </Link>
                  </p>
                </div>
              )
            ) : (
              <>
                {/* Letter navigation */}
                <nav aria-label="Jump to letter" className="mb-8">
                  <div className="flex flex-wrap gap-1.5 justify-center">
                    {groups.map(({ letter }) => (
                      <a
                        key={letter}
                        href={`#letter-${letter}`}
                        className="w-8 h-8 flex items-center justify-center rounded-lg bg-bg-secondary border border-border text-sm font-semibold hover:border-accent-primary transition-colors"
                      >
                        {letter}
                      </a>
                    ))}
                  </div>
                </nav>

                {/* Artist groups */}
                <div className="space-y-8">
                  {groups.map(({ letter, artists: inGroup }) => (
                    // No content-visibility here: it was tried, and the letter bar's jumps landed
                    // thousands of pixels off, because a skipped group's guessed height changes
                    // to its real one as you arrive next to it.
                    <div key={letter} id={`letter-${letter}`} className="scroll-mt-20">
                      <h2 className="text-xl font-bold pb-2 border-b border-border mb-1">{letter}</h2>
                      <div className="grid gap-0.5">
                        {inGroup.map(artist => <ArtistRow key={artist.slug} artist={artist} linkPrefix={linkPrefix} />)}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}

function ArtistRow({ artist, linkPrefix }: { artist: DirectoryArtist; linkPrefix: string }) {
  return (
    // React Router <Link>: SPA-internal navigation keeps the back button working on Safari 26
    // (UNS-99).
    <Link
      to={`${linkPrefix}/${artist.slug}`}
      className="flex items-center gap-3 px-3.5 py-2.5 rounded-lg hover:bg-bg-secondary border border-transparent hover:border-border transition-colors"
    >
      <ArtistAvatar artist={artist} />
      <span className="text-sm font-medium min-w-0 break-words">{artist.name}</span>
      <svg aria-hidden="true" className="ml-auto flex-shrink-0 w-3.5 h-3.5 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
      </svg>
    </Link>
  );
}

/**
 * The artist's photo, fetched only as it nears the screen (`loading="lazy"`) and at the size it's
 * drawn, with their initial in its place when there is no photo or it fails to load. The fixed
 * width and height keep rows from jumping as photos arrive.
 */
function ArtistAvatar({ artist }: { artist: DirectoryArtist }) {
  const [failed, setFailed] = useState(false);
  const showPhoto = artist.imageUrl && !failed;
  return (
    <div className="w-9 h-9 rounded-full bg-bg-secondary flex-shrink-0 flex items-center justify-center font-semibold text-sm text-text-muted overflow-hidden">
      {showPhoto ? (
        <img
          src={avatarImageUrl(artist.imageUrl!)}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover rounded-full"
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden="true">{artist.name[0]?.toUpperCase() || '?'}</span>
      )}
    </div>
  );
}
