// The release autopost sweep: who it posts for, what reaches Buffer, and that nothing posts twice
// (api/functions/release-autopost-sweep.ts). The database, Buffer and R2 are mocked; the planner
// and the per-channel rules are the real ones.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => {
  class BufferNotConnectedError extends Error {}
  return {
    BufferNotConnectedError,
    getActiveAutopostSettings: vi.fn(),
    getAutopostArtist: vi.fn(),
    getAutopostReleases: vi.fn(),
    getAutopostHistory: vi.fn(),
    getUserEmail: vi.fn(),
    claimSlot: vi.fn(),
    finishSlot: vi.fn(),
    pauseAutopost: vi.fn(),
    canUseReleaseAutopost: vi.fn(),
    canUseImageCredits: vi.fn(),
    usableAccessToken: vi.fn(),
    listChannels: vi.fn(),
    listChannelSchedules: vi.fn(),
    ensureTag: vi.fn(),
    createPost: vi.fn(),
    getFeatureFlag: vi.fn(),
    getTipsLiveSlugs: vi.fn(),
    storeImageFromUrl: vi.fn(),
    findStoredUpload: vi.fn(),
    getAutopostSettings: vi.fn(),
    listAssets: vi.fn(),
    purgeRemovedAssets: vi.fn(),
    moveLegacyUploads: vi.fn(),
    listCampaigns: vi.fn(),
    artistsWithCampaignPostsDue: vi.fn(),
    claimCampaignPost: vi.fn(),
    finishCampaignPost: vi.fn(),
    releaseSlot: vi.fn(),
    releaseCampaignPost: vi.fn(),
  };
});

vi.mock('../release-autopost-db', () => ({
  getActiveAutopostSettings: mocks.getActiveAutopostSettings,
  getAutopostArtist: mocks.getAutopostArtist,
  getAutopostReleases: mocks.getAutopostReleases,
  getAutopostHistory: mocks.getAutopostHistory,
  getUserEmail: mocks.getUserEmail,
  claimSlot: mocks.claimSlot,
  finishSlot: mocks.finishSlot,
  releaseSlot: mocks.releaseSlot,
  pauseAutopost: mocks.pauseAutopost,
  getAutopostSettings: mocks.getAutopostSettings,
  MAX_ATTEMPTS: 3,
}));
vi.mock('../promote-assets-db', () => ({
  listAssets: mocks.listAssets,
  purgeRemovedAssets: mocks.purgeRemovedAssets,
  moveLegacyUploads: mocks.moveLegacyUploads,
}));
vi.mock('../release-campaigns-db', async importOriginal => ({
  ...(await importOriginal<typeof import('../release-campaigns-db')>()),
  listCampaigns: mocks.listCampaigns,
  artistsWithCampaignPostsDue: mocks.artistsWithCampaignPostsDue,
  claimCampaignPost: mocks.claimCampaignPost,
  finishCampaignPost: mocks.finishCampaignPost,
  releaseCampaignPost: mocks.releaseCampaignPost,
}));
vi.mock('../release-autopost-access', () => ({ canUseReleaseAutopost: mocks.canUseReleaseAutopost }));
vi.mock('../image-credits-access', () => ({ canUseImageCredits: mocks.canUseImageCredits }));
vi.mock('../buffer-db', () => ({ BufferNotConnectedError: mocks.BufferNotConnectedError, usableAccessToken: mocks.usableAccessToken }));
vi.mock('../buffer-client', async importOriginal => ({
  isQueueFullError: (await importOriginal<typeof import('../buffer-client')>()).isQueueFullError,
  listChannels: mocks.listChannels,
  listChannelSchedules: mocks.listChannelSchedules,
  ensureTag: mocks.ensureTag,
  createPost: mocks.createPost,
}));
vi.mock('../feature-flags', () => ({ getFeatureFlag: mocks.getFeatureFlag }));
vi.mock('../tips-db', () => ({ getTipsLiveSlugs: mocks.getTipsLiveSlugs }));
vi.mock('../autopost-media', async importOriginal => ({
  ...(await importOriginal<typeof import('../autopost-media')>()),
  storeImageFromUrl: mocks.storeImageFromUrl,
  findStoredUpload: mocks.findStoredUpload,
}));

const { handler } = await import('../release-autopost-sweep');
const { Sentry } = await import('../../lib/sentry');

