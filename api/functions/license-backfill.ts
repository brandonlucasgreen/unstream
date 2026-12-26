// Starts one small batch of the license backfill, and says how much is left.
//
// Licenses are read whenever a release page is read for prices, but artists nobody follows are
// never re-read, so most of the catalogue would never get one. This reads those pages once each,
// a batch every two hours (.github/workflows/license-backfill.yml), about three weeks in all.
//
// The reading happens in license-backfill-background.ts. This half answers the workflow because a
// background function always says 202, whatever happened.
//
// When `remaining` reaches 0 the workflow and both functions can be deleted.

import { countSourcesWithoutLicenseCheck } from './db';
import { internalFunctionOrigin } from '../lib/internal-origin';
import { withSentry } from '../lib/sentry';
import { endpoint, type EndpointResult } from './http/endpoint';
import { isCatalogEnabled } from './request-catalog';

async function handleRequest(): Promise<EndpointResult> {
  if (!isCatalogEnabled()) {
    return { status: 503, body: { error: 'Cataloging is disabled on this deploy (RELEASE_CATALOG_ENABLED is not set).' } };
  }

  const remaining = await countSourcesWithoutLicenseCheck();
  if (remaining === null) return { status: 503, body: { error: 'Could not count the sources left to read' } };
  if (remaining === 0) return { status: 200, body: { remaining, started: false } };

  const origin = internalFunctionOrigin();
  const secret = process.env.INTERNAL_FUNCTION_SECRET;
  if (!origin || !secret) return { status: 503, body: { error: 'Site URL or INTERNAL_FUNCTION_SECRET is not configured' } };

  try {
    const response = await fetch(`${origin}/.netlify/functions/license-backfill-background`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 202) return { status: 200, body: { remaining, started: true } };
    return { status: 502, body: { error: `The backfill function answered HTTP ${response.status}`, remaining } };
  } catch (error) {
    console.error('[license-backfill] dispatch failed:', error instanceof Error ? error.message : String(error));
    return { status: 502, body: { error: 'Could not reach the backfill function', remaining } };
  }
}

export const handler = withSentry(endpoint({
  mcp: { exclude: 'internal job: a workflow calls it, with the internal secret' },
  cors: 'none',
  methods: ['POST'],
  auth: 'internal',
  jsonBody: false,
}, handleRequest));
