// One-off: the Bandcamp Friday email to artists with a verified claim, for December 4, 2026.
// Brandon's growth plan, "Unstream growth plan, winter 2026". Delete this file and its workflow
// once the send is done; email_log keeps the record of who got it.
//
// mode=test sends one copy to ADMIN_EMAIL only, without touching email_log (see sendTest).
//
// Nothing sends unless someone asks for it. The function is only reachable with
// INTERNAL_FUNCTION_SECRET, it does a dry run unless the request says `mode=send`, and the only
// caller is .github/workflows/bandcamp-friday-artist-email.yml, which runs by hand only (no
// schedule) and defaults to a dry run too. Merging or deploying sends nothing.
//
// Who gets it: every account that owns at least one artist profile with a *verified* claim
// (artist_profiles.verified_at is set) and hasn't turned off "New Unstream features and tips"
// (notification_preferences.features_and_tips, the topic this email belongs to); no row
// in notification_preferences counts as on, as everywhere else (filterByPreference). A profile row
// without verified_at is a claim someone started and never finished, whose page isn't public, so
// it is never mailed or listed. One email per account, listing each of its verified pages.
//
// Why batches: the free Resend plan allows 100 emails a day, and the saved-artist release alerts
// share that allowance, so the workflow caps a run (90 by default) and finishes the rest the next
// day. Each request also sends only a few, with a pause between them, so a request stays well
// inside a synchronous function's time limit and under Resend's per-second rate limit.
//
// Never twice: each account's send is keyed in email_log on (bandcamp_friday_2026, user id), read
// before choosing who to send to, with sendNotificationOnce's unique key as the guarantee. A send
// that fails stays failed, like every other notification here; nothing retries it.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient } from './db';
import { sendNotificationOnce, filterByPreference, SUBSCRIPTION_EMAIL_HEADERS } from './notifications';
import { sendTransactionalEmail } from '../lib/resend';
import { escapeHtml } from '../shared/html';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult } from './http/endpoint';

export const NOTIFICATION_TYPE = 'bandcamp_friday_2026';

/** Sends stop at midnight Pacific as Bandcamp Friday starts: after that, "this Friday" is wrong. */
export const SEND_DEADLINE = new Date('2026-12-04T08:00:00Z');

/** Most sends one request makes. The workflow calls again until it reaches its cap. */
export const MAX_BATCH = 10;
const DEFAULT_BATCH = 5;

/** Between two sends in one request: Resend's rate limit is per second. */
const PAUSE_BETWEEN_SENDS_MS = 500;

const FROM = 'Brandon from Unstream <support@unstream.stream>';
const REPLY_TO = 'support@unstream.stream';
const SETTINGS_URL = 'https://unstream.stream/settings#notifications';

export const SUBJECT = 'One line for your listeners before Bandcamp Friday';

/** Test sends carry this before the subject; the body is the real one, word for word. */
export const TEST_SUBJECT_PREFIX = '[Test] ';

