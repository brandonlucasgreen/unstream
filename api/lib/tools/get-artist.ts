import * as z from 'zod';
import { defineTool } from './define';
import { SITE } from './format';
import { readArtistPage } from './artist-page-read';
import { artistSlugInput } from './slugs';
import { PLATFORMS } from '../../shared/platform-registry';

const RECENT_RELEASES = 5;

export const getArtist = defineTool({
  name: 'get_artist',
  title: "Get an artist's Unstream page",
  description:
    "One artist's page on Unstream: every link grouped as the page groups it (patronage, marketplaces, " +
    'official, social) with the share of a purchase that reaches the artist, the artist\'s own bio when ' +
    'they have claimed the page, a few recent releases, and whether they take tips. ' +
    'The slug must come from search_artists or lookup_artists. For the full catalogue use list_artist_releases.',
  input: z.object({ slug: artistSlugInput }),
  output: z.object({
    name: z.string(),
    slug: z.string(),
    pageUrl: z.string(),
    confidence: z.enum(['claimed', 'verified', 'unverified']),
    location: z.string().nullable(),
    bio: z.string().nullable().describe("The artist's own words, only on a page they have claimed"),
    sections: z.array(z.object({
      section: z.string(),
      links: z.array(z.object({
        platform: z.string(),
        name: z.string(),
        url: z.string(),
        payoutPercent: z.string().nullable(),
      })),
    })),
    releaseCount: z.number(),
    recentReleases: z.array(z.object({
      slug: z.string(),
      title: z.string(),
      releaseDate: z.string().nullable(),
      offerSummary: z.string(),
    })),
    takesTips: z.boolean().describe('get_tip_link gives the page'),
    bandcampFriday: z.boolean(),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['artist-page', 'artist-lookup', 'artist-lookup-v1'],
  rest: { method: 'GET', path: '/api/v1/artist/{slug}' },
  async handler({ slug }) {
    const read = await readArtistPage(slug);
    if (!read.ok) return read;
    const { artist, profile, linkGroups, releases, releaseCount, tips, bandcampFriday } = read.page;
    const claimed = !!profile?.verifiedAt;
    return {
      ok: true,
      data: {
        name: artist.name,
        slug: artist.slug,
        pageUrl: `${SITE}/a/${encodeURIComponent(artist.slug)}`,
        confidence: artist.matchConfidence,
        location: [artist.city, artist.country].filter(Boolean).join(', ') || null,
        bio: claimed ? profile?.bio?.trim() || null : null,
        sections: linkGroups
          .filter((group) => group.links.length > 0)
          .map((group) => ({
            section: group.section,
            links: group.links.map((l) => ({
              platform: l.platform,
              name: l.displayName || PLATFORMS[l.platform]?.name || l.platform,
              url: l.url,
              payoutPercent: l.payoutPercent,
            })),
          })),
        releaseCount,
        recentReleases: releases.slice(0, RECENT_RELEASES).map((r) => ({
          slug: r.slug,
          title: r.title,
          releaseDate: r.releaseDate,
          offerSummary: r.offerSummary,
        })),
        takesTips: tips.enabled,
        bandcampFriday,
      },
    };
  },
});
