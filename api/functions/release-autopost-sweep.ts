// The release autopost sweep: hand each artist's next posts to their Buffer
// (docs/specs/release-autopost-spec.md, "How it runs"). It also sends release campaigns' posts,
// by the same rules and through the same checks: there is no second scheduler.
//
// Autopost posts to the channels ticked on the Autopost tab; **a campaign posts to its own**
// (`release_campaigns.channel_ids`, 2026-11-03). Both come from the one Buffer connection and the
// one organization on the settings row, so Buffer is still asked for its channels once per artist.
//
// Invoked every 6 hours by .github/workflows/release-autopost-sweep.yml, the recatalog-sweep
// precedent: there are no scheduled Netlify functions in this repo. For each artist with
// autopost on, it plans the next PLAN_HORIZON_DAYS exactly as the Promote page's "Coming up" does
// (`planForArtist`), and hands Buffer every slot due in the next PUSH_AHEAD_HOURS as a scheduled post:
// at the artist's set time, or with "Pick days & times for me", at a time from each channel's
// own Buffer posting schedule that day (`queueTimeOn`). A slot no channel has a time for (a day
// the artist paused in Buffer, say) is left unclaimed and listed in the summary as `unscheduled`,
// not failed: it isn't retried, and nothing is reported to Sentry.
//
// ## Who it posts for
//
// Only an artist whose settings owner still holds the verified claim, and passes the feature
// gate (`canUseReleaseAutopost`): while the `releaseAutopost` flag is off, that's the admin's
// own artists and nobody else's, whatever rows exist.
//
// ## Why it can run twice safely
//
// Each slot is claimed in the database before Buffer is called (`claimSlot`, a unique
// (artist_id, slot_at)), so a second run, or one overlapping this, finds it taken. A run that
// dies between the claim and Buffer leaves the slot claimed: a missed post rather than a doubled
// one. Once a post is in the artist's Buffer, Unstream never edits or deletes it.
//
// ## Why 72 hours ahead
//
// Only a few of Unstream's own posts sit in a channel's queue at once, a change in the meantime
// (a release hidden, autopost switched off) is caught before posting, and the artist sees every
// post in Buffer before it goes.
//
// ## A full Buffer queue
//
// Buffer's free plan holds 10 scheduled posts per channel, **the artist's own included**, so a
// channel can be full whatever Unstream does. A post every channel refused for that alone is
// handed back without spending an attempt (`releaseSlot`, `releaseCampaignPost`): nothing reached
// Buffer, and the queue frees up only as the artist's other posts go out, so later runs keep
// trying until its time passes. A full queue is the artist's Buffer, not a fault here, so it
// isn't reported to Sentry; the Promote page shows Buffer's words, and the summary lists it.
//
// ## Why it returns a real summary
//
// Same reason as recatalog-sweep: a scheduled job that reports success unconditionally is a
// silent failure. The workflow prints the summary and fails on anything but a 200.

import { addDays, localDate, localInstant, QUEUE_LEAD_MS, queueTimeOn, type PlannedPost, type QueueTime } from './autopost-plan';
import { AUTOPOST_TAG, CAMPAIGN_TAG, PUSH_AHEAD_HOURS, isDueToPush, planForArtist } from './release-autopost-schedule';
import { buildCampaignChannelPost, buildChannelPost, imageAltText, imageCredit, isAutopostNetwork, type ChannelPost } from './autopost-channel-post';
import { findStoredUpload, fitsInstagram, mediaBucketFromEnv, promoteBucketsFromEnv, scrubSafeSettingNames, storeImageFromUrl, type MediaBucket, type PromoteBuckets, type StoredImage } from './autopost-media';
import { listAssets, moveLegacyUploads, purgeRemovedAssets, type PromoteAsset } from './promote-assets-db';
import {
  artistsWithCampaignPostsDue,
  claimCampaignPost,
  finishCampaignPost,
  listCampaigns,
  releaseCampaignPost,
  type Campaign,
  type CampaignPost,
} from './release-campaigns-db';
import {
  claimSlot,
  finishSlot,
  getActiveAutopostSettings,
  getAutopostSettings,
  getAutopostArtist,
  getAutopostHistory,
  getAutopostReleases,
  getUserEmail,
  MAX_ATTEMPTS,
  pauseAutopost,
  releaseSlot,
  type AutopostArtist,
  type AutopostRelease,
  type AutopostSettings,
  type SlotOutcome,
} from './release-autopost-db';
import { canUseReleaseAutopost } from './release-autopost-access';
import { canUseImageCredits } from './image-credits-access';
import { BufferNotConnectedError, usableAccessToken } from './buffer-db';
import { createPost, ensureTag, isQueueFullError, listChannelSchedules, listChannels, type ChannelSchedule } from './buffer-client';
import { getFeatureFlag } from './feature-flags';
import { getTipsLiveSlugs } from './tips-db';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult } from './http/endpoint';

