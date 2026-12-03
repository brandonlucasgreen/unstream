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

/** A dotted IPv4 address as one unsigned 32-bit number, or null when it isn't one. */
function ipv4ToNumber(address: string): number | null {
  const m = address.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** The first 32 bits of an IPv6 address, or null when its first two groups aren't written out. */
function ipv6LeadingBits(address: string): number | null {
  const groups = address.split(':');
  if (groups.length < 3) return null;
  if (!/^[0-9a-f]{1,4}$/.test(groups[0]) || !/^[0-9a-f]{1,4}$/.test(groups[1])) return null;
  return ((parseInt(groups[0], 16) << 16) | parseInt(groups[1], 16)) >>> 0;
}

/** Whether the top `bits` bits of two 32-bit numbers are the same. */
function samePrefix(a: number, b: number, bits: number): boolean {
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

const IPV4_RANGES = CLOUDFLARE_IPV4_RANGES.map((range) => {
  const [base, bits] = range.split('/');
  return { base: ipv4ToNumber(base) as number, bits: Number(bits) };
});

const IPV6_RANGES = CLOUDFLARE_IPV6_RANGES.map((range) => {
  const [base, bits] = range.split('/');
  return { base: ipv6LeadingBits(base) as number, bits: Number(bits) };
});

/**
 * Is this address one of Cloudflare's? Anything that doesn't parse as an address is not.
 */
export function isCloudflareAddress(address: string): boolean {
  const addr = address.trim().toLowerCase();

  // An IPv4 address written as IPv6 (::ffff:104.16.0.1) is judged as the IPv4 address it is.
  const mapped = addr.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  const v4 = ipv4ToNumber(mapped ? mapped[1] : addr);
  if (v4 !== null) return IPV4_RANGES.some((range) => samePrefix(v4, range.base, range.bits));

  const v6 = ipv6LeadingBits(addr);
  if (v6 !== null) return IPV6_RANGES.some((range) => samePrefix(v6, range.base, range.bits));

  return false;
}
