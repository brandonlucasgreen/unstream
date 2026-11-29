import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import type { PlatformLink, SearchResult } from '../types';
import { analytics } from '../services/analytics';
import { ResultCardHeader } from './ResultCardHeader';
import { ResultCardRelease } from './ResultCardRelease';
import { ResultCardPlatforms } from './ResultCardPlatforms';
import { ResultCardSocial } from './ResultCardSocial';
import { ResultCardActions } from './ResultCardActions';
import { ResultCardBio } from './ResultCardBio';
import { TipButton } from './TipButton';

import {
  categorizePlatforms,
  allKnownSourceIds,
  getReleaseInfo,
  getDisplayPlatforms,
} from './ResultCardUtils';
import { useAuth } from '../contexts/AuthContext';

// Both open only on a press (save while signed out; an admin removing a link), so they stay out of
// the entry chunk that search results ship in.
const LoginInterstitial = lazy(() =>
  import('./LoginInterstitial').then((module) => ({ default: module.LoginInterstitial })),
);
const AdminRemoveLinkDialog = lazy(() =>
  import('./AdminRemoveLinkDialog').then((module) => ({ default: module.AdminRemoveLinkDialog })),
);

interface ResultCardProps {
  result: SearchResult;
  isAdmin?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (id: string) => void;
  /** Admin-only: called after a link is suppressed so the list drops it. */
  onLinkRemoved?: (resultId: string, url: string) => void;
}

