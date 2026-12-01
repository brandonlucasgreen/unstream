import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';
import { CollectionGrid } from '../components/CollectionGrid';
import { PageSkeleton } from '../components/PageSkeleton';
import { ArtistRowsSkeleton } from '../components/LoadingSkeletons';
import { Skeleton } from '../components/Skeleton';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { pageTitle } from '../data/seo';

interface SavedArtistPublic {
  slug: string;
  name: string;
  image_url: string | null;
  supported: boolean;
}

interface CollectionItemPublic {
  id: string;
  title: string;
  artist_name: string;
  art_url: string | null;
  acquired_at: string | null;
  url: string | null;
  artist_url: string | null;
}

interface PublicSharingData {
  owner_display_name: string;
  owner_location: string | null;
  saved_artists: SavedArtistPublic[];
  collection?: CollectionItemPublic[];
}

export function PublicSavedArtistsPage() {
  const { handle } = useParams<{ handle: string }>();
  const [data, setData] = useState<PublicSharingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  // A network error or 5xx, kept apart from a 404: "private or doesn't exist" after an outage
  // tells a visitor the list is gone. `attempt` drives Retry.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!handle) return;
    setLoading(true);
    setNotFound(false);
    setLoadFailed(false);
    fetch(`/api/public/saved-artists/${encodeURIComponent(handle)}`)
      .then(res => {
        if (res.status === 404) {
          setNotFound(true);
          return null;
        }
        if (!res.ok) throw new Error(`Failed to load (${res.status})`);
        return res.json();
      })
      .then(d => {
        if (d) setData(d);
      })
      .catch(err => {
        Sentry.captureException(err, { extra: { context: 'publicSavedArtists.fetch', handle } });
        setLoadFailed(true);
      })
      .finally(() => setLoading(false));
  }, [handle, attempt]);

  // The route's generic "Collection" title, made specific once the owner is known.
  useEffect(() => {
    if (data?.owner_display_name) document.title = pageTitle(`${data.owner_display_name}'s collection`);
  }, [data?.owner_display_name]);

  const handleCopy = async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
      const textarea = document.createElement('textarea');
      textarea.value = url;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (loading) {
    return (
      <PageSkeleton label="Loading saved artists">
        <div className="flex flex-col items-center mb-8">
          <Skeleton className="h-7 w-64 mb-3" />
          <Skeleton className="h-9 w-36 rounded-lg" />
        </div>
        <ArtistRowsSkeleton count={6} />
      </PageSkeleton>
    );
  }

  if (loadFailed) {
    return (
      <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">
        <Header />
        <main className="flex-1 p-6">
          <div className="max-w-2xl mx-auto">
            <LoadErrorCard title="We couldn't load this collection" onRetry={() => setAttempt(n => n + 1)} />
          </div>
        </main>
        <Footer />
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">
        <Header />
        <main className="flex-1 p-6">
          <div className="max-w-2xl mx-auto text-center py-16">
            <h1 className="text-2xl font-bold mb-4">Not found</h1>
            <p className="text-text-muted mb-6">
              This saved artists list is either private or doesn't exist.
            </p>
            <Link
              to="/"
              className="inline-block px-4 py-2 rounded-lg bg-accent-primary text-accent-foreground text-sm font-medium hover:bg-accent-primary/90 transition-colors"
            >
              Back to Unstream
            </Link>
          </div>
        </main>
        <Footer />
      </div>
    );
  }

  const collection = data.collection ?? [];
  const supportedCount = data.saved_artists.filter(a => a.supported).length;
  const countParts: string[] = [];
  if (collection.length > 0) {
    countParts.push(`${collection.length} release${collection.length === 1 ? '' : 's'} collected`);
  }
  if (supportedCount > 0) {
    countParts.push(`${supportedCount} artist${supportedCount === 1 ? '' : 's'} supported`);
  }

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">
      <Header />
      <main className="flex-1 p-6">
        <div className="max-w-2xl mx-auto">
          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold">{data.owner_display_name}'s collection</h1>
            {data.owner_location && (
              <p className="text-text-primary text-sm mt-2">{data.owner_location}</p>
            )}
            {countParts.length > 0 && (
              <p className="text-text-muted text-sm mt-2">{countParts.join(' · ')}</p>
            )}
            <button
              onClick={handleCopy}
              className={`mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-colors ${
                copied
                  ? 'border-green-500/30 text-success'
                  : 'border-border text-text-muted hover:text-text-primary hover:border-border-hover'
              }`}
            >
              <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
              {copied ? 'Copied!' : 'Copy URL'}
            </button>
          </div>

          {/* The collection — evidence, not intent. Album art is what makes the page
              worth screenshotting; omitted entirely when empty. */}
          {collection.length > 0 && (
            <section className="mb-10">
              <CollectionGrid
                items={collection.map(item => ({
                  key: item.id,
                  title: item.title,
                  artistName: item.artist_name,
                  artUrl: item.art_url,
                  acquiredAt: item.acquired_at,
                  releaseUrl: item.url,
                  artistUrl: item.artist_url,
                }))}
              />
            </section>
          )}

          {collection.length > 0 && data.saved_artists.length > 0 && (
            <h2 className="text-lg font-semibold mb-4">Artists</h2>
          )}

          {data.saved_artists.length === 0 && collection.length === 0 ? (
            <div className="text-center py-12 rounded-lg border border-border border-dashed">
              <p className="text-text-muted">Nothing here yet.</p>
            </div>
          ) : (
            <div className="grid gap-3">
              {data.saved_artists.map(artist => (
                <Link
                  key={artist.slug || artist.name}
                  to={artist.slug ? `/a/${artist.slug}` : `/?q=${encodeURIComponent(artist.name)}`}
                  className="flex items-center gap-4 p-4 rounded-lg bg-bg-secondary border border-border hover:border-border-hover transition-colors"
                >
                  <div className="w-14 h-14 rounded-full bg-bg-hover flex items-center justify-center text-text-muted text-xl flex-shrink-0 overflow-hidden">
                    {artist.image_url ? (
                      <img
                        src={artist.image_url}
                        alt={artist.name}
                        className="w-full h-full object-cover rounded-full"
                        onError={(e) => { const el = e.target as HTMLImageElement; el.style.display = 'none'; el.parentElement?.querySelector('.fallback')?.classList.remove('hidden'); }}
                      />
                    ) : null}
                    <span className={artist.image_url ? 'hidden fallback' : ''}>
                      {artist.name.charAt(0).toUpperCase()}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate">{artist.name}</p>
                    {artist.supported && (
                      <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-xs font-medium bg-accent-secondary/15 text-accent-secondary">
                        <svg width="10" height="10" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                        Supported
                      </span>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </main>
      <Footer />
    </div>
  );
}