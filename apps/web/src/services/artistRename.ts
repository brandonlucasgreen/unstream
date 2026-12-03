// A claimed artist's change of name or page address waits for the admin (api/functions/
// artist-rename.ts). This is the edit page's view of the request: what is waiting, and taking
// it back. Filing one is part of the ordinary profile save.

import * as Sentry from '@sentry/react';
import { apiRequest } from './api';

/** What the artist asked to become. Either field is null when only the other changes. */
export interface PendingRename {
  id: string;
  toName: string | null;
  toSlug: string | null;
  requestedAt: string;
}

/**
 * The request waiting for this artist, or null. A failed read is reported and reads as none: the
 * page still works, and the next save says what is waiting.
 */
export async function getPendingRename(token: string, slug: string): Promise<PendingRename | null> {
  try {
    const data = await apiRequest<{ pendingRename?: PendingRename | null }>(
      token,
      `/api/artist-profile?slug=${encodeURIComponent(slug)}`,
    );
    return data.pendingRename ?? null;
  } catch (error) {
    Sentry.captureException(error, { extra: { context: 'artistEdit.getPendingRename' } });
    return null;
  }
}

export async function withdrawPendingRename(token: string, slug: string): Promise<void> {
  await apiRequest(token, '/api/artist-profile', {
    method: 'POST',
    body: { slug, action: 'withdraw-rename' },
    failureMessage: 'Couldn’t withdraw the request. Please try again.',
  });
}

/** "your name to X and your page's address to /a/y". */
export function describePendingRename(pending: PendingRename): string {
  return [
    pending.toName ? `your name to “${pending.toName}”` : null,
    pending.toSlug ? `your page’s address to unstream.stream/a/${pending.toSlug}` : null,
  ].filter(Boolean).join(' and ');
}