export function ResultCard({ result, isAdmin, isSelected, onToggleSelect, onLinkRemoved }: ResultCardProps) {
  const searchTracked = useRef(false);
  const { session, isArtistSaved, saveArtist, removeSavedArtist } = useAuth();

  useEffect(() => {
    if (!searchTracked.current && result.type === 'artist' && result.claimedSlug) {
      analytics.trackArtistSearchAppearance(result.claimedSlug);
      searchTracked.current = true;
    }
  }, [result.type, result.claimedSlug]);

  const [shareCopied, setShareCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [showLoginInterstitial, setShowLoginInterstitial] = useState(false);
  const [linkToRemove, setLinkToRemove] = useState<PlatformLink | null>(null);

  // Only admins get the per-link remove control, and only when the page can
  // actually drop the link from its list afterwards.
  const handleRemoveLink = isAdmin && onLinkRemoved ? setLinkToRemove : undefined;

  // The key this card saves under, and checks saved-ness with. **One expression, deliberately.**
  //
  // `result.id` is a search-pipeline key — `nameonly-…`, `known-…`, or a platform-derived handle
  // like `rodneyowl` — and matches no row in the artists table. Saving under one wrote
  // `artist_id: null`, which made the save invisible to every feature keyed on the artist: the
  // release feeds, the /my-collection shortlist, and the `requestArtistCatalog` call that is supposed
  // to make a save the strongest signal to go and crawl someone.
  //
  // `knownSlug` is the fix and it was already in the payload: `attachArtistPageSlugs` gives every
  // placeable result the slug of its page, deliberately server-side so the rule isn't
  // reimplemented per client. `ResultCardHeader` has always used it to build the /artist/ link,
  // so before this the same card linked to one address and saved under another. The extension
  // (`popup.js`) already had the three-way expression; this brings the web into line.
  //
  // It is one `const` rather than two matching expressions because it used to be two: the save
  // handler and the saved-state effect each derived it, so fixing one and not the other would
  // leave the star dark on an artist you had just saved.
  const saveKey = result.claimedSlug || result.knownSlug || result.id;

  useEffect(() => {
    if (result.type === 'artist' && result.id) {
      setSaved(isArtistSaved(saveKey));
    }
  }, [result.type, result.id, saveKey, isArtistSaved]);

  const handleSave = async (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();

    if (result.type !== 'artist' || !result.id) return;

    if (saved) {
      await removeSavedArtist(saveKey);
      setSaved(false);
    } else {
      if (!session) {
        setShowLoginInterstitial(true);
        return;
      }
      await saveArtist(saveKey, undefined, result.name, result.imageUrl);
      setSaved(true);
    }
  };

  const handleShare = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const url = window.location.href;
    const text = `Find ${result.name} on alternative platforms with Unstream`;

    if (navigator.share) {
      try {
        await navigator.share({ title: `${result.name} on Unstream`, text, url });
      } catch { /* cancelled */ }
    } else {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    }
  };

  const {
    latestRelease,
    platformsWithRelease,
    canPlay,
    previewUrl,
  } = getReleaseInfo(result);

  const categorized = categorizePlatforms(getDisplayPlatforms(result), allKnownSourceIds);

  const hasRelease = !!latestRelease && platformsWithRelease.length > 0;

  // Tipping on Unstream comes before every platform link: it's the most direct support a fan can
  // give (Brandon, 2026-10-03). Only for an artist taking tips.
  const tipSlug = result.type === 'artist' && result.tipsEnabled ? (result.claimedSlug || result.knownSlug) : undefined;

  return (
    <div className="result-card group relative">
      <ResultCardHeader
        result={result}
        isAdmin={isAdmin}
        isSelected={isSelected}
        onToggleSelect={onToggleSelect}
        onShare={handleShare}
        shareCopied={shareCopied}
        isSaved={saved}
        onSave={handleSave}
      />

        <div className="px-4 pb-4 pt-2 border-t border-border space-y-4">
          {result.bio && <ResultCardBio bio={result.bio} />}

          {/* Unverified match warning. Only shown for a real conflict — a result
              split off because its releases didn't match a verified sibling. The
              other way to be unverified is having no release data to compare at
              all, which is not a warning about this result and, for a
              MusicBrainz-only card, has no "other results" to compare with. */}
          {result.matchConfidence === 'unverified' && result.unverifiedReason === 'conflicting-releases' && (
            <div className="flex items-start gap-2 p-2 rounded bg-yellow-500/5 border border-yellow-500/20 text-warning text-xs">
              <svg className="w-4 h-4 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <span>
                <strong>Unverified match:</strong> We couldn't confirm this is the same "{result.name}" as the other results.
              </span>
            </div>
          )}

          {/* Audio player / release info */}
          {hasRelease && (
            <ResultCardRelease
              result={result}
              latestRelease={latestRelease!}
              platformsWithRelease={platformsWithRelease}
              canPlay={canPlay}
              previewUrl={previewUrl}
            />
          )}

          {tipSlug && (
            <div>
              <h4 className="text-xs font-medium text-text-muted uppercase tracking-wider mb-2">Tip directly</h4>
              <TipButton slug={tipSlug} artistName={result.name} />
            </div>
          )}

          {/* Platform links */}
          {categorized.marketplace.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.marketplace}
              category="marketplace"
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.patronage.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.patronage}
              category="patronage"
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.decentralized.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.decentralized}
              category="decentralized"
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.library.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.library}
              category="library"
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.official.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.official}
              category="official"
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.social.length > 0 && (
            <ResultCardSocial
              platforms={categorized.social}
              claimedSlug={result.claimedSlug}
              onRemoveLink={handleRemoveLink}
            />
          )}
          {categorized.curated.length > 0 && (
            <ResultCardPlatforms
              platforms={categorized.curated}
              category="curated"
              onRemoveLink={handleRemoveLink}
            />
          )}

          <ResultCardActions result={result} />
        </div>

      {linkToRemove && (
        <Suspense fallback={null}>
          <AdminRemoveLinkDialog
            artistName={result.name}
            platform={linkToRemove}
            onClose={() => setLinkToRemove(null)}
            onRemoved={(url) => onLinkRemoved?.(result.id, url)}
          />
        </Suspense>
      )}

      {showLoginInterstitial && (
        <Suspense fallback={null}>
          <LoginInterstitial
            artistId={saveKey}
            artistName={result.name}
            artistImageUrl={result.imageUrl}
            onClose={() => setShowLoginInterstitial(false)}
          />
        </Suspense>
      )}
    </div>
  );
}