/** Shown in a test when the admin account has no verified page of its own. */
export const SAMPLE_PAGE: ArtistPage = { name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' };

export interface ArtistPage {
  name: string;
  slug: string;
}

export interface Recipient {
  userId: string;
  /** From the artist profile; empty when the profile holds none, and the account's is used. */
  email: string;
  pages: ArtistPage[];
}

export function pageUrl(slug: string): string {
  return `https://unstream.stream/a/${slug}`;
}

/** The email for one account. Copy is Brandon's, from the growth plan's "Artist email" draft. */
export function renderEmail(pages: ArtistPage[]): { subject: string; text: string; html: string } {
  const pageLinesText =
    pages.length === 1
      ? `Your page: ${pageUrl(pages[0].slug)}`
      : `Your pages:\n${pages.map(p => `${p.name}: ${pageUrl(p.slug)}`).join('\n')}`;
  const pageLinesHtml =
    pages.length === 1
      ? `<p>Your page: <a href="${pageUrl(pages[0].slug)}">${pageUrl(pages[0].slug)}</a></p>`
      : `<p>Your pages:<br>${pages
          .map(p => `${escapeHtml(p.name)}: <a href="${pageUrl(p.slug)}">${pageUrl(p.slug)}</a>`)
          .join('<br>')}</p>`;

  const intro =
    'Bandcamp Friday is this Friday, December 4, the last one of the year. Bandcamp waives its share ' +
    "that day, so it's a great day to turn a listener into a buyer.";
  const ask =
    'Unstream exists to help listeners put more money into the hands of more artists like you. If you ' +
    'post one line this week on your socials or newsletter, and include a link to your Unstream page, ' +
    'your listeners get a one-click route from streaming to buying or supporting, on Bandcamp or otherwise.';
  const close = 'Cheers, and happy music making!';
  const why = "You're getting this because New Unstream features and tips is on.";

  const text =
    `Hi,\n\n${intro}\n\n${ask}\n\n${pageLinesText}\n\n${close}\n\nBrandon\n\n` +
    `—\n${why} Change that in your notification settings: ${SETTINGS_URL}`;

  const html =
    `<p>Hi,</p><p>${escapeHtml(intro)}</p><p>${escapeHtml(ask)}</p>${pageLinesHtml}` +
    `<p>${escapeHtml(close)}</p><p>Brandon</p>` +
    '<hr style="border:none;border-top:1px solid #e0e0e0;margin:32px 0 12px">' +
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#666666">${escapeHtml(why)} ` +
    `Change that in your <a href="${SETTINGS_URL}">notification settings</a>.</p>`;

  return { subject: SUBJECT, text, html };
}

interface ProfileRow {
  user_id: string;
  email: string | null;
  artists: ArtistPage | ArtistPage[] | null;
}

/** Verified profiles grouped by owner, pages sorted by name so the email reads the same each time. */
export function groupByOwner(rows: ProfileRow[]): Recipient[] {
  const byUser = new Map<string, Recipient>();
  for (const row of rows) {
    const artist = Array.isArray(row.artists) ? row.artists[0] : row.artists;
    if (!artist?.slug) continue;
    const recipient = byUser.get(row.user_id) ?? { userId: row.user_id, email: '', pages: [] };
    if (!recipient.email && row.email?.trim()) recipient.email = row.email.trim();
    recipient.pages.push({ name: artist.name, slug: artist.slug });
    byUser.set(row.user_id, recipient);
  }
  for (const recipient of byUser.values()) {
    recipient.pages.sort((a, b) => a.name.localeCompare(b.name));
  }
  return [...byUser.values()].sort((a, b) => a.userId.localeCompare(b.userId));
}

/** Accounts email_log already holds this email for, whatever its status. */
async function alreadyLogged(client: SupabaseClient): Promise<Map<string, string> | { error: string }> {
  const { data, error } = await client
    .from('email_log')
    .select('reference_id, status')
    .eq('notification_type', NOTIFICATION_TYPE);
  if (error) return { error: error.message };
  return new Map((data ?? []).map(row => [row.reference_id as string, row.status as string]));
}

/** The address to send to: the profile's, else the account's own. */
async function resolveAddress(client: SupabaseClient, recipient: Recipient): Promise<string | null> {
  if (recipient.email) return recipient.email;
  const { data, error } = await client.auth.admin.getUserById(recipient.userId);
  if (error || !data.user?.email) return null;
  return data.user.email;
}

function countStatuses(logged: Map<string, string>): Record<string, number> {
  const counts: Record<string, number> = { sent: 0, failed: 0, sending: 0 };
  for (const status of logged.values()) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function handleRequest({ query }: { query: Record<string, string | undefined> }): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };

  if (query.mode === 'test') return sendTest(client);

  const send = query.mode === 'send';
  const batch = Math.min(Math.max(Number(query.batch) || DEFAULT_BATCH, 1), MAX_BATCH);

  if (send && Date.now() >= SEND_DEADLINE.getTime()) {
    return { status: 409, body: { error: 'Past Bandcamp Friday: this email no longer reads right' } };
  }

  // 153 verified profiles on 2026-11-29, well under PostgREST's 1,000-row page.
  const { data: profiles, error: profilesError } = await client
    .from('artist_profiles')
    .select('user_id, email, artists(name, slug)')
    .not('verified_at', 'is', null);
  if (profilesError) {
    Sentry.captureMessage('[bandcamp-friday-artist-email] could not load verified profiles', {
      level: 'error',
      extra: { error: profilesError.message },
    });
    return { status: 503, body: { error: 'Profile read failed' } };
  }

  const owners = groupByOwner((profiles ?? []) as ProfileRow[]);
  const enabled = new Set(await filterByPreference(client, owners.map(o => o.userId), 'features_and_tips'));
  const audience = owners.filter(o => enabled.has(o.userId));

  const logged = await alreadyLogged(client);
  if ('error' in logged) {
    // Send nothing rather than lean on failed inserts: a rerun is a click away.
    Sentry.captureException(new Error(`bandcamp-friday-artist-email email_log read failed: ${logged.error}`));
    return { status: 502, body: { error: 'Email log read failed' } };
  }
  const remaining = audience.filter(o => !logged.has(o.userId));

  // Counts only: no addresses, names or ids in the response, which lands in the workflow log.
  const summary = {
    mode: send ? 'send' : 'dry-run',
    verifiedProfiles: (profiles ?? []).length,
    accounts: owners.length,
    optedOut: owners.length - audience.length,
    audience: audience.length,
    alreadyLogged: countStatuses(logged),
    remainingBefore: remaining.length,
  };

  if (!send) {
    const withoutProfileEmail = remaining.filter(r => !r.email).length;
    return {
      status: 200,
      body: { ...summary, withoutProfileEmail, multiPageAccounts: audience.filter(r => r.pages.length > 1).length },
    };
  }

  // An account with no address anywhere is skipped and reported, never logged, so it can't stop
  // the batch: the loop walks on until it has sent `batch` or run out of accounts.
  let attempted = 0;
  let noAddress = 0;
  for (const recipient of remaining) {
    if (attempted >= batch) break;
    const address = await resolveAddress(client, recipient);
    if (!address) {
      noAddress++;
      continue;
    }
    if (attempted > 0) await pause(PAUSE_BETWEEN_SENDS_MS);
    const email = renderEmail(recipient.pages);
    await sendNotificationOnce({
      client,
      notificationType: NOTIFICATION_TYPE,
      referenceId: recipient.userId,
      recipientEmail: address,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: SUBSCRIPTION_EMAIL_HEADERS,
      from: FROM,
      replyTo: REPLY_TO,
    });
    attempted++;
  }

  return {
    status: 200,
    body: { ...summary, attempted, noAddress, remainingAfter: remaining.length - attempted },
  };
}