/**
 * Start no new artist after this long. An ordinary function has about ten seconds, and one
 * artist with posts due costs a few (an image copy, a Buffer call per channel). Artists not
 * reached wait for the next run, six hours later, well inside the 72 hours their posts are
 * pushed ahead.
 */
const START_BUDGET_MS = 5_000;

interface ArtistResult {
  artistId: string;
  /** Why nothing was pushed for this artist, when that's not simply "nothing due". */
  skipped?: string;
  pushed: number;
  failed: number;
  /**
   * Posts no channel could take, with why: left unclaimed (or handed back), never failed. A day
   * no channel has a posting time for (one the artist paused in Buffer), a campaign whose
   * channels have all gone from Buffer, or every channel's Buffer queue full: none is retried
   * away, and each comes round again on the next run.
   */
  unscheduled: { date: string; reasons: string[] }[];
}

type SweepChannel = { id: string; service: string; schedule: ChannelSchedule | null };

/**
 * When this slot goes out on one channel: the artist's set time, or with "Pick days & times
 * for me", a time from that channel's Buffer posting schedule that day. A set time that has
 * passed is none, as queueTimeOn's are: a campaign post handed back for a full Buffer queue is
 * retried through its own day (its filter is by date), and must not reach Buffer in the past.
 */
function channelTime(slot: { at: string; date: string }, channel: SweepChannel, settings: AutopostSettings, now: Date): QueueTime {
  if (settings.postTime !== null) {
    return new Date(slot.at).getTime() >= now.getTime() + QUEUE_LEAD_MS
      ? { at: slot.at }
      : { none: `its posting time on ${slot.date} has passed` };
  }
  if (!channel.schedule) return { none: 'Buffer sent no posting schedule for it' };
  return queueTimeOn(slot.date, channel.schedule.postingSchedule, channel.schedule.timezone || settings.timezone, now);
}

interface ImageContext {
  artist: AutopostArtist;
  releases: Map<string, AutopostRelease>;
  uploads: Map<string, PromoteAsset>;
  /** The cards bucket, where covers and the artist's photo are copied. */
  bucket: MediaBucket;
  /** Where the artist's uploads are kept (`promoteBucketsFromEnv`). */
  uploadBuckets: PromoteBuckets;
  /** Whether the owner has image credits (`canUseImageCredits`): {credit} and upload alt text. */
  credits: boolean;
}

/**
 * The image behind a key, where Buffer can fetch it, with its alt text and credit: an upload is
 * already in the bucket; a cover or the artist's photo is copied there first. `cover` alone is a
 * campaign's own release. Null with why when it can't be had, and then the post goes without it,
 * and without a credit.
 */
