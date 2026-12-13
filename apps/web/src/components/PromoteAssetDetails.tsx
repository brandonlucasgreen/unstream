import { useState } from 'react';
import { MAX_ALT_TEXT_LENGTH, MAX_CREDIT_LENGTH } from '../../../../api/shared/image-credit';
import type { PromoteAsset } from '../services/promote';

// One upload's credit and alt text, on the asset library tab (2026-12-01). The credit is
// {credit} in every post that uses the image; the alt text goes to Buffer with it, in place of
// the generic "Image from {artist}" posts carried before. Both optional.

export function PromoteAssetDetails({ asset, saving, onSave, onClose }: {
  asset: PromoteAsset;
  saving: boolean;
  onSave: (details: { credit: string; altText: string }) => void;
  onClose: () => void;
}) {
  // Keyed on the asset by the page, so choosing another image starts from its own values.
  const [credit, setCredit] = useState(asset.credit ?? '');
  const [altText, setAltText] = useState(asset.altText ?? '');
  const changed = credit.trim() !== (asset.credit ?? '') || altText.trim() !== (asset.altText ?? '');

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border border-border bg-bg-primary p-3 sm:flex-row"
      onSubmit={e => {
        e.preventDefault();
        onSave({ credit: credit.trim(), altText: altText.trim() });
      }}
    >
      <img src={asset.url} alt="" width="80" height="80" className="h-20 w-20 shrink-0 rounded-md object-cover bg-bg-secondary" />
      <div className="flex-1 space-y-3">
        <div className="space-y-1 text-sm">
          <label htmlFor={`asset-credit-${asset.id}`} className="block font-medium text-text-primary">Credit</label>
          <input
            id={`asset-credit-${asset.id}`}
            type="text"
            aria-describedby={`asset-credit-hint-${asset.id}`}
            value={credit}
            maxLength={MAX_CREDIT_LENGTH}
            placeholder="Photo by Jane Doe"
            onChange={e => setCredit(e.target.value)}
            className="w-full px-2 py-1 text-sm bg-bg-primary border border-border rounded-lg"
          />
          <p id={`asset-credit-hint-${asset.id}`} className="text-xs text-text-muted">
            Who made this image, written how they’d like it. It goes on posts that use it, as <code>{'{credit}'}</code>.
          </p>
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={`asset-alt-${asset.id}`} className="block font-medium text-text-primary">Alt text</label>
          <textarea
            id={`asset-alt-${asset.id}`}
            value={altText}
            maxLength={MAX_ALT_TEXT_LENGTH}
            rows={2}
            placeholder="What’s in the image, for people who can’t see it"
            onChange={e => setAltText(e.target.value)}
            className="w-full px-2 py-1 text-sm bg-bg-primary border border-border rounded-lg"
          />
        </div>
        <div className="flex gap-3 text-sm">
          <button
            type="submit"
            disabled={saving || !changed}
            className="rounded-lg bg-accent-primary px-3 py-1 font-semibold text-accent-foreground hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" onClick={onClose} className="text-text-secondary hover:text-text-primary">
            Done
          </button>
        </div>
      </div>
    </form>
  );
}
