import * as z from 'zod';
import { defineTool } from './define';
import { errorText } from './format';
import { SLUG_PATTERN, artistSlugInput } from './slugs';
import { releaseDetail } from '../../functions/release-detail';

const releaseSchema = z.object({
  artist: z.object({ slug: z.string(), name: z.string() }),
  release: z.object({
    slug: z.string(),
    title: z.string(),
    releaseType: z.string(),
    releaseDate: z.string().nullable(),
    status: z.string(),
    license: z.object({
      code: z.string(),
      label: z.string(),
      summary: z.string().nullable(),
      url: z.string().nullable(),
    }).nullable().describe('What the release may be used for. Null means unknown, not all rights reserved'),
    pricesCheckedAt: z.string().nullable().describe('The oldest price check across the sources'),
    sources: z.array(z.object({
      platform: z.string(),
      name: z.string(),
      url: z.string().describe('Where to buy it on that platform'),
      payoutPercent: z.string().nullable(),
      offers: z.array(z.object({
        format: z.string(),
        price: z.number().nullable(),
        currency: z.string().nullable(),
        availability: z.string(),
      })),
    })).describe('The platform paying the artist most first'),
  }),
  pageUrl: z.string(),
  bandcampFriday: z.boolean(),
});

type ReleaseAnswer = z.infer<typeof releaseSchema>;

export const getRelease = defineTool({
  name: 'get_release',
  title: 'Get where to buy a release',
  description:
    'One release\'s buying guide: every platform selling it, artist-paying first, with formats, prices, ' +
    'availability and the share that reaches the artist, plus its license when known. Both slugs must come from list_artist_releases ' +
    'or get_artist.',
  input: z.object({
    artistSlug: artistSlugInput,
    releaseSlug: z.string().min(1).max(200).describe('The release slug list_artist_releases returned'),
  }),
  output: releaseSchema,
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['release-detail'],
  async handler({ artistSlug, releaseSlug }) {
    const result = SLUG_PATTERN.test(artistSlug) && SLUG_PATTERN.test(releaseSlug)
      ? await releaseDetail(artistSlug, releaseSlug)
      : { status: 404, body: null };
    if (result.status === 404) {
      return {
        ok: false,
        message: `Unstream has no release "${releaseSlug}" for "${artistSlug}". Get both slugs from list_artist_releases rather than guessing them.`,
      };
    }
    if (result.status !== 200) return { ok: false, message: errorText(result.body, "Unstream couldn't read that release just now.") };
    const body = result.body as ReleaseAnswer;
    return {
      ok: true,
      data: {
        artist: { slug: body.artist.slug, name: body.artist.name },
        release: {
          slug: body.release.slug,
          title: body.release.title,
          releaseType: body.release.releaseType,
          releaseDate: body.release.releaseDate,
          status: body.release.status,
          license: body.release.license ?? null,
          pricesCheckedAt: body.release.pricesCheckedAt,
          sources: body.release.sources.map((s) => ({
            platform: s.platform,
            name: s.name,
            url: s.url,
            payoutPercent: s.payoutPercent,
            offers: s.offers.map((o) => ({ format: o.format, price: o.price, currency: o.currency, availability: o.availability })),
          })),
        },
        pageUrl: body.pageUrl,
        bandcampFriday: body.bandcampFriday,
      },
    };
  },
});
