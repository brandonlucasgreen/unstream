// Internal: POST /.netlify/functions/custom-domain-sweep — daily, from
// .github/workflows/custom-domain-sweep.yml (docs/specs/artist-plan-spec.md, "Custom domains").
//
// A domain stops serving the moment its artist's plan ends (custom-domain-resolve.ts checks the
// plan on every uncached view). This sweep does the slower half: the first day it sees the plan
// gone it notes the date, and GRACE_DAYS later it removes the hostname from Cloudflare (each one
// past the first 100 is billed monthly) and deletes the row. An artist who re-subscribes inside
// the grace period keeps their domain with no DNS change. It also re-reads every domain that isn't
// live yet, so one whose artist never comes back to the page still goes live.

import { getClient } from './db';
import { endpoint, type EndpointResult } from './http/endpoint';
import { hasArtistPlan } from './artist-plan-db';
import { cloudflareConfigured, deleteCustomHostname } from './cloudflare-saas';
import { isDomainLive, refreshCustomDomain, type CustomDomainRow } from './custom-domain-db';
import { purgeCacheTags } from './purge-cache';
import { Sentry, withSentry } from '../lib/sentry';

export const GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

async function handleRequest(): Promise<EndpointResult> {
  const client = getClient();
  if (!client) return { status: 500, body: { error: 'Database not configured' } };
  if (!cloudflareConfigured()) return { status: 200, body: { ok: true, skipped: 'Cloudflare not configured' } };

  const { data, error } = await client.from('artist_custom_domains').select('*').limit(1000);
  if (error) return { status: 500, body: { error: error.message } };

  const counts = { checked: 0, refreshed: 0, graceStarted: 0, graceCleared: 0, removed: 0, failed: 0 };
  for (const row of (data ?? []) as CustomDomainRow[]) {
    counts.checked += 1;
    try {
      const onPlan = await hasArtistPlan(client, row.artist_id);
      if (onPlan) {
        if (row.plan_ended_at) {
          await client.from('artist_custom_domains').update({ plan_ended_at: null }).eq('artist_id', row.artist_id);
          counts.graceCleared += 1;
        }
        if (!isDomainLive(row)) {
          await refreshCustomDomain(client, row);
          counts.refreshed += 1;
        }
        continue;
      }
      if (!row.plan_ended_at) {
        await client.from('artist_custom_domains').update({ plan_ended_at: new Date().toISOString() }).eq('artist_id', row.artist_id);
        counts.graceStarted += 1;
        continue;
      }
      if (Date.now() - new Date(row.plan_ended_at).getTime() < GRACE_DAYS * DAY_MS) continue;
      if (row.cloudflare_hostname_id) await deleteCustomHostname(row.cloudflare_hostname_id);
      const { error: deleteError } = await client.from('artist_custom_domains').delete().eq('artist_id', row.artist_id);
      if (deleteError) throw new Error(deleteError.message);
      await purgeCacheTags([`custom-domain-${row.hostname}`], 'CustomDomainSweep');
      counts.removed += 1;
    } catch (err) {
      counts.failed += 1;
      Sentry.captureException(err, { extra: { context: 'custom-domain-sweep', artistId: row.artist_id } });
    }
  }
  return { status: counts.failed > 0 ? 500 : 200, body: { ok: counts.failed === 0, ...counts } };
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: our own functions and workflows call it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
