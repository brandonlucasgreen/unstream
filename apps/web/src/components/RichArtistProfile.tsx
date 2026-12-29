import { useState, useCallback, lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import type { ArtistPagePayload } from '../types/artist-page';
import { analytics } from '../services/analytics';
import { resolveSectionOrder, type PageSectionKey } from '../../../../api/shared/page-sections';
import { SectionPillGroups, FollowLinks } from './ArtistLinkSections';
import { SECTION_HEADINGS, resolveLinkGroups } from './ArtistLinkSectionsUtils';
import { TipButton, TipLink } from './TipButton';
import { GoalProgress } from './GoalProgress';
import { ReleasesSection } from './ReleasesSection';
import { FanListSignup } from './FanListSignup';
import { artistPageUrl, showSiteBranding } from '../customDomain';
import { getLocationText } from '../utils/artistLocation';

interface RichArtistProfileProps {
  payload: ArtistPagePayload;
  slug: string;
  justClaimed?: boolean;
  onSave?: () => void;
  onUnsave?: () => void;
  isSaved?: boolean;
  disabledSave?: boolean;
}

// Loaded only when the artist opens Embed: it carries the drag-and-drop library, which no fan
// viewing an artist page needs.
const EmbedWidgetPanel = lazy(() =>
  import('./EmbedWidgetPanel').then((module) => ({ default: module.EmbedWidgetPanel })),
);

// Loaded only on the visit right after a claim (`?claimed`): it carries the QR code library, and
// the artist page is in the entry chunk every visitor downloads.
const ShareYourPageCard = lazy(() =>
  import('./ShareYourPageCard').then((module) => ({ default: module.ShareYourPageCard })),
);

export function RichArtistProfile({ payload, slug, justClaimed, onSave, onUnsave, isSaved = false, disabledSave = false }: RichArtistProfileProps) {
  const { artist, profile, links } = payload;
  const imageUrl = profile?.customImageUrl || artist.imageUrl;
  const locationText = getLocationText(artist);

  // UNS-221: sections render in the payload's resolved order (the server applies the
  // artist's saved arrangement); resolving it again gives a cached response from before a section
  // existed that section, in its default place.
  const sectionOrder: PageSectionKey[] =
    resolveSectionOrder(payload.sectionOrder);

  const groupBySection = resolveLinkGroups(payload);

  // Embed widget state
  const [embedOpen, setEmbedOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const shareUrl = artistPageUrl(slug);
  // Off on the artist's own domain when they hide Unstream's branding: no header, and none of the
  // site's own tools or adverts either.
  const branding = showSiteBranding();

  const handleLinkClick = useCallback((platform: string) => {
    analytics.trackArtistLinkClick(slug, platform);
  }, [slug]);

  const handleShare = useCallback(async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: branding ? `${artist.name} on Unstream` : artist.name, url: shareUrl });
      } catch {
        // User cancelled the share sheet.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      setTimeout(() => setShareCopied(false), 2000);
    } catch (err) {
      console.warn('[RichArtistProfile] clipboard.writeText failed:', err);
    }
  }, [artist.name, branding, shareUrl]);

  return (
    <div>
      {/* Post-claim welcome: the verified banner, then "put it in your bio" (link, QR, Promote). */}
      {justClaimed && !bannerDismissed && (
        <div className="mt-6 space-y-4">
          <div className="p-4 rounded-xl bg-green-500/10 border border-green-500/20 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-success">🎉</span>
              <span className="text-sm font-medium text-text-primary">You're verified! Welcome to Unstream.</span>
            </div>
            <button
              onClick={() => setBannerDismissed(true)}
              className="text-text-muted hover:text-text-primary transition-colors text-lg leading-none"
              aria-label="Dismiss"
            >
              ✕
            </button>
          </div>
          <Suspense fallback={null}>
            <ShareYourPageCard slug={slug} artistName={artist.name} />
          </Suspense>
        </div>
      )}

      {/* Hero */}
      {/* Centred and stacked on a phone. From md up, the photo moves to the right with the name,
          location and actions beside it on the left, so the header stops pushing the links a
          photo's height down the page (Brandon, 2026-11-09). */}
      <div className="pt-12 pb-8 text-center md:pt-10 md:flex md:flex-row-reverse md:items-center md:gap-8 md:text-left">
        <figure className="shrink-0 w-32 mx-auto mb-4 md:mx-0 md:mb-0">
          <div className="w-32 h-32 rounded-full border-2 border-border flex items-center justify-center overflow-hidden bg-bg-secondary">
            {imageUrl && (
              <img
                src={imageUrl}
                alt={artist.name}
                className="w-full h-full object-cover rounded-full"
                onError={(e) => { const el = e.target as HTMLImageElement; el.style.display = 'none'; el.parentElement!.querySelector('.fallback')?.classList.remove('hidden'); }}
              />
            )}
            <span className={imageUrl ? 'hidden fallback' : ''} style={{ fontSize: '48px', fontWeight: 600, color: 'var(--text-muted)' }}>
              {artist.name[0]?.toUpperCase() || '?'}
            </span>
          </div>
          {/* Whoever took the photo, as the artist wrote it (2026-12-01). */}
          {imageUrl && profile?.imageCredit && (
            <figcaption className="mt-1.5 text-center text-[11px] leading-tight text-text-muted">{profile.imageCredit}</figcaption>
          )}
        </figure>
        <div className="md:flex-1 md:min-w-0">
          <div className="flex items-center justify-center md:justify-start gap-2">
            <h1 className="font-display text-2xl font-bold text-text-primary">
              {artist.name}
            </h1>
            {artist.matchConfidence === 'claimed' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-accent-primary/15 text-link">
                <svg width="12" height="12" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
                Verified
              </span>
            )}
          </div>
          {locationText && (
            <div className="mt-1.5 text-sm text-text-muted">{locationText}</div>
          )}
          <div className="mt-3 flex items-center justify-center md:justify-start gap-4">
            {branding && onSave && (
              <button
                onClick={isSaved ? onUnsave : onSave}
                disabled={disabledSave}
                aria-label={isSaved ? `Unsave ${artist.name}` : `Save ${artist.name}`}
                title={isSaved ? 'Saved' : 'Save artist'}
                className={`inline-flex items-center gap-1.5 text-sm transition-colors ${
                  isSaved ? 'text-accent-secondary' : 'text-text-muted hover:text-accent-secondary'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                <svg
                  className={`w-4 h-4 transition-all ${isSaved ? 'fill-accent-secondary' : 'fill-transparent stroke-current'}`}
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                </svg>
                {isSaved ? 'Saved' : 'Save'}
              </button>
            )}
            <button
              onClick={handleShare}
              aria-label={`Share ${artist.name}`}
              title="Share"
              className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-accent-secondary transition-colors"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M7.5 7.5L12 3m0 0l4.5 4.5M12 3v13.5" />
              </svg>
              {shareCopied ? 'Copied!' : 'Share'}
            </button>
            {branding && <button
              onClick={() => setEmbedOpen(!embedOpen)}
              aria-label="Embed this profile"
              title="Embed this profile on your website"
              className={`inline-flex items-center gap-1.5 text-sm transition-colors ${
                embedOpen ? 'text-accent-secondary' : 'text-text-muted hover:text-accent-secondary'
              }`}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75L22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3l-4.5 16.5" />
              </svg>
              Embed
            </button>}
          </div>
        </div>
      </div>

      {embedOpen && (
        <Suspense fallback={<p className="pb-6 text-xs text-text-muted">Loading embed options…</p>}>
          <EmbedWidgetPanel
            artistName={artist.name}
            slug={slug}
            links={[...links, ...payload.socialLinks]}
          />
        </Suspense>
      )}

      {/* Content container */}
      <div className="pb-8">
        {/* UNS-221: the claimed artist's page renders in the section order they arranged.
            Every section is content-gated (nothing renders when empty), `official` pins to
            the marketplaces slot, and the Patronage section opens with the first-party Tip
            block when the artist takes tips — always first within its section, before any
            platform patronage link. */}
        {sectionOrder.map(sectionKey => {
          if (sectionKey === 'patronage') {
            const group = groupBySection.get('patronage');
            if (!payload.tips?.enabled && (!group || group.links.length === 0)) return null;
            const tipButton = payload.tips?.enabled
              ? <TipButton key="tip" slug={payload.artist.slug} artistName={payload.artist.name} />
              : null;
            return (
              <div key="patronage" className="mb-6 space-y-3">
                <h2 className="text-xs uppercase tracking-wider text-text-muted">
                  Patronage
                </h2>
                {/* The Tip button opens the first row of patronage pills, so it sits beside the
                    artist's Ko-fi, PayPal and the rest rather than on a line of its own. */}
                {group && group.links.length > 0 ? (
                  <SectionPillGroups group={group} handleLinkClick={handleLinkClick} leading={tipButton} />
                ) : (
                  tipButton && <div className="platform-pill-row">{tipButton}</div>
                )}
                {payload.tips?.enabled && payload.tips.goals.length > 0 && (
                  <div className="space-y-1">
                    {payload.tips.goals.map(goal => (
                      <TipLink
                        key={goal.id}
                        slug={payload.artist.slug}
                        artistName={payload.artist.name}
                        goalId={goal.id}
                        className="block rounded-lg p-2 -mx-2 hover:bg-bg-hover transition-colors"
                      >
                        <GoalProgress goal={goal} />
                      </TipLink>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          if (sectionKey === 'bio') {
            if (!profile?.bio) return null;
            return (
              <div key="bio" className="mb-6">
                <h2 className="text-xs uppercase tracking-wider text-text-muted mb-3">
                  Bio
                </h2>
                <p className="text-text-muted text-sm whitespace-pre-line">
                  {profile.bio}
                </p>
              </div>
            );
          }

          if (sectionKey === 'featured') {
            if (!profile?.featuredEmbed) return null;
            return (
              <div key="featured" className="mb-6">
                <h2 className="text-xs uppercase tracking-wider text-text-muted mb-3">
                  Featured Release
                </h2>
                {/* contain:paint clips even a position:fixed child, so an embed saved before its
                    style was filtered still can't cover the page. */}
                <div className="rounded-xl overflow-hidden [contain:paint]">
                  <div dangerouslySetInnerHTML={{ __html: profile.featuredEmbed }} />
                </div>
              </div>
            );
          }

          if (sectionKey === 'social') {
            const group = groupBySection.get('social');
            if (!group || group.links.length === 0) return null;
            return (
              <div key="social" className="mb-6">
                <h2 className="text-xs uppercase tracking-wider text-text-muted mb-3">
                  Follow
                </h2>
                <FollowLinks group={group} handleLinkClick={handleLinkClick} />
              </div>
            );
          }

          if (sectionKey === 'releases') {
            return (
              <ReleasesSection
                key="releases"
                releases={payload.releases ?? []}
                total={payload.releaseCount ?? 0}
                artistSlug={slug}
              />
            );
          }

          if (sectionKey === 'subscribe') {
            // fanList is the verification gate: /api/artist-page only reads the plan (and so
            // sets fanList) for a claimed page, whose verifiedAt the payload carries. An
            // unverified page can't arrive with the form.
            return payload.fanList ? <FanListSignup key="subscribe" slug={slug} artistName={artist.name} /> : null;
          }

          // marketplaces — and `official`, which is not artist-orderable but renders
          // in the marketplaces slot directly after it.
          return (['marketplaces', 'official'] as const).map(sectionKeyInner => {
            const group = groupBySection.get(sectionKeyInner);
            if (!group || group.links.length === 0) return null;
            return (
              <div key={sectionKeyInner} className="mb-6">
                <h2 className="text-xs uppercase tracking-wider text-text-muted mb-3">
                  {SECTION_HEADINGS[sectionKeyInner]}
                </h2>
                <SectionPillGroups group={group} handleLinkClick={handleLinkClick} />
              </div>
            );
          });
        })}
      </div>

      {/* For the visiting musician: a claimed page is the best advert Unstream has, so say what it
          is and where to get one, quietly, the way Bandcamp and Linktree pages do. Claimed pages
          only: an unclaimed one already asks "Are you X?" (growth plan, winter 2026, step 5). */}
      {branding && <p className="pt-6 border-t border-border text-center text-sm text-text-muted">
        Free page for independent musicians.{' '}
        <Link
          to="/for-artists"
          onClick={() => analytics.trackClaimedPageFooterClick()}
          className="text-link underline hover:no-underline"
        >
          Get yours
        </Link>
      </p>}
    </div>
  );
}
