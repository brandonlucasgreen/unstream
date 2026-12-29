// API endpoint: /api/tips/checkout — one-off tips through hosted Stripe Checkout
// (docs/specs/artist-patronage-spec.md §3.1, §4, §5).
//
//   GET  ?slug=   what the tip page needs: the artist, whether they take tips, their fee, open goals
//   POST { artistSlug, amountCents, coverFees, goalId? }  → { url, breakdown }
//
// The payment is a *direct charge on the artist's own connected account* (Stripe-Account header),
// so the artist is the seller and the money lands in their balance. Unstream's only share is the
// artist-chosen application fee, which may be zero. Nothing is held or forwarded (spec §2).
//
// The client sends an amount and a checkbox; everything else — eligibility, the fee, the gross-up,
// the goal — is decided here from the database, never taken from the request.
//
// Signed-in fans may send their Bearer token so the tip is attributed to them (their goal
// contributions, "supported" on their saved artist). Signed-out fans can tip too.
//
// Stripe's own error messages never reach a fan; Sentry gets them.

import { getClient } from './db';
import { endpoint, type EndpointResult, type OptionalUserRequest } from './http/endpoint';
import type { BearerUser } from './middleware';
import { isLiveMode, isStripeRejection, stripeMode, stripeRequest, StripeError, type StripeCheckoutSession } from './stripe';
import { getGoals, tipEligibility } from './tips-db';
import { cacheGet, cacheSet } from './cache';
import { respond, siteUrl } from './tips-http';
import {
  ONE_OFF_MAX_CENTS,
  ONE_OFF_MIN_CENTS,
  ONE_OFF_PRESETS_CENTS,
  canChargeApplicationFee,
  formatUsd,
  isValidOneOffAmount,
  tipBreakdown,
} from '../shared/tips';
import { Sentry, withSentry } from '../lib/sentry';

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handleRequest({ method, query, body, user }: OptionalUserRequest): Promise<EndpointResult> {
  try {
    if (method === 'GET') return await readTipPage(query.slug ?? '');
    return await createCheckout(body, user);
  } catch (err) {
    Sentry.captureException(err, {
      extra: {
        context: `tips-checkout.${method}`,
        stripeStatus: err instanceof StripeError ? err.status : undefined,
        stripeCode: err instanceof StripeError ? err.code : undefined,
      },
    });
    // Stripe refusing the session (a 4xx) means something about the artist's account: retrying
    // won't help the fan, so don't ask them to. The Stripe error code rides along (code only —
    // codes are programmatic, documented identifiers meant for display; the raw message may carry
    // account details we don't broadcast). The tip page surfaces it to the artist-side ops flow,
    // and it turns "can't take tips" from a guess into a diagnosis when it happens in production.
    if (isStripeRejection(err)) return respond(409, { error: "This artist can't take tips right now.", code: err.code ?? null });
    return respond(502, { error: "Couldn't start the payment. Try again in a moment." });
  }
}

async function readTipPage(slug: string) {
  if (!SLUG_REGEX.test(slug)) return respond(400, { error: 'Invalid artist' });

  // The whole GET answer — eligibility verdict included — rides one cache entry. The reads it
  // replaces (2 serial eligibility reads, then goals) are exactly the latency the window-open
  // moment feels, and a fan flow resolves the artist once before Stripe takes over, so none of
  // them is needed again while the entry is fresh. Artist-side edits (fee, goals, switch)
  // propagate within the TTL.
  const cached = await cacheGet<TipPagePayload>(`tipspg:${stripeMode()}:${slug}`);
  if (cached) return respond(200, cached);

  const eligibility = await tipEligibility(slug);
  // No such artist stays an immediate 404, uncached — a typo must never be answered with
  // "isn't taking tips", and nothing here is worth remembering about it.
  if (!eligibility.ok && !eligibility.artist) {
    return respond(eligibility.status, { error: eligibility.reason });
  }
  if (!eligibility.ok) {
    const negativeArtist = eligibility.artist;
    if (!negativeArtist) {
      // Unreachable while tipEligibility keeps its contract (every !ok answer about a *found*
      // artist carries it), but respond like it: not an answer we cache.
      return respond(eligibility.status, { error: eligibility.reason });
    }
    // 200 with no fee, goals or presets. Short window: an artist flipping their switch back sees
    // it within 10s.
    const body: TipPagePayload = { artist: negativeArtist, takingTips: false };
    await cacheSet(`tipspg:${stripeMode()}:${slug}`, body, TIP_PAGE_NOT_TAKING_TTL_SECONDS);
    return respond(200, body);
  }
  const artist = eligibility.artist;
  const body: TipPagePayload = {
    artist,
    takingTips: true,
    feeBasisPoints: effectiveFeeBasisPoints(eligibility.account),
    goals: await getGoals(getClient()!, artist.id, { openOnly: true }),
    presetsCents: ONE_OFF_PRESETS_CENTS,
    minCents: ONE_OFF_MIN_CENTS,
    maxCents: ONE_OFF_MAX_CENTS,
  };
  await cacheSet(`tipspg:${stripeMode()}:${slug}`, body, 60);
  return respond(200, body);
}

const TIP_PAGE_NOT_TAKING_TTL_SECONDS = 10;

interface TipPagePayload {
  artist: { id: string; slug: string; name: string; imageUrl: string | null };
  takingTips: boolean;
  feeBasisPoints?: number;
  goals?: Awaited<ReturnType<typeof getGoals>>;
  presetsCents?: typeof ONE_OFF_PRESETS_CENTS;
  minCents?: number;
  maxCents?: number;
}

