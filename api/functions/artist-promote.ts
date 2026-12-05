// API endpoint: /api/artist-promote — release autopost settings for one artist, behind the
// Promote page (/promote/:slug). docs/specs/release-autopost-spec.md, "UI: a Promote page".
//
//   GET /api/artist-promote?artist={slug}   settings, the Buffer channels to choose from,
//                                            "Coming up" and "Recent", each post with where it stands
//   GET /api/artist-promote?artist={slug}&part=schedule
//                                            only "Coming up" and "Recent": what the page polls, so
//                                            it doesn't ask Buffer for organizations and channels
//   PUT /api/artist-promote?artist={slug}   save the settings, whole
//   GET /api/artist-promote?summary=1       only { available }: whether this account may use
//                                            Promote at all, for the button on /my-artists
//
// Two checks, both on every request: the feature gate (`canUseReleaseAutopost`, admin-only while
// the `releaseAutopost` flag is off) and the verified claim (only the artist's own verified owner).
// Everything the browser sends is checked against what Buffer and the database say, so what's
// saved is always something the sweep can act on.

import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { canUseReleaseAutopost } from './release-autopost-access';
import {
  defaultAutopostSettings,
  getAutopostArtist,
  getAutopostHistory,
  getAutopostReleases,
  getAutopostSettings,
  getAutopostSlotsSince,
  MAX_ATTEMPTS,
  saveAutopostSettings,
  type AutopostArtist,
  type AutopostRelease,
  type AutopostSettings,
} from './release-autopost-db';
import { PUSH_AHEAD_HOURS, planForArtist, toTemplateRelease } from './release-autopost-schedule';
import { imageCredit, variantsFor } from './autopost-channel-post';
import { canUseImageCredits } from './image-credits-access';
import { addDays, isValidTimezone, localDate, localInstant, recommendedPostsPerWeek } from './autopost-plan';
import { bufferState, bufferToken, usableChannels } from './promote-buffer';
import { buildCampaignView, buildScheduleView, type CampaignViewSlot, type LivePosts, type ViewSlot } from './autopost-schedule-view';
import { listAssets, type PromoteAsset } from './promote-assets-db';
import { listCampaigns } from './release-campaigns-db';
import { BufferNotConnectedError } from './buffer-db';
import { listChannelPosts } from './buffer-client';
import { getFeatureFlag } from './feature-flags';
import { getTipsLiveSlugs } from './tips-db';
import {
  AUTOPOST_KINDS,
  releaseTemplateVars,
  renderTemplate,
  renderVariant,
  supportTemplateVars,
  templateProblems,
  withCredit,
  type AutopostKind,
} from '../shared/autopost-templates';
import { Sentry, withSentry } from '../lib/sentry';

/** Variants an artist may keep per kind, and how long each may be. */
const MAX_VARIANTS = 5;
const MAX_TEMPLATE_LENGTH = 1000;
/** How far back "Recent" looks. */
const RECENT_DAYS = 14;

/** The image behind a key, as the page shows it. `cover` alone is a campaign's own release. */
function imageUrlFor(key: string | null, release: AutopostRelease | null, artist: AutopostArtist, uploads: PromoteAsset[]): string | null {
  if (!key) return null;
  if (key === 'photo') return artist.photoUrl;
  if (key === 'cover' || key.startsWith('cover:')) return release?.artworkUrl ?? null;
  if (key.startsWith('upload:')) return uploads.find(u => `upload:${u.id}` === key)?.url ?? null;
  return null;
}


async function takesTips(slug: string): Promise<boolean> {
  if (!(await getFeatureFlag('tipsFans'))) return false;
  return (await getTipsLiveSlugs([slug]))?.has(slug) ?? false;
}

/**
 * Where each post handed to Buffer stands there now, or null when Buffer can't be asked. Null shows
 * as "in Buffer" without a live status rather than failing the page: the schedule itself doesn't
 * depend on it.
 */
