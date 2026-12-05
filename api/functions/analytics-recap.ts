// The analytics recap: every four weeks, an email to each claimed, verified artist profile saying
// how its Unstream page did — but only when there is something true and nonzero to say. Called by
// .github/workflows/analytics-recap.yml once a day; this file decides who is due.
//
// It was weekly to every artist at once, and paused in August 2026 for two reasons (#442): the
// whole roster in one minute used up Resend's free 100 emails a day and starved the saved-artist
// release alerts, and most weeks most artists had "3 views, 0 clicks" to report. Restarted for
// the winter 2026 growth plan (step 4 of the artist loop: the artist sees it worked) as:
//
// - Every four weeks, not every week, so each recap covers 28 days of activity.
// - Staggered. Each profile sits in one of RECAP_BUCKETS buckets, from a hash of its artist id, so
//   a bucket keeps its members as new artists claim. One bucket is due each week, in turn, so a
//   week's sends are about a quarter of the roster (about 40 of 153 profiles in November 2026).
// - Capped per day. The workflow stops a run at its `max_emails`, and it runs every day, so a
//   bucket too big for one day's allowance finishes the next day, inside the same week.
// - Nonzero only. A profile with nothing in the window is skipped (and not logged, so nothing is
//   recorded about it), and the email lists only the numbers that aren't zero.
//
// The first cycle starts on FIRST_CYCLE_MONDAY, 2027-01-04: its recaps cover the four weeks from
// December 7 to January 3. Before that date nothing is due, so merging and deploying send nothing.
//
// The window is fixed per cycle week (the 28 days before that week's Monday), not "the last 28
// days" from whenever the run happens, so a profile sent on Tuesday reports the same days as one
// sent on Monday, and a recap never overlaps the one before it.
//
// Never twice: each send is keyed in email_log on (analytics_recap, `<artist id>:<cycle Monday>`),
// read before choosing who to send to, with sendNotificationOnce's unique key as the guarantee. A
// failed send stays failed, like every other notification here.
//
// The preference column is still named weekly_analytics_recap: renaming it would mean a migration
// and an API change for a word. It is the "Analytics recap" switch on /settings.
//
// Reads artist_analytics with the service-role client (no RLS), the same table the artist's own
// /analytics page reads through its RPC. Page views there come from the browser with no bot
// filter yet (growth plan, "Read with care"), so the email says "views", never "people".

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient } from './db';
import { sendNotificationOnce, filterByPreference, subscriptionFooter, SUBSCRIPTION_EMAIL_HEADERS } from './notifications';
import { escapeHtml } from '../shared/html';
import { PLATFORMS } from '../shared/platform-registry';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult } from './http/endpoint';

export const NOTIFICATION_TYPE = 'analytics_recap';

export const RECAP_BUCKETS = 4;
export const RECAP_WINDOW_DAYS = 7 * RECAP_BUCKETS;

/** The Monday the first cycle's first bucket is due. A Monday, in UTC. */
export const FIRST_CYCLE_MONDAY = '2027-01-04';

/** Most sends one request makes. The workflow calls again until it reaches its daily cap. */
export const MAX_BATCH = 10;
const DEFAULT_BATCH = 5;

/** Between two sends in one request: Resend's rate limit is per second. */
const PAUSE_BETWEEN_SENDS_MS = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

/** YYYY-MM-DD of a UTC date. */
function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The Monday (UTC) on or before `date`. */
export function mondayOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/**
 * Which bucket a profile is in: FNV-1a over its artist id, so it never changes and doesn't depend
 * on who else has claimed. Hashing gives buckets of roughly equal size, not exactly equal: with
 * 153 profiles, about 38 each, give or take a handful.
 */
export function bucketOf(artistId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < artistId.length; i++) {
    hash ^= artistId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % RECAP_BUCKETS;
}

export interface RecapCycle {
  /** The bucket due this week. */
  bucket: number;
  /** This week's Monday, YYYY-MM-DD: the email_log key, so each profile gets one per cycle. */
  cycleKey: string;
  /** The window the recap reports, inclusive, YYYY-MM-DD: the 28 days before cycleKey. */
  from: string;
  to: string;
}

/** The bucket due in the week holding `now`, or null before the first cycle. */
export function cycleFor(now: Date): RecapCycle | null {
  const monday = mondayOf(now);
  const weeks = Math.round((monday.getTime() - Date.parse(`${FIRST_CYCLE_MONDAY}T00:00:00Z`)) / (7 * DAY_MS));
  if (weeks < 0) return null;
  return {
    bucket: weeks % RECAP_BUCKETS,
    cycleKey: isoDay(monday),
    from: isoDay(new Date(monday.getTime() - RECAP_WINDOW_DAYS * DAY_MS)),
    to: isoDay(new Date(monday.getTime() - DAY_MS)),
  };
}

export interface RecapTotals {
  /** Search appearances, streaming ones included. */
  searches: number;
  /** The share of `searches` from the extension or Mac app noticing someone streaming the artist. */
  streaming: number;
  views: number;
  releaseViews: number;
  clicks: number;
  /** Link clicks by platform id, most first. */
  clicksByPlatform: Array<{ platform: string; count: number }>;
}

