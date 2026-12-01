// Who may use image credits and upload alt text (docs/specs/release-autopost-spec.md, "Image
// credits"). The releaseAutopost precedent (release-autopost-access.ts): while the `imageCredits`
// flag is off, which is how it ships, only the admin account gets them, so they can be tried on
// Brandon's own artists before anyone else sees a field.
//
// **Every surface checks this on the server**: the endpoints that write a credit or alt text,
// the payloads that tell a page whether to show those fields, and the sweep before it fills
// {credit} or sends an upload's alt text. A credit can only be written through a gated endpoint,
// so the public pages, which show whatever credit is stored, need no check of their own.

import { getFeatureFlag } from './feature-flags';

/**
 * Whether this account may use image credits: the admin account (ADMIN_EMAIL) always, everyone
 * else only once the `imageCredits` flag is on. The flag fails closed, so a Redis outage leaves
 * it admin-only. The admin is answered without reading the flag.
 */
export async function canUseImageCredits(email: string | null | undefined): Promise<boolean> {
  const admin = process.env.ADMIN_EMAIL;
  if (admin && email && email.toLowerCase() === admin.toLowerCase()) return true;
  return getFeatureFlag('imageCredits');
}
