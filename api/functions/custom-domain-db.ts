// The artist_custom_domains table: reads and the Cloudflare status sync, shared by the custom
// domain endpoints and the daily sweep.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getCustomHostname, hostnameErrors, type CustomHostname } from './cloudflare-saas';

export interface CustomDomainRow {
  artist_id: string;
  hostname: string;
  user_id: string;
  cloudflare_hostname_id: string | null;
  status: string;
  ssl_status: string | null;
  verification_errors: string[] | null;
  plan_ended_at: string | null;
  hide_branding: boolean;
  created_at: string;
  updated_at: string;
}

export async function getCustomDomain(client: SupabaseClient, artistId: string): Promise<CustomDomainRow | null> {
  const { data, error } = await client.from('artist_custom_domains').select('*').eq('artist_id', artistId).maybeSingle();
  if (error) throw new Error(`artist_custom_domains read failed: ${error.message}`);
  return (data as CustomDomainRow | null) ?? null;
}

/** Serving: Cloudflare has the hostname and its certificate active. The plan is checked apart. */
export function isDomainLive(row: Pick<CustomDomainRow, 'status' | 'ssl_status'> | null): boolean {
  return !!row && row.status === 'active' && row.ssl_status === 'active';
}

/** Write Cloudflare's current view of the hostname onto the row, and return the row as written. */
export async function applyHostnameState(client: SupabaseClient, row: CustomDomainRow, remote: CustomHostname): Promise<CustomDomainRow> {
  const patch = {
    status: remote.status,
    ssl_status: remote.ssl?.status ?? null,
    verification_errors: hostnameErrors(remote),
    updated_at: new Date().toISOString(),
  };
  const { error } = await client.from('artist_custom_domains').update(patch).eq('artist_id', row.artist_id);
  if (error) throw new Error(`artist_custom_domains update failed: ${error.message}`);
  return { ...row, ...patch };
}

/** Ask Cloudflare where a hostname that isn't live yet has got to. Live rows aren't re-read. */
export async function refreshCustomDomain(client: SupabaseClient, row: CustomDomainRow): Promise<CustomDomainRow> {
  if (!row.cloudflare_hostname_id || isDomainLive(row)) return row;
  return applyHostnameState(client, row, await getCustomHostname(row.cloudflare_hostname_id));
}