async function livePostStates(token: string | null, organizationId: string | null, stored: { bufferPostIds: { channelId: string }[] }[], since: string): Promise<LivePosts | null> {
  const channelIds = [...new Set(stored.flatMap(s => s.bufferPostIds.map(p => p.channelId)))];
  if (!token || !organizationId || channelIds.length === 0) return null;
  try {
    // A post is created in Buffer up to PUSH_AHEAD_HOURS before its slot, so from that far before.
    const createdSince = new Date(new Date(since).getTime() - PUSH_AHEAD_HOURS * 3_600_000).toISOString();
    const { posts, complete } = await listChannelPosts(token, organizationId, channelIds, createdSince);
    return { posts: new Map(posts.map(p => [p.id, p])), complete };
  } catch (error) {
    if (!(error instanceof BufferNotConnectedError)) {
      Sentry.captureException(error, { tags: { area: 'release-autopost', kind: 'live-post-states' } });
    }
    return null;
  }
}

/**
 * Check a settings body against Buffer and the rules, and return what to save, or what's wrong.
 * Nothing the browser sends is stored without passing through here.
 */
async function validatedSettings(body: Record<string, unknown>, current: AutopostSettings): Promise<{ settings: AutopostSettings } | { error: string; problems?: Record<string, string[]> }> {
  const next: AutopostSettings = { ...current };

  if (typeof body.enabled !== 'boolean') return { error: 'enabled must be true or false' };
  next.enabled = body.enabled;

  if (body.postsPerWeek === null) next.postsPerWeek = null;
  else if (Number.isInteger(body.postsPerWeek) && (body.postsPerWeek as number) >= 1 && (body.postsPerWeek as number) <= 7) next.postsPerWeek = body.postsPerWeek as number;
  else return { error: 'Posts a week must be 1 to 7, or Recommended' };

  if (typeof body.timezone !== 'string' || !isValidTimezone(body.timezone)) return { error: 'That timezone isn’t valid' };
  next.timezone = body.timezone;

  if (body.postTime === null) next.postTime = null;
  else if (typeof body.postTime === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.postTime)) next.postTime = body.postTime;
  else return { error: 'Posting time must be HH:MM, or Recommended' };

  const kindsOff = Array.isArray(body.kindsOff) ? body.kindsOff : [];
  if (!kindsOff.every(k => (AUTOPOST_KINDS as readonly unknown[]).includes(k))) return { error: 'Unknown kind of post' };
  next.kindsOff = [...new Set(kindsOff as AutopostKind[])];

  // Templates: only the artist's own variants are stored; a kind left out uses the defaults.
  if (body.templates === null || body.templates === undefined) {
    next.templates = null;
  } else if (typeof body.templates === 'object' && !Array.isArray(body.templates)) {
    const templates: Partial<Record<AutopostKind, string[]>> = {};
    const problems: Record<string, string[]> = {};
    for (const [kind, variants] of Object.entries(body.templates as Record<string, unknown>)) {
      if (!(AUTOPOST_KINDS as readonly string[]).includes(kind)) return { error: `Unknown kind of post: ${kind}` };
      if (!Array.isArray(variants) || variants.length > MAX_VARIANTS || !variants.every(v => typeof v === 'string')) {
        return { error: `Up to ${MAX_VARIANTS} variants for each kind of post` };
      }
      const kept = (variants as string[]).map(v => v.trim()).filter(Boolean);
      const found = kept.flatMap(v => (v.length > MAX_TEMPLATE_LENGTH ? [`Over ${MAX_TEMPLATE_LENGTH} characters`] : templateProblems(v)));
      if (found.length) problems[kind] = [...new Set(found)];
      if (kept.length) templates[kind as AutopostKind] = kept;
    }
    if (Object.keys(problems).length) return { error: 'Some templates need fixing', problems };
    next.templates = Object.keys(templates).length ? templates : null;
  } else {
    return { error: 'templates must be an object' };
  }

  // Buffer: an organization this account belongs to, and channels it has that autopost writes for.
  const organizationId = typeof body.organizationId === 'string' && body.organizationId ? body.organizationId : null;
  const wantedChannels = Array.isArray(body.channelIds) ? body.channelIds.filter((id): id is string => typeof id === 'string') : [];
  if (organizationId) {
    const state = await bufferState(await bufferToken(current.userId), organizationId);
    if (!state.connected) return { error: 'Connect Buffer first' };
    if (state.organizationId !== organizationId) return { error: 'That isn’t one of your Buffer organizations' };
    next.organizationId = organizationId;
    next.channelIds = usableChannels(state, [...new Set(wantedChannels)]).map(c => c.id);
  } else {
    next.organizationId = null;
    next.channelIds = [];
  }

  if (next.enabled && (!next.organizationId || next.channelIds.length === 0)) {
    return { error: 'Choose a Buffer organization and at least one channel before switching it on' };
  }

  // Switching on starts the clock for release moments; saving while on keeps it. Saving also
  // clears a pause: the artist acting on the page is the fix, and the sweep pauses again if not.
  if (next.enabled && !current.enabled) next.enabledAt = new Date().toISOString();
  next.pausedReason = null;
  return { settings: next };
}