async function resolveImage(imageKey: string | null, releaseId: string | null, ctx: ImageContext): Promise<{ image: (StoredImage & { altText: string; credit: string | null }) | null; error: string | null }> {
  if (!imageKey) return { image: null, error: null };
  const release = releaseId ? ctx.releases.get(releaseId) ?? null : null;
  const coverOf = imageKey === 'cover' ? releaseId : imageKey.startsWith('cover:') ? imageKey.slice('cover:'.length) : null;
  const cover = coverOf ? ctx.releases.get(coverOf) ?? null : null;
  const credit = ctx.credits
    ? imageCredit(imageKey, { cover: cover?.artworkCredit ?? null, photo: ctx.artist.photoCredit, uploads: [...ctx.uploads.values()] })
    : null;
  const altText = imageAltText(imageKey, ctx.artist.name, release?.title ?? null);
  if (imageKey.startsWith('upload:')) {
    const upload = ctx.uploads.get(imageKey.slice('upload:'.length));
    if (!upload) return { image: null, error: 'Image: the upload was removed' };
    // Uploads are stored once and never rewritten, unlike copied covers, so check one is still
    // there before Buffer is handed it: otherwise every channel fails with Buffer's vague
    // "Image could not be read from its URL" and the slot burns its retries on it.
    // Tried at its row's address, then in the uploads bucket and the cards bucket, so an upload
    // still waiting to be copied over (or copied but not yet rewritten) keeps working.
    const found = await findStoredUpload(ctx.uploadBuckets, upload);
    if (found.status === 'missing') {
      Sentry.captureMessage('[release-autopost] an upload is missing from storage', {
        level: 'warning',
        tags: { area: 'release-autopost', kind: 'upload-missing' },
        extra: { artistId: ctx.artist.id, imageKey, uploadedAt: upload.createdAt },
      });
      return { image: null, error: 'Image: the uploaded image is missing from storage. Upload it again in Promote.' };
    }
    return { image: { url: found.url, width: upload.width, height: upload.height, altText: (ctx.credits && upload.altText) || altText, credit }, error: null };
  }
  const source = imageKey === 'photo' ? ctx.artist.photoUrl : cover?.artworkUrl ?? null;
  if (!source) return { image: null, error: null };
  try {
    return { image: { ...(await storeImageFromUrl(ctx.bucket, source)), altText, credit }, error: null };
  } catch (error) {
    // Posted without it (Instagram skips); reported, since a cover that won't copy is worth knowing.
    Sentry.captureMessage('[release-autopost] image could not be copied', {
      level: 'warning',
      tags: { area: 'release-autopost', kind: 'image-copy' },
      extra: { artistId: ctx.artist.id, imageKey, error: String(error) },
    });
    return { image: null, error: `Image: ${error instanceof Error ? error.message : String(error)}` };
  }
}

type Sent = Pick<SlotOutcome, 'bufferPostIds' | 'captions'> & {
  /** Channels Buffer was asked to take the post on. */
  asked: number;
  /** One line per channel whose Buffer queue was full: kept apart from `errors`, never reported. */
  queueFull: string[];
};

