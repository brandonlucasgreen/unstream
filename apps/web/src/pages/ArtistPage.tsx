import { useState, useEffect, lazy, Suspense } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';
import { LoadingProfile } from '../components/LoadingProfile';
import { NotFoundCard } from '../components/NotFoundCard';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { RichArtistProfile } from '../components/RichArtistProfile';
import { UnclaimedQuietCard } from '../components/UnclaimedQuietCard';
import { AdminCatalogButton } from '../components/AdminCatalogButton';
import { ArtistStyle } from '../components/ArtistStyle';
import { FanListSignup } from '../components/FanListSignup';
import { analytics } from '../services/analytics';
import { useAuth } from '../contexts/AuthContext';
import type { ArtistPagePayload } from '../types/artist-page';
import { pageTitle } from '../data/seo';
import { PAGE_STYLE_CLASS } from '../../../../api/shared/page-style';
import { customDomainSlug, showSiteBranding } from '../customDomain';

// Opens only when a signed-out visitor presses Save; this page is in the entry chunk.
const LoginInterstitial = lazy(() =>
  import('../components/LoginInterstitial').then((module) => ({ default: module.LoginInterstitial })),
);

export function ArtistPage() {
  // On an artist's custom domain the page is at `/`, with no slug in the path (customDomain.ts).
  const params = useParams<{ slug: string }>();
  const slug = params.slug ?? customDomainSlug() ?? undefined;
  const [searchParams, setSearchParams] = useSearchParams();
  // `?claimed` arrives from the claim-approved emails and opens the "put it in your bio" card.
  // Read once, then dropped from the address bar, so an artist who copies the page's address from
  // there pastes the clean link into their bio rather than one that shows every fan the card.
  const [justClaimed] = useState(() => searchParams.has('claimed'));
  useEffect(() => {
    if (!searchParams.has('claimed')) return;
    setSearchParams(params => {
      params.delete('claimed');
      return params;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  const [payload, setPayload] = useState<ArtistPagePayload | null>(null);
  const [notFound, setNotFound] = useState(false);
  // A failed request (network, 5xx), kept apart from a confirmed 404: "we couldn't find that
  // artist" after an outage tells a fan the artist isn't here. Bumping `attempt` retries.
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [showLoginInterstitial, setShowLoginInterstitial] = useState(false);

  const { session, isArtistSaved, saveArtist, removeSavedArtist, loadSavedArtists } = useAuth();

  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    loadSavedArtists(controller.signal);
    return () => controller.abort();
  }, [session]);

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    setIsLoading(true);
    setNotFound(false);
    setLoadFailed(false);
    setPayload(null);
    fetch(`/api/artist-page?slug=${encodeURIComponent(slug)}`)
      .then(r => r.ok ? r.json() : r.status === 404 ? null : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then((data: ArtistPagePayload | null) => {
        if (cancelled) return;
        if (data === null) setNotFound(true);
        else setPayload(data);
      })
      // Transport-level fetch failures are the fan's connection dropping mid-request; the
      // retry card already handles them, so they are info-level with a stable fingerprint,
      // never error spam (WEB-33, WEB-2Y pattern). The browser engines reject `fetch()` with
      // exactly one of these messages — Chrome ("Failed to fetch"), Safari ("Load failed"),
      // Firefox ("NetworkError when attempting to fetch resource.") — and a JSON parse or
      // HTTP-status failure in this chain never carries them, so an exact match cannot
      // mistake a real bug down to info (review comment on #887).
      .catch(err => {
        if (cancelled) return;
        const transportMessages = [
          'Failed to fetch',
          'Load failed',
          'NetworkError when attempting to fetch resource.',
        ];
        if (err instanceof TypeError && transportMessages.includes(err.message)) {
          Sentry.captureMessage(`artist page load interrupted by client network (${slug})`, {
            level: 'info',
            fingerprint: ['artist-page-client-network-blip'],
          });
        } else {
          Sentry.captureException(err, { extra: { context: 'ArtistPage.fetchArtistPage', slug } });
        }
        setLoadFailed(true);
      })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
  }, [slug, attempt]);

  useEffect(() => {
    if (slug) analytics.trackArtistPageView(slug);
  }, [slug]);

  // A tracked link (`?l=<code>`, the artist plan) counts this visit and its store clicks.
  const trackedLink = searchParams.get('l');
  useEffect(() => {
    if (slug) analytics.trackTrackedLinkVisit(slug, trackedLink);
  }, [slug, trackedLink]);

  useEffect(() => {
    if (payload?.artist.name) {
      // On an artist's own domain with branding off, the page is their website: their name alone.
      document.title = showSiteBranding()
        ? pageTitle(`${payload.artist.name} on Bandcamp & alternative platforms`)
        : payload.artist.name;
      const metaDesc = document.querySelector('meta[name="description"]');
      if (metaDesc) {
        const desc = payload.profile?.bio
          ? `${payload.artist.name} on Unstream — ${payload.profile.bio.slice(0, 160)}`
          : `${payload.artist.name} is on Bandcamp and other alternative platforms. Find direct links and support them outside streaming.`;
        metaDesc.setAttribute('content', desc);
      }
    }
  }, [payload?.artist.name, payload?.profile?.bio]);

  // Auth-aware save wiring.
  //
  // Saved artists are keyed by *slug* everywhere: /api/saved-artists stores `artist_slug`,
  // validates the value against the artist-slug format, and returns slugs — so `savedArtistIds`
  // holds slugs too. `artist.id` is the artists-table UUID; passing it here made every save
  // fail format validation with a 400 and every saved artist read back as unsaved. It's the
  // right identifier only for the admin catalog control, which takes a UUID.
  const artistId = payload?.artist.slug ?? null;
  const artistUuid = payload?.artist.id ?? null;
  const artistName = payload?.artist.name ?? '';
  const artistImageUrl = payload?.artist.imageUrl ?? '';
  const isSaved = artistId ? isArtistSaved(artistId) : false;

  const handleSave = async () => {
    if (!artistId) return;
    if (isSaved) {
      await removeSavedArtist(artistId);
    } else {
      if (!session) {
        setShowLoginInterstitial(true);
        return;
      }
      await saveArtist(artistId, undefined, artistName, artistImageUrl ?? undefined);
    }
  };

  const handleUnsave = async () => {
    if (artistId) await removeSavedArtist(artistId);
  };

  const branding = showSiteBranding();

  return (
    <div className="min-h-screen">
      {branding && <Header />}
      {payload?.style && <ArtistStyle style={payload.style} />}
      <main className={`${PAGE_STYLE_CLASS} px-4 pb-16`}>
        <div className="max-w-4xl mx-auto">
          {isLoading ? (
            <LoadingProfile />
          ) : loadFailed ? (
            <LoadErrorCard title="We couldn't load this artist" onRetry={() => setAttempt(n => n + 1)} />
          ) : notFound || !payload ? (
            <NotFoundCard slug={slug} />
          ) : payload.profile?.verifiedAt ? (
            <RichArtistProfile
              payload={payload}
              slug={slug!}
              justClaimed={justClaimed}
              onSave={handleSave}
              onUnsave={handleUnsave}
              isSaved={isSaved}
              disabledSave={!artistId}
            />
          ) : (
            <UnclaimedQuietCard
              payload={payload}
              slug={slug!}
              justClaimed={justClaimed}
              onSave={handleSave}
              onUnsave={handleUnsave}
              isSaved={isSaved}
              disabledSave={!artistId}
            />
          )}
          {payload?.fanList && payload.profile?.verifiedAt && slug && (
            <FanListSignup slug={slug} artistName={artistName} />
          )}
          {/* Renders nothing unless a signed-in admin is looking. */}
          {artistUuid && <AdminCatalogButton artistId={artistUuid} />}
        </div>
      </main>
      {branding && <Footer />}
      {showLoginInterstitial && artistId && (
        <Suspense fallback={null}>
          <LoginInterstitial
            artistId={artistId}
            artistName={artistName}
            artistImageUrl={artistImageUrl || undefined}
            onClose={() => setShowLoginInterstitial(false)}
          />
        </Suspense>
      )}
    </div>
  );
}