/**
 * "Coming up" and "Recent": the plan, what the sweep has handed to Buffer, and where each post
 * stands there, with the artist's campaign posts beside autopost's.
 */
async function scheduleState(
  artist: AutopostArtist,
  settings: AutopostSettings,
  token: string | null,
  releases: AutopostRelease[],
  tips: boolean,
  now: Date,
  /** Whether this account has image credits: without, posts are previewed without {credit}. */
  credits: boolean,
) {
  const today = localDate(now.toISOString(), settings.timezone);
  const since = addDays(today, -RECENT_DAYS);
  const [history, stored, uploads, campaigns] = await Promise.all([
    getAutopostHistory(artist.id, now),
    getAutopostSlotsSince(artist.id, since),
    listAssets(artist.id),
    listCampaigns(artist.id),
  ]);
  const campaignPosts = campaigns.flatMap(c => c.posts
    .filter(p => p.postDate >= since)
    .map(p => ({
      id: p.id,
      step: p.step,
      at: p.slotAt ?? localInstant(p.postDate, settings.postTime ?? '00:00', settings.timezone),
      date: p.postDate,
      releaseId: c.releaseId,
      releaseDate: c.releaseDate,
      imageKey: p.imageKey,
      text: p.text,
      status: p.status,
      attempts: p.attempts,
      error: p.error,
      bufferPostIds: p.bufferPostIds,
      captions: p.captions,
    })));

  // Only asked when something is in Buffer to ask about.
  const inBuffer = [...stored, ...campaignPosts].filter(s => s.status === 'pushed');
  const live = inBuffer.length > 0
    ? await livePostStates(token, settings.organizationId, inBuffer, localInstant(since, '00:00', settings.timezone))
    : null;

  // Before it's switched on, "Coming up" shows what switching on now would post.
  const plan = planForArtist({ ...settings, enabledAt: settings.enabledAt ?? now.toISOString() }, artist, releases, history, { uploads, campaigns }, now);
  const view = buildScheduleView({ plan, stored, live, today, pushAheadHours: PUSH_AHEAD_HOURS, maxAttempts: MAX_ATTEMPTS });
  const campaignView = buildCampaignView({ posts: campaignPosts, live, today, pushAheadHours: PUSH_AHEAD_HOURS, maxAttempts: MAX_ATTEMPTS });

  const byId = new Map(releases.map(r => [r.id, r]));
  /** The credit of the image a post goes out with, as the sweep will find it (resolveImage). */
  const creditFor = (key: string | null, releaseId: string | null) => {
    if (!credits) return null;
    const coverOf = key === 'cover' ? releaseId : key?.startsWith('cover:') ? key.slice('cover:'.length) : null;
    return imageCredit(key, { cover: coverOf ? byId.get(coverOf)?.artworkCredit ?? null : null, photo: artist.photoCredit, uploads });
  };
  /** What was actually sent, once it's in Buffer: the networks other than Instagram, where there's one. */
  const sentCaption = (captions: ViewSlot['captions']) => {
    const sent = captions ? Object.values(captions) : [];
    return sent.find(c => c.service !== 'instagram') ?? sent[0];
  };

  const describe = (slot: ViewSlot) => {
    const release = slot.releaseId ? byId.get(slot.releaseId) ?? null : null;
    const shown = sentCaption(slot.captions);
    let text: string | null;
    if (shown) {
      text = shown.text;
    } else {
      const vars = release
        ? releaseTemplateVars(toTemplateRelease(release), artist, { postDate: slot.date, instagram: false })
        : supportTemplateVars(artist, { takesTips: tips, instagram: false });
      const credited = withCredit(vars, creditFor(slot.imageKey, slot.releaseId));
      text = renderVariant(variantsFor(slot.kind, settings.templates), slot.templateIndex, credited)?.text ?? null;
    }
    return {
      at: slot.at,
      date: slot.date,
      kind: slot.kind as AutopostKind | 'campaign',
      step: null as string | null,
      release: release ? { title: release.title, slug: release.slug } : null,
      imageUrl: shown?.imageUrl ?? imageUrlFor(slot.imageKey, release, artist, uploads),
      imageOnInstagram: slot.imageOnInstagram,
      text,
      state: slot.state,
    };
  };

  const describeCampaign = (post: CampaignViewSlot & { releaseDate: string }) => {
    const release = byId.get(post.releaseId) ?? null;
    const shown = post.status === 'pushed' ? sentCaption(post.captions) : undefined;
    const text = shown?.text ?? (release
      ? renderTemplate(post.text, withCredit(releaseTemplateVars(
        { ...toTemplateRelease(release), releaseDate: post.releaseDate, datePrecision: 'day' },
        artist,
        { postDate: post.date, instagram: false },
      ), creditFor(post.imageKey, post.releaseId)))
      : null);
    return {
      at: post.at,
      date: post.date,
      kind: 'campaign' as const,
      step: post.step,
      release: release ? { title: release.title, slug: release.slug } : null,
      imageUrl: shown?.imageUrl ?? imageUrlFor(post.imageKey, release, artist, uploads),
      imageOnInstagram: post.imageKey !== null,
      text,
      state: post.state,
    };
  };

  const byTime = (a: { at: string }, b: { at: string }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  const releaseDates = new Map(campaignPosts.map(p => [p.id, p.releaseDate]));
  const withDate = (p: CampaignViewSlot) => ({ ...p, releaseDate: releaseDates.get(p.id)! });
  return {
    // `today` is the artist's own date, so the page splits "Coming up" into weeks from their today.
    today,
    comingUp: [...view.upcoming.map(describe), ...campaignView.upcoming.map(p => describeCampaign(withDate(p)))].sort(byTime),
    recent: [...view.recent.map(describe), ...campaignView.recent.map(p => describeCampaign(withDate(p)))].sort(byTime).reverse(),
  };
}

/** Everything the Promote page shows. */
async function pageState(artist: AutopostArtist, settings: AutopostSettings, saved: boolean, credits: boolean) {
  const now = new Date();
  const token = await bufferToken(settings.userId);
  const [releases, tips, buffer] = await Promise.all([
    getAutopostReleases(artist.id),
    takesTips(artist.slug),
    bufferState(token, settings.organizationId),
  ]);
  const schedule = await scheduleState(artist, settings, token, releases, tips, now, credits);

  // The newest release, for previewing templates as the artist edits them.
  const newest = [...releases].sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))[0];

  return {
    available: true,
    artist: { name: artist.name, slug: artist.slug, photoUrl: artist.photoUrl },
    saved,
    settings: {
      enabled: settings.enabled,
      enabledAt: settings.enabledAt,
      postsPerWeek: settings.postsPerWeek,
      timezone: settings.timezone,
      postTime: settings.postTime,
      organizationId: settings.organizationId,
      channelIds: settings.channelIds,
      kindsOff: settings.kindsOff,
      templates: settings.templates,
      pausedReason: settings.pausedReason,
    },
    releaseCount: releases.length,
    recommendedPerWeek: recommendedPostsPerWeek(releases.length),
    takesTips: tips,
    previewRelease: newest ? toTemplateRelease(newest) : null,
    // Whether the template editor shows {credit} and Unstream's wording with its credit line:
    // the `imageCredits` gate.
    imageCredits: credits,
    // For the template editor's preview: release posts usually carry their cover, support posts
    // the artist's photo or an upload.
    previewCredits: credits ? { cover: newest?.artworkCredit ?? null, photo: artist.photoCredit } : null,
    buffer,
    ...schedule,
  };
}

