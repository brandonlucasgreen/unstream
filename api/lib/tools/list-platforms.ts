import * as z from 'zod';
import { defineTool } from './define';
import { payoutPercentFor } from './format';
import { listPlatforms as platformsList } from '../../functions/platforms-list';
import { PLATFORMS } from '../../shared/platform-registry';
import { isBandcampFriday } from '../../shared/bandcamp-friday';

export const listPlatforms = defineTool({
  name: 'list_platforms',
  title: 'List the platforms Unstream covers',
  description:
    'Every platform Unstream looks for artists on, with its category and the share of a purchase that ' +
    'reaches the artist. On a Bandcamp Friday, Bandcamp waives its share; bandcampFriday says whether today is one.',
  input: z.object({}),
  output: z.object({
    bandcampFriday: z.boolean(),
    platforms: z.array(z.object({
      id: z.string(),
      name: z.string(),
      searched: z.enum(['curated', 'search_only']).describe(
        'curated: Unstream finds the artist there. search_only: Unstream links to a search on it',
      ),
      category: z.string().nullable(),
      payoutPercent: z.string().nullable(),
      homepageUrl: z.string().nullable(),
    })),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['platforms-list'],
  rest: { method: 'GET', path: '/api/v1/platforms' },
  async handler() {
    const bandcampFriday = isBandcampFriday();
    return {
      ok: true,
      data: {
        bandcampFriday,
        platforms: platformsList().map((p) => ({
          id: p.id,
          name: p.name,
          searched: p.category,
          category: PLATFORMS[p.id]?.category ?? null,
          payoutPercent: payoutPercentFor(p.id, bandcampFriday),
          homepageUrl: PLATFORMS[p.id]?.homepageUrl || null,
        })),
      },
    };
  },
});
