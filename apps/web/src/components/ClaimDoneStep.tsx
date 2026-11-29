import { useLayoutEffect } from 'react';
import { Link } from 'react-router-dom';
import { forgetArtistNav } from '../services/artistNav';
import { ShareYourPageCard } from './ShareYourPageCard';

interface ClaimDoneStepProps {
  slug: string | undefined;
  artistName: string;
  discoveredLinks: number;
  alreadyVerified?: boolean;
}

export function ClaimDoneStep({ slug, artistName, discoveredLinks, alreadyVerified }: ClaimDoneStepProps) {
  // The header's artist menu was answered before this claim existed; ask again. A layout effect,
  // not a plain one, because ShareYourPageCard below reads that same answer in its own effect, and
  // a child's effects run before its parent's: a plain effect here would forget it too late, and
  // the card would read the stale menu without this artist (so no Promote link).
  useLayoutEffect(() => { forgetArtistNav(); }, []);

  return (
    <div className="space-y-4">
      <div className="text-center space-y-2 p-6 rounded-lg bg-bg-secondary border border-border">
        <div className="text-3xl">✅</div>
        <p className="text-xl font-bold">Profile claimed!</p>
        {alreadyVerified ? (
          <p className="text-sm text-text-muted">
            Your artist page is already live and verified. You can edit your profile from My Artists.
          </p>
        ) : (
          <p className="text-sm text-text-muted">
            Your artist page is now live. We found {discoveredLinks} platform
            {discoveredLinks === 1 ? ' link' : ' links'} from your website.
          </p>
        )}
      </div>

      {slug && <ShareYourPageCard slug={slug} artistName={artistName} />}

      <div className="text-center">
        <Link
          to={`/a/${slug}`}
          className="inline-block px-6 py-2 rounded-lg bg-accent-primary text-accent-foreground font-medium hover:bg-accent-primary/90 transition-colors"
        >
          View your artist page
        </Link>
      </div>
    </div>
  );
}
