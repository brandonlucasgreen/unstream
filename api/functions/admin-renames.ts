// API endpoint: GET/POST /api/admin/renames
// Admin only. Claimed artists' requests to change their name or page address, which wait for
// approval (artist-rename.ts says why). Shown on /admin/verify beside the claims.
//
// GET  — { pending, decided }: what waits, oldest first, and the latest 20 decisions.
// POST — { action: 'approve' | 'reject', requestId, reviewerNotes? }. Approval applies the
//        change, after checking again that the name and address are still free. The artist is
//        emailed either way.

import { getClient } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { decideRename, listRenameRequests } from './artist-rename';
import { purgeArtistCaches } from './artist-profile';
import { sendNotificationOnce } from './notifications';
import { escapeHtml } from '../shared/html';
import { Sentry, withSentry } from '../lib/sentry';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE = 'https://unstream.stream';

/** "your name to X and your page to /a/y", for the emails. */
function describeChange(toName: string | null, toSlug: string | null): string {
  return [
    toName ? `your name to ${toName}` : null,
    toSlug ? `your page's address to ${SITE}/a/${toSlug}` : null,
  ].filter(Boolean).join(' and ');
}

async function handleRequest({ method, body }: SignedInRequest): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };

  if (method === 'GET') {
    const { pending, decided } = await listRenameRequests(client);
    const shape = (r: (typeof pending)[number]) => ({
      id: r.id,
      email: r.email,
      fromName: r.from_name,
      fromSlug: r.from_slug,
      toName: r.to_name,
      toSlug: r.to_slug,
      status: r.status,
      reviewerNotes: r.reviewer_notes,
      requestedAt: r.updated_at,
      decidedAt: r.decided_at,
    });
    return { status: 200, body: { pending: pending.map(shape), decided: decided.map(shape) } };
  }

  const action = body.action;
  const requestId = body.requestId;
  if (action !== 'approve' && action !== 'reject') {
    return { status: 400, body: { error: 'action must be "approve" or "reject"' } };
  }
  if (typeof requestId !== 'string' || !UUID_REGEX.test(requestId)) {
    return { status: 400, body: { error: 'A valid requestId is required' } };
  }
  const notes = typeof body.reviewerNotes === 'string' && body.reviewerNotes.trim()
    ? body.reviewerNotes.trim().slice(0, 1000)
    : null;

  const result = await decideRename(client, requestId, action, notes);
  if (!result.ok) return { status: result.status, body: { error: result.error } };

  const { request, before, after } = result;
  const change = describeChange(request.to_name, request.to_slug);

  if (action === 'approve') {
    // The old address and name's cached pages and search entries, then the new ones.
    await purgeArtistCaches(before.name, before.slug);
    if (after.slug !== before.slug || after.name !== before.name) await purgeArtistCaches(after.name, after.slug);

    const pageUrl = `${SITE}/a/${after.slug}`;
    void sendNotificationOnce({
      client,
      notificationType: 'rename_approved',
      referenceId: request.id,
      recipientEmail: request.email,
      replyTo: 'support@unstream.stream',
      subject: `Your change on Unstream is live`,
      html: `<p>We've changed ${escapeHtml(change)}. Your page is at <a href="${escapeHtml(pageUrl)}">${escapeHtml(pageUrl)}</a>.</p>`
        + (after.slug !== before.slug ? `<p>Links to your old address still work, and send people to the new one.</p>` : ''),
      text: `We've changed ${change}. Your page is at ${pageUrl}.`
        + (after.slug !== before.slug ? `\n\nLinks to your old address still work, and send people to the new one.` : ''),
    });
  } else {
    void sendNotificationOnce({
      client,
      notificationType: 'rename_rejected',
      referenceId: request.id,
      recipientEmail: request.email,
      replyTo: 'support@unstream.stream',
      subject: `Your change on Unstream wasn't made`,
      html: `<p>We didn't change ${escapeHtml(change)} this time.${notes ? ` The reviewer left this note: "${escapeHtml(notes)}"` : ''}</p>`
        + `<p>If you think this was a mistake, reply to this email and we'll take another look.</p>`,
      text: `We didn't change ${change} this time.${notes ? ` The reviewer left this note: "${notes}"` : ''}`
        + `\n\nIf you think this was a mistake, reply to this email and we'll take another look.`,
    });
  }

  Sentry.captureMessage(`Rename request ${action === 'approve' ? 'approved' : 'rejected'}`, {
    level: 'info',
    extra: { requestId, artistId: request.artist_id },
  });
  return { status: 200, body: { success: true, action, requestId, after } };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "admin only: the admin's own tools" },
  cors: 'site',
  methods: ['GET', 'POST'],
  auth: 'admin',
  jsonBody: true,
}, handleRequest));