async function createCheckout(body: Record<string, unknown>, fan: BearerUser | null) {
  const slug = typeof body.artistSlug === 'string' ? body.artistSlug : '';
  if (!SLUG_REGEX.test(slug)) return respond(400, { error: 'Invalid artist' });
  if (!isValidOneOffAmount(body.amountCents)) {
    return respond(400, { error: `Tips are between ${formatUsd(ONE_OFF_MIN_CENTS)} and ${formatUsd(ONE_OFF_MAX_CENTS)}` });
  }
  const amountCents = body.amountCents;
  const coverFees = body.coverFees !== false; // on by default (spec §5)

  const eligibility = await tipEligibility(slug);
  if (!eligibility.ok) return respond(eligibility.status, { error: eligibility.reason });
  const { artist, account } = eligibility;

  let goalId: string | null = null;
  if (body.goalId !== undefined && body.goalId !== null && body.goalId !== '') {
    if (typeof body.goalId !== 'string' || !UUID_REGEX.test(body.goalId)) return respond(400, { error: 'Invalid goal' });
    const open = await getGoals(getClient()!, artist.id, { openOnly: true });
    if (!open.some(g => g.id === body.goalId)) return respond(400, { error: 'That goal is closed' });
    goalId = body.goalId;
  }

  const breakdown = tipBreakdown(amountCents, coverFees, effectiveFeeBasisPoints(account));

  // Everything the webhook needs to record the payment, on the PaymentIntent (which the charge
  // events carry) and the Session (which checkout.session.completed carries).
  const metadata: Record<string, string> = {
    unstream_kind: 'one_off',
    unstream_artist_id: artist.id,
    unstream_amount_cents: String(amountCents),
    // The fee this payment carries, so the webhook records what Stripe actually took even if the
    // artist changes their fee before the fan finishes paying.
    unstream_application_fee_cents: String(breakdown.applicationFeeCents),
    ...(goalId ? { unstream_goal_id: goalId } : {}),
    ...(fan ? { unstream_fan_user_id: fan.userId } : {}),
  };

  const session = await stripeRequest<StripeCheckoutSession>('POST', '/v1/checkout/sessions', {
    mode: 'payment',
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: breakdown.grossCents,
        product_data: {
          name: `Support for ${artist.name}'s music`,
          description: coverFees
            ? `${formatUsd(amountCents)} for ${artist.name}, plus ${formatUsd(breakdown.grossCents - amountCents)} to cover fees`
            : `${formatUsd(amountCents)} for ${artist.name}`,
        },
      },
    }],
    payment_method_types: ['card'],
    payment_intent_data: {
      application_fee_amount: breakdown.applicationFeeCents > 0 ? breakdown.applicationFeeCents : null,
      description: `Support for ${artist.name}'s music via Unstream`,
      metadata,
    },
    metadata,
    success_url: `${siteUrl()}/tip/thanks?artist=${encodeURIComponent(artist.slug)}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl()}/tip/${encodeURIComponent(artist.slug)}`,
  }, { stripeAccount: account.stripe_account_id });

  if (!session.url) throw new Error('Checkout Session has no url');

  // The webhook records a payment only for a session written here, with these figures, and never
  // trusts a session's metadata: the artist can create sessions on their own account with any
  // metadata they like (20261204130000_tip-checkouts.sql). Unwritten, the fan isn't sent to pay:
  // a payment the webhook won't record must not be taken.
  const started = {
    stripe_session_id: session.id,
    artist_id: artist.id,
    stripe_account_id: account.stripe_account_id,
    livemode: isLiveMode(),
    amount_cents: amountCents,
    gross_cents: breakdown.grossCents,
    application_fee_cents: breakdown.applicationFeeCents,
    goal_id: goalId,
  };
  const ledger = () => getClient()!.from('tip_checkouts');
  let { error: ledgerError } = await ledger().insert({ ...started, fan_user_id: fan?.userId ?? null });
  // 23503: the fan deleted their account and this tab still holds its old token, which reads as
  // signed in for up to an hour. They can tip like anyone signed out.
  if (ledgerError?.code === '23503' && fan) {
    ({ error: ledgerError } = await ledger().insert({ ...started, fan_user_id: null }));
  }
  if (ledgerError) throw new Error(`tip_checkouts insert failed: ${ledgerError.message}`);

  return respond(200, { url: session.url, breakdown });
}

/**
 * The fee this artist's tips carry: their chosen fee, except where Stripe doesn't allow a platform
 * fee on the account's country (NO_APPLICATION_FEE_COUNTRIES), where it's 0 whatever is stored.
 * The tip page shows the same figure, so the breakdown the fan sees is what Stripe is sent.
 */
function effectiveFeeBasisPoints(account: { fee_basis_points: number; country: string | null }): number {
  return canChargeApplicationFee(account.country) ? account.fee_basis_points : 0;
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'money: starts or settles a payment; get_tip_link returns the tip page instead, where the person pays' },
  // Anonymous and public, so CORS is restricted to unstream.stream, like the site's other
  // anonymous endpoints: no other site's page should be able to start a payment form.
  cors: 'site',
  methods: ['GET', 'POST'],
  // Tipping needs no account. A fan who is signed in is handed over as `user`, so the tip can
  // be credited to them; nobody is refused for not being one.
  auth: 'optional',
  // POST creates a payment form, so it gets the strict limiter (card-testing defence, spec §9);
  // GET only reads the page's data.
  rateLimit: (method) => (method === 'POST' ? 'strict' : 'standard'),
  jsonBody: true,
}, handleRequest));
