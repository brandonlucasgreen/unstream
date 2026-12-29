// API endpoint: POST /api/artist-plan/webhook — Stripe events for the artist plan
// (docs/specs/artist-plan-spec.md).
//
// A *platform* webhook on Unstream's own account, not the Connect one tips use: the plan is a
// subscription the artist pays Unstream. Its signing secret is STRIPE_ARTIST_PLAN_WEBHOOK_SECRET.
// Events to subscribe:
//   checkout.session.completed                 a plan checkout finished: record its subscription
//   customer.subscription.created|updated|deleted
//
// Each event only names a subscription; its state is re-read from Stripe and written as it is now
// (artist-plan-stripe.ts), so order and replays don't matter. When the state changes whether the
// artist is on the plan, the caches of their page and release pages are purged, so their own look
// appears or goes.
// No rate limiter: Stripe is the only caller, and the signature is the authorization. Never logs
// event bodies.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getClient } from './db';
import { isLiveMode, verifyStripeSignature, type StripeEvent } from './stripe';
import { fetchSubscription, PLAN_KIND, recordSubscription } from './artist-plan-stripe';
import { purgeCacheTags } from './purge-cache';
import { Sentry, withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult, type PublicRequest } from './http/endpoint';

async function handleRequest({ headers, rawBody }: PublicRequest): Promise<EndpointResult> {
  const secret = process.env.STRIPE_ARTIST_PLAN_WEBHOOK_SECRET;
  if (!secret) {
    Sentry.captureMessage('[artist-plan-webhook] STRIPE_ARTIST_PLAN_WEBHOOK_SECRET not set', { level: 'error' });
    return { status: 500, body: { error: 'Not configured' } };
  }

  const signature = headers['stripe-signature'] ?? headers['Stripe-Signature'];
  if (!verifyStripeSignature(rawBody, signature, secret)) {
    return { status: 400, body: { error: 'Invalid signature' } };
  }

  let evt: StripeEvent;
  try {
    evt = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: 'Invalid JSON' } };
  }

  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };

  try {
    return { status: 200, body: { received: true, note: await handleEvent(client, evt) } };
  } catch (err) {
    // A 500 makes Stripe retry, which is what we want for a transient failure.
    Sentry.captureException(err, { extra: { context: 'artist-plan-webhook', eventType: evt.type, eventId: evt.id } });
    return { status: 500, body: { error: 'Processing failed' } };
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export async function handleEvent(client: SupabaseClient, evt: StripeEvent): Promise<string> {
  // Events on connected accounts are tips' business, never the plan's.
  if (evt.account) return 'connected account';
  if (evt.livemode !== isLiveMode()) return 'other mode';

  const obj = evt.data.object as Record<string, unknown>;
  let subscriptionId: string | null = null;
  switch (evt.type) {
    case 'checkout.session.completed': {
      const metadata = (obj.metadata ?? {}) as Record<string, string>;
      if (obj.mode !== 'subscription' || metadata.unstream_kind !== PLAN_KIND) return 'not a plan checkout';
      subscriptionId = str(obj.subscription);
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      subscriptionId = str(obj.id);
      break;
    default:
      return 'ignored';
  }
  if (!subscriptionId) return 'no subscription';

  const sub = await fetchSubscription(subscriptionId);
  const note = await recordSubscription(client, sub);
  if (note.startsWith('recorded')) await purgeArtistPages(client, sub.metadata?.unstream_artist_id);
  return note;
}

async function purgeArtistPages(client: SupabaseClient, artistId: string | undefined) {
  if (!artistId) return;
  const { data } = await client.from('artists').select('slug').eq('id', artistId).maybeSingle();
  const slug = (data as { slug?: string } | null)?.slug;
  // Best effort: the pages' own caches run out within the hour either way.
  if (slug) await purgeCacheTags([`artist-${slug}`, `artist-page-${slug}`, `artist-releases-${slug}`], 'ArtistPlanWebhook');
}

export const handler = withSentry(endpoint({
  mcp: { exclude: "money: Stripe's webhook, signature-checked" },
  cors: 'none',
  methods: ['POST'],
  auth: 'none',
  rateLimit: 'none',
  jsonBody: false,
}, handleRequest));
