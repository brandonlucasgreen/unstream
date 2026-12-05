import * as z from 'zod';
import { defineTool } from './define';
import { SITE } from './format';
import { SLUG_PATTERN, artistSlugInput, unknownArtistMessage } from './slugs';
import { tipEligibility } from '../../functions/tips-db';
import { getFeatureFlag } from '../../functions/feature-flags';

export const getTipLink = defineTool({
  name: 'get_tip_link',
  title: 'Get the link to tip an artist',
  description:
    "The address of an artist's tip page on Unstream, when they take tips. It only returns a link: the " +
    "person opens it and pays there, straight to the artist's own Stripe account. This tool never moves money. " +
    'Ask only for an artist whose result said takesTips.',
  input: z.object({ slug: artistSlugInput }),
  output: z.object({
    artist: z.object({ name: z.string(), slug: z.string() }),
    tipUrl: z.string(),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  // tipEligibility (tips-db.ts) is the one definition of "can take a tip". The functions behind
  // the tip page itself move money and are excluded from MCP (tips-checkout.ts).
  backedBy: [],
  async handler({ slug }) {
    if (!SLUG_PATTERN.test(slug)) return { ok: false, message: unknownArtistMessage(slug) };
    // The fan-facing tips gate (UNS-215), the same flag every Tip button answers to.
    if (!(await getFeatureFlag('tipsFans'))) {
      return { ok: false, message: "Tips aren't open on Unstream right now. The artist's page lists other ways to support them." };
    }
    const eligibility = await tipEligibility(slug);
    if (!eligibility.ok) {
      if (eligibility.status === 404) return { ok: false, message: unknownArtistMessage(slug) };
      return { ok: false, message: `${eligibility.reason}. The artist's page lists other ways to support them.` };
    }
    const { artist } = eligibility;
    return {
      ok: true,
      data: {
        artist: { name: artist.name, slug: artist.slug },
        tipUrl: `${SITE}/tip/${encodeURIComponent(artist.slug)}`,
      },
    };
  },
});