/** Only what changes on its own between visits: the schedule, and whether posting stopped. */
async function schedulePart(artist: AutopostArtist, settings: AutopostSettings, credits: boolean) {
  const now = new Date();
  const token = await bufferToken(settings.userId);
  const [releases, tips] = await Promise.all([getAutopostReleases(artist.id), takesTips(artist.slug)]);
  return { pausedReason: settings.pausedReason, ...(await scheduleState(artist, settings, token, releases, tips, now, credits)) };
}

async function handleRequest({ method, user, query, body }: SignedInRequest): Promise<EndpointResult> {
  // The gate first, so nothing about the feature, or the artist, is said to anyone it excludes.
  if (!(await canUseReleaseAutopost(user.email))) return { status: 200, body: { available: false } };
  // /my-artists asks only whether to show the Promote button, before any artist is chosen, so the
  // gate's answer is the whole answer: no artist, database or Buffer read. The tips summary
  // (`/api/tips/settings?summary=1`) is the precedent.
  if (method === 'GET' && query.summary === '1') return { status: 200, body: { available: true } };

  const slug = query.artist;
  if (!slug) return { status: 400, body: { error: 'artist is required' } };

  try {
    const artist = await getAutopostArtist({ slug });
    if (!artist) return { status: 404, body: { error: 'Artist not found' } };
    if (artist.verifiedOwnerId !== user.userId) return { status: 403, body: { error: 'Only this artist’s verified owner can set this up' } };

    const stored = await getAutopostSettings(artist.id);
    // A claim that changed hands: the old owner's settings (and Buffer) are not the new owner's.
    const current = stored && stored.userId === user.userId ? stored : defaultAutopostSettings(artist.id, user.userId);

    const credits = await canUseImageCredits(user.email);
    if (method === 'GET') {
      if (query.part === 'schedule') return { status: 200, body: await schedulePart(artist, current, credits) };
      return { status: 200, body: await pageState(artist, current, Boolean(stored), credits) };
    }

    // PUT from here on: the wrapper has already refused every other method.
    const result = await validatedSettings(body, current);
    if ('error' in result) return { status: 400, body: result };
    await saveAutopostSettings(result.settings);
    return { status: 200, body: await pageState(artist, result.settings, true, credits) };
  } catch (error) {
    Sentry.captureException(error, { tags: { area: 'release-autopost', kind: `artist-promote:${method}` }, extra: { slug } });
    return { status: 500, body: { error: 'Something went wrong. Try again in a moment.' } };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "public posting: sends posts to an artist's social accounts" },
  cors: 'site',
  methods: ['GET', 'PUT'],
  auth: 'accountWithSecondStep',
  rateLimit: 'account',
  jsonBody: true,
}, handleRequest));