/** Hand one post to Buffer on each channel that has a time for it. Throws only BufferNotConnectedError. */
async function sendToChannels(
  timed: { channel: SweepChannel; time: QueueTime }[],
  token: string,
  build: (channel: SweepChannel, at: string) => ChannelPost,
  errors: string[],
): Promise<Sent> {
  const sent: Sent = { bufferPostIds: [], captions: {}, asked: 0, queueFull: [] };
  for (const { channel, time } of timed) {
    if ('none' in time) continue;
    const post = build(channel, time.at);
    if (!post.ok) {
      errors.push(`${channel.service}: ${post.reason}`);
      continue;
    }
    sent.asked++;
    try {
      const result = await createPost(token, post.input);
      const created = result.created[0];
      if (created) {
        sent.bufferPostIds.push({ channelId: channel.id, postId: created.id });
        sent.captions[channel.id] = { service: channel.service, text: post.text, imageUrl: post.imageUrl };
      } else {
        const message = result.errors.map(e => e.message).join('; ') || 'Buffer refused the post';
        (isQueueFullError(message) ? sent.queueFull : errors).push(`${channel.service}: ${message}`);
      }
    } catch (error) {
      if (error instanceof BufferNotConnectedError) throw error;
      errors.push(`${channel.service}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return sent;
}

/** Every channel Buffer was asked refused only because its queue was full: hand the post back. */
function onlyQueueFull(sent: Sent): boolean {
  return sent.bufferPostIds.length === 0 && sent.asked > 0 && sent.queueFull.length === sent.asked;
}

async function takesTips(slug: string): Promise<boolean> {
  if (!(await getFeatureFlag('tipsFans'))) return false;
  return (await getTipsLiveSlugs([slug]))?.has(slug) ?? false;
}

async function pushSlot(
  slot: PlannedPost,
  ctx: ImageContext & {
    settings: AutopostSettings;
    /** `schedule` is read only for "Pick days & times for me", and null otherwise. */
    channels: SweepChannel[];
    token: string;
    tagId: string;
    tips: boolean;
    now: Date;
  },
): Promise<'pushed' | 'failed' | 'taken' | { unscheduled: string[] }> {
  const { settings, artist, releases } = ctx;

  // Each channel's time first, before anything is claimed or copied. A day with no time on any
  // channel (one the artist paused in Buffer, say) isn't a failure to retry and report: the slot
  // is left unclaimed, and its post comes round again on a later day.
  const timed = ctx.channels.map(channel => ({ channel, time: channelTime(slot, channel, settings, ctx.now) }));
  const untimed = timed.flatMap(t => 'none' in t.time ? [`${t.channel.service}: ${t.time.none}`] : []);
  if (untimed.length === timed.length) return { unscheduled: untimed };

  const id = await claimSlot({
    artistId: artist.id,
    slotAt: slot.at,
    slotDate: slot.date,
    kind: slot.kind,
    releaseId: slot.releaseId,
    templateIndex: slot.templateIndex,
    imageKey: slot.imageKey,
    imageOnInstagram: slot.imageOnInstagram,
  });
  if (!id) return 'taken';

  const release = slot.releaseId ? releases.get(slot.releaseId) ?? null : null;

  // One copy per slot, shared by every channel.
  const { image, error: imageError } = await resolveImage(slot.imageKey, slot.releaseId, ctx);
  const errors: string[] = [...(imageError ? [imageError] : []), ...untimed];

  const { asked, queueFull, ...sent } = await sendToChannels(timed, ctx.token, (channel, at) => buildChannelPost({
    slot: { ...slot, at },
    channel,
    artist: { name: artist.name, slug: artist.slug },
    release,
    templates: settings.templates,
    takesTips: ctx.tips,
    image,
    imageFitsInstagram: image ? fitsInstagram(image) : false,
    tagId: ctx.tagId,
  }), errors);

  const recorded = [...errors, ...queueFull];
  const released = onlyQueueFull({ ...sent, asked, queueFull });
  // Pushed once Buffer took it on any channel. A channel that refused is recorded, not retried:
  // retrying the slot would post again to the channels that accepted it.
  const status = sent.bufferPostIds.length > 0 ? 'pushed' : 'failed';
  if (released) await releaseSlot(id, recorded.join(' · '));
  else await finishSlot(id, { ...sent, status, error: recorded.length ? recorded.join(' · ') : null });

  // Everything but a full queue, as before: a refusal that isn't the artist's Buffer being full
  // is worth knowing about whether or not the slot is handed back.
  if (errors.length) {
    Sentry.captureMessage('[release-autopost] a slot did not reach every channel', {
      level: status === 'failed' ? 'error' : 'warning',
      tags: { area: 'release-autopost', kind: status === 'failed' ? 'slot-failed' : 'channel-skipped' },
      extra: { artistId: artist.id, slotAt: slot.at, kind: slot.kind, errors, queueFull },
    });
  }
  return released ? { unscheduled: recorded } : status;
}

/**
 * Send one campaign post, the way pushSlot sends an autopost: each channel's time first, then the
 * claim, then the image, then Buffer. The artist's words are filled with the release's facts now,
 * with the campaign's confirmed release date as {date}.
 */
async function pushCampaignPost(
  post: CampaignPost,
  campaign: Campaign,
  ctx: ImageContext & { settings: AutopostSettings; channels: SweepChannel[]; token: string; tagId: string; now: Date },
): Promise<'pushed' | 'failed' | 'taken' | { unscheduled: string[] }> {
  const { settings, artist } = ctx;
  const at = localInstant(post.postDate, settings.postTime ?? '00:00', settings.timezone);
  // The campaign's own channels, not autopost's. None left in Buffer isn't a failure to retry
  // away: the post waits, and goes out if the artist fixes its channels before its day.
  if (ctx.channels.length === 0) return { unscheduled: ['none of this campaign’s channels is in Buffer any more'] };
  const timed = ctx.channels.map(channel => ({ channel, time: channelTime({ at, date: post.postDate }, channel, settings, ctx.now) }));
  const untimed = timed.flatMap(t => 'none' in t.time ? [`${t.channel.service}: ${t.time.none}`] : []);
  if (untimed.length === timed.length) return { unscheduled: untimed };

  if (!(await claimCampaignPost(post, at))) return 'taken';

  const release = ctx.releases.get(campaign.releaseId);
  const errors: string[] = [...untimed];
  let sent: Sent = { bufferPostIds: [], captions: {}, asked: 0, queueFull: [] };
  if (!release) {
    // Hidden, merged away or no longer sold on the artist's own links since the campaign began.
    errors.push('The release no longer qualifies');
  } else {
    const { image, error: imageError } = await resolveImage(post.imageKey, campaign.releaseId, ctx);
    if (imageError) errors.unshift(imageError);
    const templateRelease = { ...release, releaseDate: campaign.releaseDate, datePrecision: 'day' };
    sent = await sendToChannels(timed, ctx.token, (channel, channelAt) => buildCampaignChannelPost({
      at: channelAt,
      date: post.postDate,
      text: post.text,
      channel,
      artist: { name: artist.name, slug: artist.slug },
      release: templateRelease,
      image,
      imageFitsInstagram: image ? fitsInstagram(image) : false,
      tagId: ctx.tagId,
    }), errors);
  }

  const recorded = [...errors, ...sent.queueFull];
  const released = onlyQueueFull(sent);
  const status = sent.bufferPostIds.length > 0 ? 'pushed' : 'failed';
  if (released) await releaseCampaignPost(post, recorded.join(' · '));
  else await finishCampaignPost(post.id, {
    bufferPostIds: sent.bufferPostIds,
    captions: sent.captions,
    status,
    error: recorded.length ? recorded.join(' · ') : null,
  });
  if (errors.length) {
    Sentry.captureMessage('[release-autopost] a campaign post did not reach every channel', {
      level: status === 'failed' ? 'error' : 'warning',
      tags: { area: 'release-autopost', kind: status === 'failed' ? 'campaign-failed' : 'campaign-channel-skipped' },
      extra: { artistId: artist.id, campaignId: campaign.id, postDate: post.postDate, errors, queueFull: sent.queueFull },
    });
  }
  return released ? { unscheduled: recorded } : status;
}

async function sweepArtist(settings: AutopostSettings, bucket: MediaBucket, uploadBuckets: PromoteBuckets, now: Date): Promise<ArtistResult> {
  const result: ArtistResult = { artistId: settings.artistId, pushed: 0, failed: 0, unscheduled: [] };

  // The claim, then the gate: both rechecked every run, never trusted from when it was set up.
  const artist = await getAutopostArtist(settings.artistId);
  if (!artist || artist.verifiedOwnerId !== settings.userId) return { ...result, skipped: 'owner no longer holds the verified claim' };
  const email = await getUserEmail(settings.userId);
  if (!(await canUseReleaseAutopost(email))) return { ...result, skipped: 'not allowed by the releaseAutopost flag' };
  // The organization is shared by autopost and every campaign; the channels are not, so an artist
  // with none ticked for autopost may still have a campaign to send.
  if (!settings.organizationId) return { ...result, skipped: 'not set up: no Buffer organization' };

  const [releases, history, uploads, campaigns] = await Promise.all([
    getAutopostReleases(artist.id),
    getAutopostHistory(artist.id, now),
    listAssets(artist.id),
    listCampaigns(artist.id),
  ]);

  // Autopost's own posts only while it's switched on with somewhere to post; campaign posts
  // whether it is or not.
  let due = settings.enabled && settings.enabledAt && settings.channelIds.length > 0
    ? planForArtist({ ...settings, enabledAt: settings.enabledAt }, artist, releases, history, { uploads, campaigns }, now)
      .filter(p => isDueToPush(p, now, PUSH_AHEAD_HOURS))
    : [];
  const today = localDate(now.toISOString(), settings.timezone);
  const campaignDue = campaigns.flatMap(campaign => campaign.posts
    .filter(p => p.status === 'planned' || (p.status === 'failed' && p.attempts < MAX_ATTEMPTS))
    // A post whose day has passed unsent stays that way: it isn't sent late.
    .filter(p => p.postDate >= today)
    .filter(p => isDueToPush({ at: localInstant(p.postDate, settings.postTime ?? '00:00', settings.timezone) }, now, PUSH_AHEAD_HOURS))
    .map(post => ({ post, campaign })));
  if (due.length === 0 && campaignDue.length === 0) return result;

  let token: string;
  try {
    token = await usableAccessToken(settings.userId);
  } catch (error) {
    if (!(error instanceof BufferNotConnectedError)) throw error;
    await pauseAutopost(artist.id, 'buffer_disconnected');
    // With why, so the workflow's log tells a missing connection from one Buffer refused.
    return { ...result, skipped: `Buffer disconnected (${error.message}); paused` };
  }

  // Read from Buffer, not trusted from storage: a channel removed or disconnected there since it
  // was ticked is skipped, never posted to. Asked once for the artist, then split between
  // autopost and each campaign, which tick their channels separately.
  const orgId = settings.organizationId;
  const [bufferChannels, schedules] = await Promise.all([
    listChannels(token, orgId),
    settings.postTime === null ? listChannelSchedules(token, orgId) : Promise.resolve([]),
  ]);
  const scheduleById = new Map(schedules.map(c => [c.id, c]));
  const inBuffer = new Map(bufferChannels
    .filter(c => !c.isDisconnected && isAutopostNetwork(c.service))
    .map(c => [c.id, { id: c.id, service: c.service, schedule: scheduleById.get(c.id) ?? null }]));
  const pick = (ids: string[]): SweepChannel[] => ids.flatMap(id => inBuffer.get(id) ?? []);

  const channels = pick(settings.channelIds);
  if (due.length > 0 && channels.length === 0) {
    // Autopost has nothing to post to; a campaign of its own channels still might.
    result.skipped = 'none of autopost’s ticked channels is available in Buffer';
    due = [];
  }
  if (due.length === 0 && campaignDue.length === 0) return result;

  const images: ImageContext = {
    artist,
    releases: new Map(releases.map(r => [r.id, r])),
    uploads: new Map(uploads.map(u => [u.id, u])),
    bucket,
    uploadBuckets,
    // Read only for an artist with something to send, so a quiet run spends no flag read on it.
    credits: await canUseImageCredits(email),
  };
  const count = (status: Awaited<ReturnType<typeof pushSlot>>, date: string) => {
    if (status === 'pushed') result.pushed++;
    else if (status === 'failed') result.failed++;
    else if (typeof status === 'object') result.unscheduled.push({ date, reasons: status.unscheduled });
  };

  try {
    if (due.length > 0) {
      const tagId = await ensureTag(token, orgId, AUTOPOST_TAG.name, AUTOPOST_TAG.color);
      const tips = await takesTips(artist.slug);
      for (const slot of due) {
        count(await pushSlot(slot, { ...images, settings, channels, token, tagId, tips, now }), slot.date);
      }
    }
    if (campaignDue.length > 0) {
      const tagId = await ensureTag(token, orgId, CAMPAIGN_TAG.name, CAMPAIGN_TAG.color);
      for (const { post, campaign } of campaignDue) {
        count(await pushCampaignPost(post, campaign, { ...images, settings, channels: pick(campaign.channelIds), token, tagId, now }), post.postDate);
      }
    }
  } catch (error) {
    if (error instanceof BufferNotConnectedError) {
      await pauseAutopost(artist.id, 'buffer_disconnected');
      return { ...result, skipped: `Buffer disconnected mid-run (${error.message}); paused` };
    }
    throw error;
  }
  return result;
}

/**
 * Everyone to sweep: artists with autopost on, and artists with a campaign post coming up whether
 * autopost is on or not. Both not paused: a paused artist's campaign waits for them too.
 */
async function settingsToSweep(now: Date): Promise<AutopostSettings[]> {
  const active = await getActiveAutopostSettings();
  const seen = new Set(active.map(s => s.artistId));
  // A generous UTC bound; each artist's own timezone and posting time decide what's really due.
  const until = addDays(now.toISOString().slice(0, 10), Math.ceil(PUSH_AHEAD_HOURS / 24) + 1);
  const withCampaigns = (await artistsWithCampaignPostsDue(until)).filter(id => !seen.has(id));
  const extra = await Promise.all(withCampaigns.map(id => getAutopostSettings(id)));
  return [...active, ...extra.filter((s): s is AutopostSettings => s !== null && s.pausedReason === null)];
}

async function handleRequest(): Promise<EndpointResult> {
  const started = Date.now();
  const now = new Date();
  let settingsList: AutopostSettings[];
  try {
    settingsList = await settingsToSweep(now);
  } catch (error) {
    Sentry.captureException(error, { tags: { area: 'release-autopost', kind: 'settings-read' } });
    return { status: 503, body: { error: 'Could not read autopost settings' } };
  }

  // Every post may carry an image, and Buffer can only fetch it from the bucket. With anyone to
  // post for, refuse the whole run rather than post without images for a configuration problem.
  // With nobody, there's nothing to refuse: the run is a no-op, not a failure.
  const bucket = mediaBucketFromEnv();
  if ('missing' in bucket && settingsList.length > 0) {
    Sentry.captureMessage('[release-autopost] refused: the media bucket is not configured', {
      level: 'error',
      tags: { area: 'release-autopost', kind: 'bucket-missing' },
      extra: { missing: bucket.missing },
    });
    return { status: 503, body: { error: `Media bucket not configured: ${bucket.missing.join(', ')}` } };
  }

  // Uploads have their own bucket; without its settings they're read from the cards bucket, as
  // before the split. That can't be missing here when the cards bucket isn't.
  const uploadBuckets = promoteBucketsFromEnv();
  if (!('missing' in uploadBuckets) && uploadBuckets.incomplete && settingsList.length > 0) {
    // The literal names: Netlify's logs aren't scrubbed. Sentry's event can't hold them — its
    // secret scrubbing turns them into [Filtered] — so it gets `scrubSafeSettingNames` instead.
    console.warn('[release-autopost] uploads bucket missing settings:', uploadBuckets.incomplete.join(', '));
    Sentry.captureMessage('[release-autopost] the uploads bucket is only partly configured', {
      level: 'warning',
      tags: { area: 'release-autopost', kind: 'uploads-bucket-incomplete' },
      extra: {
        // Sentry scrubs the literal names (UNSTREAM-WEB-2T/2V); the legend for these is
        // SCRUB_SAFE_SETTING_NAMES in autopost-media.ts.
        missing: scrubSafeSettingNames(uploadBuckets.incomplete),
      },
    });
  }

  const summary = {
    artists: settingsList.length, reached: 0, deferred: 0, pushed: 0, failed: 0, errors: 0, purgedUploads: 0, movedUploads: 0, lostUploads: 0,
    skipped: [] as { artistId: string; reason: string }[],
    unscheduled: [] as { artistId: string; date: string; reasons: string[] }[],
  };

  for (const settings of settingsList) {
    if (Date.now() - started > START_BUDGET_MS) {
      summary.deferred++;
      continue;
    }
    summary.reached++;
    try {
      // Narrowed above: with any settings to sweep, a bucket without every setting has returned.
      const r = await sweepArtist(settings, bucket as MediaBucket, uploadBuckets as PromoteBuckets, now);
      summary.pushed += r.pushed;
      summary.failed += r.failed;
      if (r.skipped) summary.skipped.push({ artistId: r.artistId, reason: r.skipped });
      for (const u of r.unscheduled) summary.unscheduled.push({ artistId: r.artistId, ...u });
    } catch (error) {
      summary.errors++;
      Sentry.captureException(error, { tags: { area: 'release-autopost', kind: 'artist-failed' }, extra: { artistId: settings.artistId } });
    }
  }

  // Files of uploads the artist removed, once no post in Buffer still needs them. Last, and only
  // with time left: a file waiting another six hours costs nothing.
  if (!('missing' in uploadBuckets) && Date.now() - started <= START_BUDGET_MS) {
    try {
      summary.purgedUploads = await purgeRemovedAssets(uploadBuckets, now);
    } catch (error) {
      Sentry.captureException(error, { tags: { area: 'release-autopost', kind: 'purge-uploads' } });
    }
  }

  // Temporary (December 2026 split): move uploads still on the cards bucket into their own, here
  // in production where both buckets' keys are, before the cards bucket's 30-day rule deletes them.
  // Remove with `moveLegacyUploads` once no live upload's address is on the cards bucket.
  if (!('missing' in uploadBuckets) && uploadBuckets.legacy && Date.now() - started <= START_BUDGET_MS) {
    try {
      const move = await moveLegacyUploads(uploadBuckets);
      summary.movedUploads = move.moved;
      summary.lostUploads = move.lost;
      if (move.failures.length > 0) {
        Sentry.captureMessage('[release-autopost] uploads could not be moved to their own bucket', {
          level: 'warning',
          tags: { area: 'release-autopost', kind: 'move-uploads' },
          extra: { failures: move.failures },
        });
      }
    } catch (error) {
      Sentry.captureException(error, { tags: { area: 'release-autopost', kind: 'move-uploads' } });
    }
  }

  console.log('[release-autopost-sweep]', JSON.stringify(summary));
  return { status: 200, body: summary };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: our own functions and workflows call it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
