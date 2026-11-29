import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getArtistNav } from '../services/artistNav';
import {
  artistPageUrl,
  artistPageDisplayUrl,
  qrSvg,
  qrFileName,
  QR_PNG_SIZE,
} from './ShareYourPageCardUtils';

interface ShareYourPageCardProps {
  slug: string;
  artistName: string;
}

/**
 * "Put it in your bio": shown the moment a claim is verified (the claim flow's last step, and the
 * artist page opened from the approval email with `?claimed`). Claimed pages were getting about 5
 * views a month each because nothing asked the artist to send anyone there (growth plan, winter
 * 2026, step 2 of the artist loop). So the page's address is in plain view, one press copies or
 * shares it, and a QR code covers the merch table.
 *
 * Everything here is public — the page's own address and a code for it — so it doesn't matter who
 * is looking. Only the Promote link is the owner's: it shows when the cached artist menu lists this
 * artist and says Promote is open (the server decides that, never `isAdmin`).
 */
export function ShareYourPageCard({ slug, artistName }: ShareYourPageCardProps) {
  const { user, session } = useAuth();
  const url = artistPageUrl(slug);
  const svg = useMemo(() => qrSvg(url), [url]);
  const [copied, setCopied] = useState(false);
  const [showPromote, setShowPromote] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const userId = user?.id;
  const accessToken = session?.access_token;
  useEffect(() => {
    if (!userId || !accessToken) return;
    let cancelled = false;
    getArtistNav(userId, accessToken).then(nav => {
      if (cancelled || !nav) return;
      setShowPromote(nav.promote && nav.artists.some(a => a.slug === slug));
    });
    return () => { cancelled = true; };
  }, [userId, accessToken, slug]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      // Clipboard refused (an old browser, or permissions): the address is on screen to select.
      console.warn('[ShareYourPageCard] clipboard.writeText failed:', err);
    }
  };

  const handleShare = async () => {
    try {
      await navigator.share({ title: `${artistName} on Unstream`, url });
    } catch {
      // The person closed the share sheet.
    }
  };

  const downloadSvg = () => {
    saveBlob(new Blob([svg], { type: 'image/svg+xml' }), qrFileName(slug, 'svg'));
  };

  const downloadPng = () => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = QR_PNG_SIZE;
      canvas.height = QR_PNG_SIZE;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0, QR_PNG_SIZE, QR_PNG_SIZE);
      canvas.toBlob(blob => {
        if (blob) saveBlob(blob, qrFileName(slug, 'png'));
      }, 'image/png');
    };
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  };

  const buttonClass =
    'inline-flex items-center justify-center whitespace-nowrap px-3 sm:px-4 py-2 rounded-lg text-sm font-medium border border-border bg-bg-primary text-text-primary hover:bg-bg-hover transition-colors';

  return (
    <section
      aria-labelledby="share-your-page-heading"
      className="text-left p-4 sm:p-5 rounded-xl bg-bg-secondary border border-border space-y-4"
    >
      <div>
        <h2 id="share-your-page-heading" className="text-lg font-bold text-text-primary">
          Put it in your bio
        </h2>
        <p className="mt-1 text-sm text-text-muted">
          Your page shows listeners every place to buy your music and support you directly. Add it
          where they already look: your Instagram bio, Linktree, Bandcamp profile or email signature.
        </p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <a
          href={url}
          className="min-w-0 flex-1 px-3 py-2 rounded-lg bg-bg-primary border border-border font-mono text-xs sm:text-sm text-link [overflow-wrap:anywhere] hover:underline"
        >
          {artistPageDisplayUrl(slug)}
        </a>
        <div className="flex gap-2">
          <button type="button" onClick={handleCopy} className={`${buttonClass} flex-1 sm:flex-none`}>
            {copied ? 'Copied!' : 'Copy link'}
          </button>
          {canShare && (
            <button type="button" onClick={handleShare} className={`${buttonClass} flex-1 sm:flex-none`}>
              Share
            </button>
          )}
        </div>
      </div>

      {/* Stretched, not centred, on a phone: a centred column sizes its children to their content,
          and the merch line and buttons then ran past the card on narrow screens. */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start pt-1">
        {/* White tile in either theme: a scanner needs dark modules on light. */}
        <img
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
          alt={`QR code for ${artistPageDisplayUrl(slug)}`}
          width={128}
          height={128}
          className="w-32 h-32 rounded-lg border border-border bg-white shrink-0 self-center sm:self-auto"
        />
        <div className="min-w-0 text-sm text-text-muted space-y-3 text-center sm:text-left">
          <p>
            <span className="font-medium text-text-primary">For the merch table.</span> Print this on a
            sign or sticker so people at a show can find where to buy from you.
          </p>
          {/* Side by side when they fit; one per line, full width, when they don't. */}
          <div className="flex flex-wrap gap-2 justify-center sm:justify-start">
            <button type="button" onClick={downloadPng} className={`${buttonClass} flex-1 sm:flex-none`}>
              Download PNG
            </button>
            <button type="button" onClick={downloadSvg} className={`${buttonClass} flex-1 sm:flex-none`}>
              Download SVG
            </button>
          </div>
        </div>
      </div>

      {showPromote && (
        <p className="text-sm text-text-muted border-t border-border pt-4">
          Want Unstream to post your new releases for you?{' '}
          <Link to={`/promote/${slug}`} className="text-link hover:underline">
            Set up Promote
          </Link>
        </p>
      )}
    </section>
  );
}

function saveBlob(blob: Blob, fileName: string) {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke after the click has been handled; revoking at once cancels the download in Safari.
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
