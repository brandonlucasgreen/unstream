// Cloudflare's own addresses: the ranges its edge connects to an origin from.
//
// Why the backend needs them: unstream.stream is proxied by Cloudflare, so the address Netlify
// sees connecting is Cloudflare's, and the visitor's is in the `CF-Connecting-IP` header. But the
// site also answers at its netlify.app address, which is NOT behind Cloudflare
// (api/lib/internal-origin.ts), and there that header is whatever the caller typed. Rate limits
// are counted per address, so a header anyone can set is a rate limit anyone can skip. The header
// is believed only when the connection itself came from one of these ranges
// (getClientIp, api/functions/ratelimit.ts).
//
// The list is https://www.cloudflare.com/ips-v4 and /ips-v6, copied on 2026-12-03. It has
// changed a handful of times in ten years. If Cloudflare adds a range and this list lacks it,
// visitors arriving through the new range are counted under Cloudflare's address in place of
// their own and share one rate-limit bucket; getClientIp reports that to Sentry the first time it
// sees it, and the fix is to add the range here.

import { inIpv4Ranges, ipv4ToNumber, parseIpv4Ranges, samePrefix } from './ip-ranges';

const CLOUDFLARE_IPV4_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

// Every IPv6 range is /32 or shorter, so the first two groups of an address decide it.
const CLOUDFLARE_IPV6_RANGES = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

/** The first 32 bits of an IPv6 address, or null when its first two groups aren't written out. */
function ipv6LeadingBits(address: string): number | null {
  const groups = address.split(':');
  if (groups.length < 3) return null;
  if (!/^[0-9a-f]{1,4}$/.test(groups[0]) || !/^[0-9a-f]{1,4}$/.test(groups[1])) return null;
  return ((parseInt(groups[0], 16) << 16) | parseInt(groups[1], 16)) >>> 0;
}

const IPV4_RANGES = parseIpv4Ranges(CLOUDFLARE_IPV4_RANGES);

const IPV6_RANGES = CLOUDFLARE_IPV6_RANGES.map((range) => {
  const [base, bits] = range.split('/');
  return { base: ipv6LeadingBits(base) as number, bits: Number(bits) };
});

/**
 * Is this address one of Cloudflare's? Anything that doesn't parse as an address is not.
 */
export function isCloudflareAddress(address: string): boolean {
  const addr = address.trim().toLowerCase();

  const v4 = ipv4ToNumber(addr);
  if (v4 !== null) return inIpv4Ranges(v4, IPV4_RANGES);

  const v6 = ipv6LeadingBits(addr);
  if (v6 !== null) return IPV6_RANGES.some((range) => samePrefix(v6, range.base, range.bits));

  return false;
}