/**
 * mode=test: one email, with the real copy, to ADMIN_EMAIL and nobody else. It lists the admin
 * account's own verified pages (matched on the profile's email), or SAMPLE_PAGE when it has none.
 * Nothing goes in email_log, so the real run still includes the admin, and the Friday deadline
 * doesn't apply: a test after it harms no one.
 */
async function sendTest(client: SupabaseClient): Promise<EndpointResult> {
  const admin = process.env.ADMIN_EMAIL?.trim();
  if (!admin) return { status: 500, body: { error: 'ADMIN_EMAIL is not set' } };

  const { data: profiles, error } = await client
    .from('artist_profiles')
    .select('user_id, email, artists(name, slug)')
    .not('verified_at', 'is', null);
  if (error) return { status: 503, body: { error: 'Profile read failed' } };

  const own = groupByOwner(
    ((profiles ?? []) as ProfileRow[]).filter(row => row.email?.trim().toLowerCase() === admin.toLowerCase()),
  );
  const pages = own.length > 0 ? own.flatMap(o => o.pages) : [SAMPLE_PAGE];
  const email = renderEmail(pages);

  const result = await sendTransactionalEmail({
    to: admin,
    subject: TEST_SUBJECT_PREFIX + email.subject,
    text: email.text,
    html: email.html,
    headers: SUBSCRIPTION_EMAIL_HEADERS,
    from: FROM,
    replyTo: REPLY_TO,
  });

  // No address in the response: it lands in the workflow log.
  return {
    status: result.ok ? 200 : 502,
    body: { mode: 'test', sent: result.ok, pages: pages.length, usedSamplePage: own.length === 0, error: result.error ?? null },
  };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: our own functions and workflows call it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