/** Totals of the artist_analytics rows in the window. Metrics as in artist-activity.ts. */
export function summarize(rows: Array<{ metric: string; count: number }>): RecapTotals {
  const totals = { searches: 0, streaming: 0, views: 0, releaseViews: 0, clicks: 0 };
  const byPlatform = new Map<string, number>();
  for (const { metric, count } of rows) {
    if (metric === 'search' || metric === 'streaming') {
      totals.searches += count;
      if (metric === 'streaming') totals.streaming += count;
    } else if (metric === 'view') {
      totals.views += count;
    } else if (metric.startsWith('release_view:')) {
      totals.releaseViews += count;
    } else if (metric.startsWith('click:')) {
      totals.clicks += count;
      const platform = metric.slice('click:'.length);
      byPlatform.set(platform, (byPlatform.get(platform) ?? 0) + count);
    }
  }
  const clicksByPlatform = [...byPlatform.entries()]
    .map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform));
  return { ...totals, clicksByPlatform };
}

/** Nothing true and nonzero to say: no email. */
export function isEmpty(totals: RecapTotals): boolean {
  return totals.searches + totals.views + totals.releaseViews + totals.clicks === 0;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function formatDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** The email for one profile. Every line it lists is nonzero; call it only when !isEmpty(totals). */
export function renderRecap(
  artist: { name: string; slug: string },
  totals: RecapTotals,
  cycle: Pick<RecapCycle, 'from' | 'to'>,
): { subject: string; text: string; html: string } {
  const lines: string[] = [];
  if (totals.clicks > 0) {
    const platforms = totals.clicksByPlatform
      .map(({ platform, count }) => `${PLATFORMS[platform]?.name ?? platform} ${count}`)
      .join(', ');
    lines.push(`${plural(totals.clicks, 'click', 'clicks')} through to your links (${platforms})`);
  }
  if (totals.views > 0) lines.push(`${plural(totals.views, 'view', 'views')} of your artist page`);
  if (totals.releaseViews > 0) lines.push(`${plural(totals.releaseViews, 'view', 'views')} of your release pages`);
  if (totals.searches > 0) {
    const streaming = totals.streaming > 0
      ? `, ${totals.streaming} of them while someone was streaming you`
      : '';
    lines.push(`${plural(totals.searches, 'appearance', 'appearances')} in searches${streaming}`);
  }

  // The subject leads with the two numbers that matter most, in the order above.
  const headline = [
    totals.clicks > 0 ? plural(totals.clicks, 'link click', 'link clicks') : null,
    totals.views > 0 ? plural(totals.views, 'page view', 'page views') : null,
    totals.searches > 0 ? plural(totals.searches, 'search appearance', 'search appearances') : null,
    totals.releaseViews > 0 ? plural(totals.releaseViews, 'release page view', 'release page views') : null,
  ].filter((part): part is string => part !== null).slice(0, 2);
  const subject = `${artist.name} on Unstream, the last 4 weeks: ${headline.join(', ')}`;

  const period = `${formatDay(cycle.from)} to ${formatDay(cycle.to)}`;
  const analyticsUrl = `https://unstream.stream/analytics/${artist.slug}`;
  const pageUrl = `https://unstream.stream/a/${artist.slug}`;
  const intro = `Here's how ${artist.name} did on Unstream from ${period}:`;
  const share =
    'Every time you share your page, listeners get a one-click route to buying from you and supporting you directly.';
  const footer = subscriptionFooter(`you claimed ${artist.name} on Unstream and your analytics recap is on`);

  const text =
    `${intro}\n\n${lines.map(line => `- ${line}`).join('\n')}\n\n` +
    `See it day by day: ${analyticsUrl}\n\n${share} Your page: ${pageUrl}${footer.text}`;

  const html =
    `<p>Here's how <strong>${escapeHtml(artist.name)}</strong> did on Unstream from ${escapeHtml(period)}:</p>` +
    `<ul>${lines.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` +
    `<p><a href="${analyticsUrl}">See it day by day on your analytics page</a>.</p>` +
    `<p>${escapeHtml(share)} Your page: <a href="${pageUrl}">${pageUrl.replace('https://', '')}</a></p>` +
    footer.html;

  return { subject, text, html };
}

interface ProfileRow {
  artist_id: string;
  user_id: string;
  email: string | null;
  artists: { name: string; slug: string } | { name: string; slug: string }[] | null;
}

interface DueProfile {
  artistId: string;
  userId: string;
  email: string;
  artist: { name: string; slug: string };
}

/** The profiles email_log already holds this cycle's recap for, whatever its status. */
async function alreadyLogged(
  client: SupabaseClient,
  artistIds: string[],
  cycleKey: string,
): Promise<Set<string> | { error: string }> {
  if (artistIds.length === 0) return new Set();
  const { data, error } = await client
    .from('email_log')
    .select('reference_id')
    .eq('notification_type', NOTIFICATION_TYPE)
    .in('reference_id', artistIds.map(id => `${id}:${cycleKey}`));
  if (error) return { error: error.message };
  return new Set((data ?? []).map(row => (row.reference_id as string).split(':')[0]));
}

/** The address to send to: the profile's, else the account's own. */
async function resolveAddress(client: SupabaseClient, profile: DueProfile): Promise<string | null> {
  if (profile.email) return profile.email;
  const { data, error } = await client.auth.admin.getUserById(profile.userId);
  if (error || !data.user?.email) return null;
  return data.user.email;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function handleRequest({ query }: { query: Record<string, string | undefined> }): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };

  const send = query.mode === 'send';
  const batch = Math.min(Math.max(Number(query.batch) || DEFAULT_BATCH, 1), MAX_BATCH);

  const cycle = cycleFor(new Date());
  if (!cycle) {
    return { status: 200, body: { mode: send ? 'send' : 'dry-run', due: 0, firstCycle: FIRST_CYCLE_MONDAY } };
  }

  // 153 verified profiles on 2026-11-29, well under PostgREST's 1,000-row page.
  const { data: profiles, error: profilesError } = await client
    .from('artist_profiles')
    .select('artist_id, user_id, email, artists(name, slug)')
    .not('verified_at', 'is', null);
  if (profilesError) {
    Sentry.captureMessage('[analytics-recap] could not load verified profiles', {
      level: 'error',
      extra: { error: profilesError.message },
    });
    return { status: 503, body: { error: 'Profile read failed' } };
  }

  const inBucket: DueProfile[] = [];
  for (const row of (profiles ?? []) as ProfileRow[]) {
    const artist = Array.isArray(row.artists) ? row.artists[0] : row.artists;
    if (!artist?.slug || bucketOf(row.artist_id) !== cycle.bucket) continue;
    inBucket.push({ artistId: row.artist_id, userId: row.user_id, email: row.email?.trim() ?? '', artist });
  }
  inBucket.sort((a, b) => a.artistId.localeCompare(b.artistId));

  const enabled = new Set(await filterByPreference(client, [...new Set(inBucket.map(p => p.userId))], 'weekly_analytics_recap'));
  const optedIn = inBucket.filter(p => enabled.has(p.userId));

  const logged = await alreadyLogged(client, optedIn.map(p => p.artistId), cycle.cycleKey);
  if ('error' in logged) {
    // Send nothing rather than lean on failed inserts: tomorrow's run tries again.
    Sentry.captureException(new Error(`analytics-recap email_log read failed: ${logged.error}`));
    return { status: 502, body: { error: 'Email log read failed' } };
  }
  const remaining = optedIn.filter(p => !logged.has(p.artistId));

  // Walk the remaining profiles until `batch` emails are sent (or, in a dry run, to the end): a
  // profile with nothing to report is passed over, never logged, so the next run reads it again
  // and finds it still empty. About 40 small reads at most, once a day.
  let attempted = 0;
  let empty = 0;
  let wouldSend = 0;
  let noAddress = 0;
  let readFailed = 0;
  for (const profile of remaining) {
    if (send && attempted >= batch) break;

    const { data: rows, error } = await client
      .from('artist_analytics')
      .select('metric, count')
      .eq('artist_id', profile.artistId)
      .gte('date', cycle.from)
      .lte('date', cycle.to);
    if (error) {
      Sentry.captureException(error, { extra: { context: 'analytics-recap.analytics', artistId: profile.artistId } });
      readFailed++;
      continue;
    }

    const totals = summarize((rows ?? []) as Array<{ metric: string; count: number }>);
    if (isEmpty(totals)) {
      empty++;
      continue;
    }
    if (!send) {
      wouldSend++;
      continue;
    }

    const address = await resolveAddress(client, profile);
    if (!address) {
      noAddress++;
      continue;
    }
    if (attempted > 0) await pause(PAUSE_BETWEEN_SENDS_MS);
    const email = renderRecap(profile.artist, totals, cycle);
    await sendNotificationOnce({
      client,
      notificationType: NOTIFICATION_TYPE,
      referenceId: `${profile.artistId}:${cycle.cycleKey}`,
      recipientEmail: address,
      subject: email.subject,
      text: email.text,
      html: email.html,
      headers: SUBSCRIPTION_EMAIL_HEADERS,
    });
    attempted++;
  }

  // Counts only: no addresses, names or ids in the response, which lands in the workflow log.
  return {
    status: 200,
    body: {
      mode: send ? 'send' : 'dry-run',
      cycle: cycle.cycleKey,
      bucket: cycle.bucket,
      window: `${cycle.from}..${cycle.to}`,
      inBucket: inBucket.length,
      optedOut: inBucket.length - optedIn.length,
      alreadyLogged: logged.size,
      remainingBefore: remaining.length,
      ...(send ? { attempted } : { wouldSend }),
      empty,
      noAddress,
      readFailed,
    },
  };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: our own functions and workflows call it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
