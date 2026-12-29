// Ending an artist plan for good, when the claim or the account behind it goes
// (docs/specs/account-deletion-spec.md). The artist's own cancel button is Stripe's portal.

import { isLiveMode, stripeMode, stripeRequest, StripeError, type StripeCheckoutSession } from './stripe';
import type { StripeSubscription } from './artist-plan-stripe';
import type { ArtistPlanRow } from './artist-plan-db';

/** Stripe's final statuses: nothing more will ever be charged. */
const ENDED = ['canceled', 'incomplete_expired'];

/** Stripe no longer has it (or it can't be changed any more), so there is nothing left to stop. */
function alreadyGone(err: unknown): boolean {
  return err instanceof StripeError && (err.status === 404 || err.code === 'resource_missing');
}

/**
 * Cancel this plan now, with no refund. Safe to repeat; throws if anything might still bill.
 *
 * Asks Stripe what the customer has rather than trusting the row: the row is written before
 * checkout and follows a webhook, so it can say 'none' about a subscription paid a moment ago. The
 * customer exists only for this artist's plan, so all of its subscriptions are the plan. An open
 * checkout page is closed first, or it could still be paid after the account is gone.
 */
export async function cancelArtistPlan(
  row: Pick<ArtistPlanRow, 'livemode' | 'stripe_customer_id' | 'status'>,
): Promise<void> {
  if (!stripeMode() || row.livemode !== isLiveMode()) {
    // The key in hand can't reach this subscription. A test one bills nobody. A live one might, so
    // refuse: dropping its row would leave someone paying with nothing here to show for it.
    if (row.livemode && !ENDED.includes(row.status)) {
      throw new Error('a live artist plan cannot be cancelled with the Stripe key configured here');
    }
    return;
  }

  const customer = row.stripe_customer_id;
  try {
    const open = await stripeRequest<{ data: StripeCheckoutSession[] }>('GET', '/v1/checkout/sessions', {
      customer, status: 'open', limit: 100,
    });
    for (const session of open.data) {
      try {
        await stripeRequest('POST', `/v1/checkout/sessions/${encodeURIComponent(session.id)}/expire`);
      } catch (err) {
        // 400: it was paid or expired since the list. If paid, its subscription is in the next list.
        if (!alreadyGone(err) && !(err instanceof StripeError && err.status === 400)) throw err;
      }
    }

    const subscriptions = await stripeRequest<{ data: StripeSubscription[] }>('GET', '/v1/subscriptions', {
      customer, status: 'all', limit: 100,
    });
    for (const subscription of subscriptions.data) {
      if (ENDED.includes(subscription.status)) continue;
      try {
        await stripeRequest('DELETE', `/v1/subscriptions/${encodeURIComponent(subscription.id)}`);
      } catch (err) {
        if (!alreadyGone(err)) throw err;
      }
    }
  } catch (err) {
    // The customer itself was deleted in Stripe, which ends its subscriptions.
    if (!alreadyGone(err)) throw err;
  }
}
