// Cloudflare for SaaS custom hostnames, for the artist plan's custom domains
// (docs/specs/artist-plan-spec.md, "Custom domains"). Plain fetch, like stripe.ts.
//
// Needs CLOUDFLARE_API_TOKEN (a token scoped to the unstream.stream zone with "SSL and
// Certificates: Edit") and CLOUDFLARE_ZONE_ID. Without either, custom domains read as unavailable.
// Every hostname is validated over HTTP (the certificate is issued once the artist's CNAME points at
// us), which is why nothing here asks the artist for a TXT record.

import { isUrlHostnameAllowed } from './middleware';

const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

export interface CustomHostname {
  id: string;
  hostname: string;
  /** pending, active, moved, blocked, deleted, … */
  status: string;
  ssl?: { status?: string; validation_errors?: Array<{ message?: string }> } | null;
  verification_errors?: string[] | null;
}

export class CloudflareError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'CloudflareError';
  }
}

export function cloudflareConfigured(): boolean {
  return !!process.env.CLOUDFLARE_API_TOKEN && !!process.env.CLOUDFLARE_ZONE_ID;
}

async function cloudflareRequest<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const zone = process.env.CLOUDFLARE_ZONE_ID;
  if (!token || !zone) throw new CloudflareError(500, 'Cloudflare is not configured');
  const url = `${CLOUDFLARE_API}/zones/${encodeURIComponent(zone)}${path}`;
  if (!isUrlHostnameAllowed(url)) throw new CloudflareError(500, 'Cloudflare host not allowed');

  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json().catch(() => ({})) as { success?: boolean; result?: T; errors?: Array<{ message?: string }> };
  if (!res.ok || json.success === false) {
    throw new CloudflareError(res.status, json.errors?.[0]?.message ?? `Cloudflare ${res.status}`);
  }
  return json.result as T;
}

export function createCustomHostname(hostname: string): Promise<CustomHostname> {
  return cloudflareRequest<CustomHostname>('POST', '/custom_hostnames', {
    hostname,
    ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
  });
}

export function getCustomHostname(id: string): Promise<CustomHostname> {
  return cloudflareRequest<CustomHostname>('GET', `/custom_hostnames/${encodeURIComponent(id)}`);
}

/** Removes the hostname. One that Cloudflare no longer has counts as removed. */
export async function deleteCustomHostname(id: string): Promise<void> {
  try {
    await cloudflareRequest('DELETE', `/custom_hostnames/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof CloudflareError && err.status === 404) return;
    throw err;
  }
}

/** Cloudflare's reasons a hostname or its certificate isn't active yet, in its own words. */
export function hostnameErrors(h: CustomHostname): string[] {
  return [
    ...(h.verification_errors ?? []),
    ...((h.ssl?.validation_errors ?? []).map(e => e.message).filter((m): m is string => !!m)),
  ].slice(0, 5);
}
