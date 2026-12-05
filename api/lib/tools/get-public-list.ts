import * as z from 'zod';
import { defineTool } from './define';
import { SITE, errorText } from './format';
import { publicSavedArtists } from '../../functions/public-saved-artists';

// The username rule (me-username.ts): anything else can't be a handle, and isn't looked up.
const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,18}[a-z0-9])$/;
const MAX_COLLECTION_ITEMS = 50;

interface PublicListBody {
  owner_display_name: string;
  owner_location: string | null;
  saved_artists: { slug: string; name: string; supported: boolean }[];
  collection: { title: string; artist_name: string; url: string | null; artist_url: string | null }[];
}

export const getPublicList = defineTool({
  name: 'get_public_list',
  title: "Get a fan's public list",
  description:
    'The artists a fan saved on Unstream and the records they bought, when they have chosen to share ' +
    'them at unstream.stream/u/<handle>. Only lists the fan made public are readable.',
  input: z.object({
    handle: z.string().min(1).max(40).describe('The fan\'s Unstream handle, from a unstream.stream/u/<handle> link'),
  }),
  output: z.object({
    owner: z.string(),
    location: z.string().nullable(),
    pageUrl: z.string(),
    savedArtists: z.array(z.object({
      name: z.string(),
      slug: z.string(),
      supported: z.boolean().describe('The fan marked this artist as one they have paid'),
    })),
    collection: z.array(z.object({
      title: z.string(),
      artist: z.string(),
      url: z.string().nullable(),
    })),
    collectionTotal: z.number(),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  auth: 'none',
  rateTier: 'standard',
  backedBy: ['public-saved-artists'],
  async handler({ handle: given }) {
    const handle = given.trim().replace(/^@/, '').toLowerCase();
    const notShared = `There is no public list at unstream.stream/u/${handle}. The handle may be wrong, or the list isn't shared.`;
    if (!HANDLE_PATTERN.test(handle)) return { ok: false, message: notShared };
    const result = await publicSavedArtists(handle);
    if (result.status === 404) return { ok: false, message: notShared };
    if (result.status !== 200) return { ok: false, message: errorText(result.body, "Unstream couldn't read that list just now.") };
    const body = result.body as PublicListBody;
    const absolute = (url: string | null) => (url && url.startsWith('/') ? `${SITE}${url}` : url);
    return {
      ok: true,
      data: {
        owner: body.owner_display_name,
        location: body.owner_location,
        pageUrl: `${SITE}/u/${handle}`,
        savedArtists: body.saved_artists.filter((a) => a.slug).map((a) => ({ name: a.name, slug: a.slug, supported: a.supported })),
        collection: body.collection.slice(0, MAX_COLLECTION_ITEMS).map((c) => ({
          title: c.title,
          artist: c.artist_name,
          url: absolute(c.url),
        })),
        collectionTotal: body.collection.length,
      },
    };
  },
});