/** Buffer's refusal when a channel already holds its plan's 10 scheduled posts (Sentry, 2026-11-17). */
const QUEUE_FULL = 'Scheduled posts limit reached. You have 10 scheduled posts out of 10 allowed.';
const queueFullOn = (...full: string[]) => async (_token: string, input: { channelId: string }) => (full.includes(input.channelId)
  ? { created: [], errors: [{ channelId: input.channelId, message: QUEUE_FULL }] }
  : { created: [{ id: `post-${input.channelId}`, status: 'scheduled', channelId: input.channelId }], errors: [] });

const SECRET = 'test-internal-secret';
const BUCKET_ENV = {
  SOCIAL_CARDS_BUCKET: 'unstream-social-cards',
  SOCIAL_CARDS_PUBLIC_BASE_URL: 'https://cards.unstream.stream',
  R2_ACCOUNT_ID: 'acct',
  SOCIAL_CARDS_R2_ACCESS_KEY_ID: 'key',
  SOCIAL_CARDS_R2_SECRET_ACCESS_KEY: 'secret',
};

const settings = {
  artistId: 'artist-1',
  userId: 'user-1',
  enabled: true,
  enabledAt: '2026-10-01T00:00:00Z',
  postsPerWeek: 1,
  timezone: 'America/New_York',
  postTime: '10:00',
  organizationId: 'org-1',
  channelIds: ['bsky', 'ig'],
  kindsOff: [],
  templates: null,
  pausedReason: null,
};

const release = {
  id: 'r1',
  slug: 'ruined-castle',
  title: 'Ruined Castle',
  releaseType: 'ep',
  releaseDate: '2024-12-06',
  datePrecision: 'day',
  status: 'released',
  createdAt: '2026-01-01T00:00:00Z',
  artworkUrl: 'https://f4.bcbits.com/img/a123_2.jpg',
  note: null,
  sources: [{ platform: 'bandcamp', url: 'https://kidlightbulbs.bandcamp.com/album/ruined-castle', offers: [] }],
};

const run = (over: { method?: string; auth?: string } = {}) =>
  handler({ httpMethod: over.method ?? 'POST', headers: { authorization: over.auth ?? `Bearer ${SECRET}` } }) as
    Promise<{ statusCode: number; body: string }>;

