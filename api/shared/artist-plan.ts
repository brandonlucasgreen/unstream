// The artist plan's fixed numbers and names (docs/specs/artist-plan-spec.md), shared by the
// functions and the web app so a price or a limit can't say one thing on the page and another on
// the server.

/**
 * What each plan on sale costs, in US cents. Display only: what Stripe charges is the price
 * object's. The $5 plan (`fans`, a later milestone) is one more entry here.
 */
export const ARTIST_PLAN_CENTS = {
  basic: { monthCents: 200, yearCents: 2000 },
};

/** What each plan is called wherever a person reads it (Brandon, 2026-12-30). The code says "artist plan". */
export const ARTIST_PLAN_NAMES = { basic: 'Deluxe' };

/** A plan an artist can buy today. */
export type SoldPlanTier = keyof typeof ARTIST_PLAN_CENTS;

/** What an artist is on. `fans` is the later $5 plan, the only one with the fan list. */
export type ArtistPlanTier = 'none' | 'basic' | 'fans';

export type ArtistPlanInterval = 'month' | 'year';

/**
 * Stripe subscription statuses that count as on the plan. past_due is Stripe's retry window after
 * a failed renewal: the artist keeps the plan while Stripe retries, and loses it when Stripe gives
 * up (unpaid or canceled).
 */
export const ARTIST_PLAN_ACTIVE_STATUSES: readonly string[] = ['active', 'trialing', 'past_due'];

export function isArtistPlanActiveStatus(status: string | null | undefined): boolean {
  return !!status && ARTIST_PLAN_ACTIVE_STATUSES.includes(status);
}

/** How far back the free plan's analytics reach. History is kept; this is a read limit. */
export const FREE_ANALYTICS_DAYS = 30;

/** Live (not archived) tracked links an artist can have at once. */
export const MAX_TRACKED_LINKS = 50;

export const MAX_TRACKED_LINK_LABEL_LENGTH = 80;

/** A tracked link's code: what goes after `?l=`. Lower-case letters, digits and hyphens. */
export const TRACKED_LINK_CODE_REGEX = /^[a-z0-9-]{1,32}$/;

/**
 * artist_analytics metrics for a tracked link: a visit (`link:<code>`), and a click on any store or
 * platform during that visit (`link_click:<code>:<platform id>`). Clicks from before 2026-12-30, and
 * ones on a platform we don't know, have no platform.
 */
export const LINK_VISIT_PREFIX = 'link:';
export const LINK_CLICK_PREFIX = 'link_click:';

/**
 * sessionStorage keys for a visit that came through a tracked link: which one it was, as
 * `{ slug, code }`, and whether it's been counted. The artist page (the app) and the release page
 * (its own script) both read and write them. Gone when the tab closes; never a cookie.
 */
export const TRACKED_VISIT_KEY = 'unstream:tracked-visit';
export const trackedVisitCountedKey = (slug: string, code: string) => `unstream:tracked-link:${slug}:${code}`;

/**
 * A code from a label: "Instagram bio" → "instagram-bio". Empty when nothing usable is left, so
 * the caller can fall back to a random one.
 */
export function trackedLinkCodeFromLabel(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
}

/**
 * Whether this artist belongs to the admin account, whose artists have everything in the plan for
 * free (Brandon, 2026-12-29). Asked of the database, not of a sign-in, because the public pages need
 * the answer too. `adminEmail` is the caller's ADMIN_EMAIL setting; unset, nobody is the admin.
 * Throws when the read fails.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- this file is shared with the web app, which has no Supabase client type
export async function isAdminsArtist(client: any, artistId: string, adminEmail: string | undefined): Promise<boolean> {
  if (!adminEmail) return false;
  const { data, error } = await client.rpc('artist_owned_by_email', { p_artist_id: artistId, p_email: adminEmail });
  if (error) throw new Error(`artist_owned_by_email failed: ${error.message}`);
  return data === true;
}
