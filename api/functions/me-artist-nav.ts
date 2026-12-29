// GET /api/me/artist-nav — what the header's artist menu needs: the artists this account has a
// verified claim on, and whether Tips and the artist plan are open to it.
//
// The menu lists, per artist, Analytics, View page, Edit profile, Releases, Tips and Promote
// (Brandon, 2026-11-08). Tips need a Stripe key, and the artist plan is behind a flag; only the
// server knows either, so the answer comes from here, never from `isAdmin` in the browser.
//
// One request answers the whole menu, and the browser asks once per session
// (apps/web/src/services/artistNav.ts), because the header renders on every page: three
// endpoints per navigation would be three rate-limit commands each time, on a metered Redis.
// Answers 200 with no artists for a signed-in fan, which is nearly everyone.

import { withSentry, Sentry } from '../lib/sentry';
import { getClient } from './db';
import { endpoint, type EndpointResult, type SignedInRequest } from './http/endpoint';
import { stripeMode } from './stripe';
import { artistPlanOpenTo, isAdminAccount } from './artist-plan-db';

async function handleRequest({ user }: SignedInRequest): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };

  try {
    const { data, error } = await client
      .from('artist_profiles')
      .select('verified_at, artists!inner(name, slug)')
      .eq('user_id', user.userId)
      .not('verified_at', 'is', null)
      .order('verified_at', { ascending: true });
    if (error) throw new Error(error.message);

    const artists = ((data ?? []) as Array<{ artists: { name: string; slug: string } | { name: string; slug: string }[] }>)
      .map(row => (Array.isArray(row.artists) ? row.artists[0] : row.artists))
      .filter((artist): artist is { name: string; slug: string } => !!artist?.slug)
      .map(artist => ({ name: artist.name, slug: artist.slug }));

    // A fan with no artist gets no menu, so the flag read would be wasted on them.
    if (artists.length === 0) return { status: 200, body: { artists, tips: false, plan: false, fans: false } };

    return {
      status: 200,
      body: {
        artists,
        tips: !!stripeMode(),
        // The artist plan's page (/plan/:slug), behind the `artistPlan` flag.
        plan: await artistPlanOpenTo(user.email),
        // Fan list, which comes with the later $5 plan. Nobody can buy it yet, so only the admin,
        // whose artists have every plan feature for free, sees it.
        fans: isAdminAccount(user.email),
      },
    };
  } catch (err) {
    Sentry.captureException(err, { extra: { context: 'me-artist-nav' } });
    return { status: 500, body: { error: 'Something went wrong' } };
  }
}

export const handler = withSentry(endpoint({
  mcp: { later: 'stage 3 (artist tools, with sign-in)' },
  cors: 'site',
  methods: ['GET'],
  auth: 'account',
  rateLimit: 'account',
  jsonBody: false,
}, handleRequest));