describe('release-autopost-sweep', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Wednesday 11 November, noon UTC: Friday's 10:00 New York slot is 51 hours away.
    vi.setSystemTime(new Date('2026-11-11T12:00:00Z'));
    Object.assign(process.env, BUCKET_ENV, { INTERNAL_FUNCTION_SECRET: SECRET });
    for (const fn of Object.values(mocks)) if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();

    mocks.getActiveAutopostSettings.mockResolvedValue([settings]);
    mocks.getAutopostArtist.mockResolvedValue({ id: 'artist-1', slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', photoUrl: null, verifiedOwnerId: 'user-1' });
    mocks.getUserEmail.mockResolvedValue('admin@example.com');
    mocks.canUseReleaseAutopost.mockResolvedValue(true);
    mocks.getAutopostReleases.mockResolvedValue([release]);
    mocks.getAutopostHistory.mockResolvedValue([]);
    mocks.listAssets.mockResolvedValue([]);
    mocks.purgeRemovedAssets.mockResolvedValue(0);
    mocks.moveLegacyUploads.mockResolvedValue({ moved: 0, lost: 0, failures: [] });
    mocks.listCampaigns.mockResolvedValue([]);
    mocks.artistsWithCampaignPostsDue.mockResolvedValue([]);
    mocks.claimSlot.mockResolvedValue('slot-row-1');
    mocks.usableAccessToken.mockResolvedValue('token');
    mocks.listChannels.mockResolvedValue([
      { id: 'bsky', name: 'kid', service: 'bluesky', type: 'profile', serviceId: 'x', isDisconnected: false },
      { id: 'ig', name: 'kid', service: 'instagram', type: 'business', serviceId: 'y', isDisconnected: false },
      { id: 'other', name: 'not ticked', service: 'threads', type: 'profile', serviceId: 'z', isDisconnected: false },
    ]);
    mocks.ensureTag.mockResolvedValue('tag-1');
    mocks.getFeatureFlag.mockResolvedValue(false);
    mocks.storeImageFromUrl.mockResolvedValue({ url: 'https://cards.unstream.stream/autopost/abc.jpg', width: 1200, height: 1200 });
    mocks.findStoredUpload.mockImplementation(async (_buckets: unknown, u: { url: string }) => ({ status: 'ok', url: u.url }));
    mocks.createPost.mockImplementation(async (_token: string, input: { channelId: string }) => ({
      created: [{ id: `post-${input.channelId}`, status: 'scheduled', channelId: input.channelId }],
      errors: [],
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    process.env = { ...savedEnv };
  });

  it('refuses anything but an internal POST', async () => {
    expect((await run({ method: 'GET' })).statusCode).toBe(405);
    expect((await run({ auth: 'Bearer wrong' })).statusCode).toBe(401);
    expect(mocks.getActiveAutopostSettings).not.toHaveBeenCalled();
  });

  it('refuses the whole run when the media bucket isn’t configured', async () => {
    delete process.env.SOCIAL_CARDS_BUCKET;
    const res = await run();
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('SOCIAL_CARDS_BUCKET');
    expect(mocks.createPost).not.toHaveBeenCalled();
  });

  it('is a quiet no-op with nobody to post for, bucket or not', async () => {
    delete process.env.SOCIAL_CARDS_BUCKET;
    mocks.getActiveAutopostSettings.mockResolvedValue([]);
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ artists: 0, pushed: 0 });
  });

  describe('release campaigns', () => {
    const campaignPost = (over: Record<string, unknown> = {}) => ({
      id: 'cp-1', campaignId: 'c-1', artistId: 'artist-1', step: 'week_to_go', postDate: '2026-11-13',
      text: 'One week until {title} is out, {date}. {link}', imageKey: 'upload:u1', status: 'planned', attempts: 0,
      slotAt: null, bufferPostIds: [], captions: {}, error: null, ...over,
    });
    const campaign = (posts: unknown[], channelIds = ['bsky', 'ig']) => ({
      id: 'c-1', artistId: 'artist-1', userId: 'user-1', releaseId: 'r1', releaseDate: '2026-11-20',
      channelIds, createdAt: '2026-11-01T00:00:00Z', posts,
    });
    const upload = { id: 'u1', url: 'https://cards.unstream.stream/promote/artist-1/u.jpg', storageKey: 'promote/artist-1/u.jpg', width: 1080, height: 1350, createdAt: '2026-11-01T00:00:00Z' };

    beforeEach(() => {
      mocks.claimCampaignPost.mockResolvedValue(true);
      mocks.listAssets.mockResolvedValue([upload]);
    });

    it('sends a due campaign post even with autopost off, in the artist’s words, with its upload as is', async () => {
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.artistsWithCampaignPostsDue.mockResolvedValue(['artist-1']);
      mocks.getAutopostSettings.mockResolvedValue({ ...settings, enabled: false });
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);

      const res = await run();
      expect(JSON.parse(res.body)).toMatchObject({ artists: 1, pushed: 1, failed: 0 });
      expect(mocks.claimSlot).not.toHaveBeenCalled();
      expect(mocks.claimCampaignPost).toHaveBeenCalledWith(expect.objectContaining({ id: 'cp-1' }), '2026-11-13T15:00:00.000Z');
      expect(mocks.storeImageFromUrl).not.toHaveBeenCalled();
      expect(mocks.ensureTag).toHaveBeenCalledWith('token', 'org-1', 'unstream: release campaign', expect.any(String));

      const [bsky, ig] = mocks.createPost.mock.calls.map(c => c[1]);
      // {date} is the campaign's confirmed release date, not the catalogue's.
      expect(bsky.text).toBe('One week until Ruined Castle is out, November 20, 2026. https://unstream.stream/a/kid-lightbulbs/ruined-castle');
      expect(ig.text).toContain('link in bio');
      expect(bsky.assets[0].image.url).toBe(upload.url);
      expect(mocks.finishCampaignPost).toHaveBeenCalledWith('cp-1', expect.objectContaining({ status: 'pushed', error: null }));
    });

    // Dec 2026: an upload that had gone from the bucket reached Buffer, which failed every channel
    // with "Image could not be read from its URL" until the slot ran out of retries.
    it('names an upload that has gone missing from storage instead of handing Buffer a dead link', async () => {
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.artistsWithCampaignPostsDue.mockResolvedValue(['artist-1']);
      mocks.getAutopostSettings.mockResolvedValue({ ...settings, enabled: false });
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);
      mocks.findStoredUpload.mockResolvedValue({ status: 'missing' });

      await run();

      expect(mocks.findStoredUpload).toHaveBeenCalledWith(expect.anything(), upload);
      for (const [, input] of mocks.createPost.mock.calls) {
        expect(JSON.stringify(input)).not.toContain(upload.url);
      }
      const finished = mocks.finishCampaignPost.mock.calls.find(([id]) => id === 'cp-1')?.[1];
      expect(String(finished?.error)).toMatch(/missing from storage/);
    });

    // Dec 2026: uploads moved to their own bucket. One still waiting to be copied, or copied but
    // with its row not yet rewritten, is handed over from wherever it answers.
    it('hands Buffer the address an upload answers at, not only the one its row holds', async () => {
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.artistsWithCampaignPostsDue.mockResolvedValue(['artist-1']);
      mocks.getAutopostSettings.mockResolvedValue({ ...settings, enabled: false });
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);
      const moved = 'https://assets.unstream.stream/promote/artist-1/u.jpg';
      mocks.findStoredUpload.mockResolvedValue({ status: 'ok', url: moved });

      await run();

      const [bsky] = mocks.createPost.mock.calls.map(c => c[1]);
      expect(bsky.assets[0].image.url).toBe(moved);
    });

    it('looks for uploads in their own bucket, behind the cards bucket, once it is configured', async () => {
      Object.assign(process.env, {
        PROMOTE_ASSETS_BUCKET: 'unstream-promote-assets',
        PROMOTE_ASSETS_PUBLIC_BASE_URL: 'https://assets.unstream.stream',
        PROMOTE_ASSETS_R2_ACCESS_KEY_ID: 'pkey',
        PROMOTE_ASSETS_R2_SECRET_ACCESS_KEY: 'psecret',
      });
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.artistsWithCampaignPostsDue.mockResolvedValue(['artist-1']);
      mocks.getAutopostSettings.mockResolvedValue({ ...settings, enabled: false });
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);

      await run();

      const [buckets] = mocks.findStoredUpload.mock.calls[0];
      expect(buckets).toMatchObject({ current: { name: 'unstream-promote-assets' }, legacy: { name: 'unstream-social-cards' } });
      expect(mocks.purgeRemovedAssets).toHaveBeenCalledWith(buckets, expect.any(Date));
      expect(mocks.moveLegacyUploads).toHaveBeenCalledWith(buckets);
    });

    it('moves uploads left on the cards bucket, and reports the ones it couldn’t', async () => {
      Object.assign(process.env, {
        PROMOTE_ASSETS_BUCKET: 'unstream-promote-assets',
        PROMOTE_ASSETS_PUBLIC_BASE_URL: 'https://assets.unstream.stream',
        PROMOTE_ASSETS_R2_ACCESS_KEY_ID: 'pkey',
        PROMOTE_ASSETS_R2_SECRET_ACCESS_KEY: 'psecret',
      });
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.moveLegacyUploads.mockResolvedValue({ moved: 2, lost: 1, failures: ['row-9: R2 read returned 500'] });
      const captured = vi.spyOn(Sentry, 'captureMessage');

      const summary = JSON.parse((await run()).body);

      expect(summary).toMatchObject({ movedUploads: 2, lostUploads: 1 });
      expect(captured).toHaveBeenCalledWith(
        '[release-autopost] uploads could not be moved to their own bucket',
        expect.objectContaining({ extra: { failures: ['row-9: R2 read returned 500'] } }),
      );
    });

    it('moves nothing while uploads still live in the cards bucket', async () => {
      await run();
      expect(mocks.moveLegacyUploads).not.toHaveBeenCalled();
    });

    it('leaves autopost’s slot empty on the day after a campaign post', async () => {
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost({ postDate: '2026-11-12', imageKey: 'cover' })])]);
      await run();
      // Friday the 13th would be autopost's; the campaign posts on Thursday, so autopost steps aside.
      expect(mocks.claimSlot).not.toHaveBeenCalled();
      expect(mocks.claimCampaignPost).toHaveBeenCalledTimes(1);
      expect(mocks.storeImageFromUrl).toHaveBeenCalledWith(expect.anything(), release.artworkUrl);
    });

    it('doesn’t send a post whose day has passed, or one another run took', async () => {
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost({ id: 'old', postDate: '2026-11-10' })])]);
      mocks.getAutopostReleases.mockResolvedValue([{ ...release, id: 'other' }]);
      await run();
      expect(mocks.claimCampaignPost).not.toHaveBeenCalled();

      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);
      mocks.claimCampaignPost.mockResolvedValue(false);
      await run();
      expect(mocks.finishCampaignPost).not.toHaveBeenCalled();
    });

    it('posts a campaign to its own channels, not autopost’s', async () => {
      // Autopost posts to Bluesky and Instagram; this campaign is a Threads-only launch.
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()], ['other'])]);
      await run();
      expect(mocks.createPost.mock.calls.map(c => c[1].channelId)).toEqual(['other']);
    });

    it('sends a campaign for an artist who has ticked no channels for autopost', async () => {
      mocks.getActiveAutopostSettings.mockResolvedValue([]);
      mocks.artistsWithCampaignPostsDue.mockResolvedValue(['artist-1']);
      mocks.getAutopostSettings.mockResolvedValue({ ...settings, enabled: false, channelIds: [] });
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()], ['bsky'])]);
      const res = await run();
      expect(JSON.parse(res.body)).toMatchObject({ pushed: 1, failed: 0, skipped: [] });
      expect(mocks.createPost.mock.calls.map(c => c[1].channelId)).toEqual(['bsky']);
    });

    it('leaves a campaign post unclaimed, not failed, when its channels have gone from Buffer', async () => {
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()], ['gone'])]);
      const res = await run();
      expect(mocks.claimCampaignPost).not.toHaveBeenCalled();
      expect(mocks.finishCampaignPost).not.toHaveBeenCalled();
      expect(JSON.parse(res.body).unscheduled).toEqual([
        { artistId: 'artist-1', date: '2026-11-13', reasons: ['none of this campaign’s channels is in Buffer any more'] },
      ]);
    });

    it('hands a campaign post back without spending an attempt when every channel’s Buffer queue is full', async () => {
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost({ status: 'failed', attempts: 1 })])]);
      mocks.createPost.mockImplementation(queueFullOn('bsky', 'ig'));
      const captured = vi.spyOn(Sentry, 'captureMessage');
      const summary = JSON.parse((await run()).body);

      expect(mocks.finishCampaignPost).not.toHaveBeenCalled();
      expect(mocks.releaseCampaignPost).toHaveBeenCalledWith(expect.objectContaining({ id: 'cp-1', attempts: 1 }), expect.stringContaining('bluesky: Scheduled posts limit reached'));
      expect(summary).toMatchObject({ pushed: 0, failed: 0 });
      expect(summary.unscheduled[0].reasons).toHaveLength(2);
      expect(captured).not.toHaveBeenCalled();
    });

    it('doesn’t send a handed-back campaign post once its time that day has passed', async () => {
      // Friday 13 November, 11:00 New York: the post's 10:00 has gone, though its day hasn't.
      vi.setSystemTime(new Date('2026-11-13T16:00:00Z'));
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost({ status: 'failed', attempts: 0, error: QUEUE_FULL })])]);
      const summary = JSON.parse((await run()).body);

      expect(mocks.claimCampaignPost).not.toHaveBeenCalled();
      expect(mocks.createPost).not.toHaveBeenCalled();
      expect(summary.unscheduled).toContainEqual(expect.objectContaining({ date: '2026-11-13', reasons: expect.arrayContaining(['bluesky: its posting time on 2026-11-13 has passed']) }));
    });

    it('fails a campaign post whose release no longer qualifies, rather than posting it', async () => {
      mocks.getActiveAutopostSettings.mockResolvedValue([{ ...settings, enabled: false }]);
      mocks.getAutopostReleases.mockResolvedValue([]);
      mocks.listCampaigns.mockResolvedValue([campaign([campaignPost()])]);
      await run();
      expect(mocks.createPost).not.toHaveBeenCalled();
      expect(mocks.finishCampaignPost).toHaveBeenCalledWith('cp-1', expect.objectContaining({ status: 'failed', error: 'The release no longer qualifies' }));
    });
  });

  it('puts an upload on a call for support without copying it', async () => {
    const upload = { id: 'u1', url: 'https://cards.unstream.stream/promote/artist-1/u.jpg', storageKey: 'promote/artist-1/u.jpg', width: 1080, height: 1080, createdAt: '2026-11-01T00:00:00Z' };
    mocks.listAssets.mockResolvedValue([upload]);
    // Three posts about the music already, none a call for support: Friday's is one.
    mocks.getAutopostHistory.mockResolvedValue(['2026-10-16', '2026-10-23', '2026-10-30'].map((d, i) => ({
      at: `${d}T14:00:00.000Z`, kind: 'catalogue', releaseId: `old-${i}`, templateIndex: 0, imageKey: null, imageOnInstagram: false,
    })));
    await run();
    expect(mocks.claimSlot).toHaveBeenCalledWith(expect.objectContaining({ kind: 'support', imageKey: 'upload:u1', imageOnInstagram: true }));
    expect(mocks.storeImageFromUrl).not.toHaveBeenCalled();
    expect(mocks.createPost.mock.calls[0][1].assets[0].image.url).toBe(upload.url);
  });

  it('sends an upload with its own alt text and credit', async () => {
    const upload = {
      id: 'u1', url: 'https://cards.unstream.stream/promote/artist-1/u.jpg', storageKey: 'promote/artist-1/u.jpg', width: 1080, height: 1080,
      credit: 'Photo by Alex Kim', altText: 'The band on a rooftop at dusk', createdAt: '2026-11-01T00:00:00Z',
    };
    mocks.listAssets.mockResolvedValue([upload]);
    mocks.getAutopostHistory.mockResolvedValue(['2026-10-16', '2026-10-23', '2026-10-30'].map((d, i) => ({
      at: `${d}T14:00:00.000Z`, kind: 'catalogue', releaseId: `old-${i}`, templateIndex: 0, imageKey: null, imageOnInstagram: false,
    })));
    mocks.canUseImageCredits.mockResolvedValue(true);
    await run();
    const sent = mocks.createPost.mock.calls[0][1];
    expect(sent.assets[0].image.metadata.altText).toBe('The band on a rooftop at dusk');
    expect(sent.text).toMatch(/\n\nPhoto by Alex Kim$/);

    // While the imageCredits flag keeps the owner out, neither goes: the generic alt text, no credit.
    mocks.createPost.mockClear();
    mocks.canUseImageCredits.mockResolvedValue(false);
    await run();
    const gated = mocks.createPost.mock.calls[0][1];
    expect(gated.assets[0].image.metadata.altText).toBe('Image from Kid Lightbulbs');
    expect(gated.text).not.toContain('Alex Kim');
  });

  it('pushes a due slot to every ticked channel, scheduled, tagged and with its cover', async () => {
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ artists: 1, pushed: 1, failed: 0, errors: 0 });

    expect(mocks.claimSlot).toHaveBeenCalledWith(expect.objectContaining({
      artistId: 'artist-1', slotAt: '2026-11-13T15:00:00.000Z', kind: 'catalogue', releaseId: 'r1',
    }));
    expect(mocks.storeImageFromUrl).toHaveBeenCalledWith(expect.anything(), release.artworkUrl);
    expect(mocks.createPost.mock.calls.map(c => c[1].channelId)).toEqual(['bsky', 'ig']);
    for (const [, input] of mocks.createPost.mock.calls) {
      expect(input).toMatchObject({ dueAt: '2026-11-13T15:00:00.000Z', mode: 'customScheduled', tagIds: ['tag-1'] });
    }
    expect(mocks.ensureTag).toHaveBeenCalledWith('token', 'org-1', 'unstream: release autopost', expect.any(String));
    expect(mocks.finishSlot).toHaveBeenCalledWith('slot-row-1', expect.objectContaining({
      status: 'pushed',
      bufferPostIds: [{ channelId: 'bsky', postId: 'post-bsky' }, { channelId: 'ig', postId: 'post-ig' }],
      error: null,
    }));
  });

  // "Pick days & times for me": three days ahead like a set time, so the artist sees it in Buffer,
  // at each channel's own posting time that day. Never Buffer's queue, which fills the next open
  // slot from now and would post it days early.
  it('with "Pick days & times for me", schedules each channel at its own Buffer posting time that day', async () => {
    mocks.getActiveAutopostSettings.mockResolvedValue([{ ...settings, postTime: null }]);
    mocks.listChannelSchedules.mockResolvedValue([
      { id: 'bsky', timezone: 'America/New_York', postingSchedule: [{ day: 'fri', times: ['17:30', '09:15'], paused: false }] },
      { id: 'ig', timezone: 'Europe/London', postingSchedule: [{ day: 'fri', times: ['12:00'], paused: false }] },
    ]);
    await run(); // Wednesday noon UTC: Friday's post is due.

    expect(mocks.claimSlot).toHaveBeenCalledWith(expect.objectContaining({ slotDate: '2026-11-13', slotAt: '2026-11-13T05:00:00.000Z' }));
    const byChannel = Object.fromEntries(mocks.createPost.mock.calls.map(([, input]) => [input.channelId, input]));
    expect(byChannel.bsky).toMatchObject({ dueAt: '2026-11-13T14:15:00.000Z', mode: 'customScheduled' });
    expect(byChannel.ig).toMatchObject({ dueAt: '2026-11-13T12:00:00.000Z', mode: 'customScheduled' });
  });

  it('skips a channel whose Buffer schedule has no time that day, and says so', async () => {
    mocks.getActiveAutopostSettings.mockResolvedValue([{ ...settings, postTime: null }]);
    mocks.listChannelSchedules.mockResolvedValue([
      { id: 'bsky', timezone: 'America/New_York', postingSchedule: [{ day: 'fri', times: ['09:15'], paused: false }] },
      { id: 'ig', timezone: 'America/New_York', postingSchedule: [{ day: 'fri', times: ['09:15'], paused: true }] },
    ]);
    await run();
    expect(mocks.createPost.mock.calls.map(c => c[1].channelId)).toEqual(['bsky']);
    expect(mocks.finishSlot.mock.calls[0][1].error).toContain('instagram: its Buffer schedule is paused on fri');
  });

  it('leaves a slot no channel has a time for unclaimed, rather than failing it', async () => {
    mocks.getActiveAutopostSettings.mockResolvedValue([{ ...settings, postTime: null }]);
    mocks.listChannelSchedules.mockResolvedValue([
      { id: 'bsky', timezone: 'America/New_York', postingSchedule: [{ day: 'fri', times: ['09:15'], paused: true }] },
    ]);
    const summary = JSON.parse((await run()).body);

    // Nothing claimed, copied or sent, and nothing to retry or report.
    expect(mocks.claimSlot).not.toHaveBeenCalled();
    expect(mocks.storeImageFromUrl).not.toHaveBeenCalled();
    expect(mocks.createPost).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ pushed: 0, failed: 0 });
    expect(summary.unscheduled).toEqual([{
      artistId: 'artist-1',
      date: '2026-11-13',
      reasons: ['bluesky: its Buffer schedule is paused on fri', 'instagram: Buffer sent no posting schedule for it'],
    }]);
  });

  it('reads no posting schedules with a set time', async () => {
    await run();
    expect(mocks.listChannelSchedules).not.toHaveBeenCalled();
  });

  it('pushes nothing for a slot another run has already claimed', async () => {
    mocks.claimSlot.mockResolvedValue(null);
    await run();
    expect(mocks.createPost).not.toHaveBeenCalled();
    expect(mocks.finishSlot).not.toHaveBeenCalled();
  });

  it('touches nothing in Buffer when no post is due within 72 hours', async () => {
    vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
    await run();
    expect(mocks.usableAccessToken).not.toHaveBeenCalled();
    expect(mocks.claimSlot).not.toHaveBeenCalled();
  });

  it('posts nothing for an owner the feature gate refuses', async () => {
    mocks.canUseReleaseAutopost.mockResolvedValue(false);
    const summary = JSON.parse((await run()).body);
    expect(summary.skipped).toEqual([{ artistId: 'artist-1', reason: 'not allowed by the releaseAutopost flag' }]);
    expect(mocks.claimSlot).not.toHaveBeenCalled();
  });

  it('posts nothing once the owner no longer holds the verified claim', async () => {
    mocks.getAutopostArtist.mockResolvedValue({ id: 'artist-1', slug: 'kid-lightbulbs', name: 'Kid Lightbulbs', photoUrl: null, verifiedOwnerId: 'someone-else' });
    await run();
    expect(mocks.canUseReleaseAutopost).not.toHaveBeenCalled();
    expect(mocks.claimSlot).not.toHaveBeenCalled();
  });

  it('pauses an artist whose Buffer is disconnected, and says why', async () => {
    mocks.usableAccessToken.mockRejectedValue(new mocks.BufferNotConnectedError('Buffer refused the connection.'));
    const summary = JSON.parse((await run()).body);
    expect(summary.skipped[0].reason).toBe('Buffer disconnected (Buffer refused the connection.); paused');
    expect(mocks.pauseAutopost).toHaveBeenCalledWith('artist-1', 'buffer_disconnected');
    expect(mocks.createPost).not.toHaveBeenCalled();
  });

  it('still posts to the other networks when the image can’t be copied, and says why Instagram didn’t', async () => {
    mocks.storeImageFromUrl.mockRejectedValue(new Error('image host returned 404'));
    await run();
    expect(mocks.createPost.mock.calls.map(c => c[1].channelId)).toEqual(['bsky']);
    expect(mocks.createPost.mock.calls[0][1].assets).toBeUndefined();
    const outcome = mocks.finishSlot.mock.calls[0][1];
    expect(outcome.status).toBe('pushed');
    expect(outcome.error).toContain('instagram:');
    expect(outcome.error).toContain('404');
  });

  it('records a slot as failed when no channel took it, so a later run retries it', async () => {
    mocks.createPost.mockResolvedValue({ created: [], errors: [{ message: 'Rate limited' }] });
    const summary = JSON.parse((await run()).body);
    expect(summary).toMatchObject({ pushed: 0, failed: 1 });
    expect(mocks.finishSlot).toHaveBeenCalledWith('slot-row-1', expect.objectContaining({ status: 'failed' }));
  });

  describe('a full Buffer queue', () => {
    it('hands the slot back without spending an attempt, and doesn’t report it', async () => {
      mocks.createPost.mockImplementation(queueFullOn('bsky', 'ig'));
      const captured = vi.spyOn(Sentry, 'captureMessage');
      const summary = JSON.parse((await run()).body);

      expect(mocks.finishSlot).not.toHaveBeenCalled();
      expect(mocks.releaseSlot).toHaveBeenCalledWith('slot-row-1', `bluesky: ${QUEUE_FULL} · instagram: ${QUEUE_FULL}`);
      expect(summary).toMatchObject({ pushed: 0, failed: 0 });
      expect(summary.unscheduled).toEqual([{ artistId: 'artist-1', date: '2026-11-13', reasons: [`bluesky: ${QUEUE_FULL}`, `instagram: ${QUEUE_FULL}`] }]);
      expect(captured).not.toHaveBeenCalled();
    });

    it('pushes to the channels with room, records the full one, and doesn’t report it', async () => {
      mocks.createPost.mockImplementation(queueFullOn('ig'));
      const captured = vi.spyOn(Sentry, 'captureMessage');
      await run();

      expect(mocks.releaseSlot).not.toHaveBeenCalled();
      expect(mocks.finishSlot).toHaveBeenCalledWith('slot-row-1', expect.objectContaining({
        status: 'pushed',
        bufferPostIds: [{ channelId: 'bsky', postId: 'post-bsky' }],
        error: `instagram: ${QUEUE_FULL}`,
      }));
      expect(captured).not.toHaveBeenCalled();
    });

    it('still fails, and reports, a slot where another channel refused for some other reason', async () => {
      mocks.createPost.mockImplementation(async (_token: string, input: { channelId: string }) => ({
        created: [],
        errors: [{ channelId: input.channelId, message: input.channelId === 'ig' ? QUEUE_FULL : 'Rate limited' }],
      }));
      const captured = vi.spyOn(Sentry, 'captureMessage');
      await run();

      expect(mocks.releaseSlot).not.toHaveBeenCalled();
      expect(mocks.finishSlot).toHaveBeenCalledWith('slot-row-1', expect.objectContaining({ status: 'failed' }));
      expect(captured).toHaveBeenCalledWith('[release-autopost] a slot did not reach every channel', expect.objectContaining({
        extra: expect.objectContaining({ errors: ['bluesky: Rate limited'], queueFull: [`instagram: ${QUEUE_FULL}`] }),
      }));
    });
  });
});
