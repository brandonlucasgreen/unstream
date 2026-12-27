// Is an address inside a published range? Shared by the lists of other companies' addresses
// (cloudflare-ips.ts, anthropic-ips.ts).

/**
 * A dotted IPv4 address as one unsigned 32-bit number, or null when it isn't one. An IPv4 address
 * written as IPv6 (::ffff:104.16.0.1) is read as the IPv4 address it is. Leading zeros (104.016.0.1)
 * are refused: some parsers read them as octal, so they don't name one address.
 */
export function ipv4ToNumber(address: string): number | null {
  const m = address.trim().toLowerCase().match(/^(?:::ffff:)?(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

/** Whether the top `bits` bits of two 32-bit numbers are the same. */
export function samePrefix(a: number, b: number, bits: number): boolean {
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export interface Ipv4Range {
  base: number;
  bits: number;
}

/**
 * '104.16.0.0/13' and the like, parsed once so each check is only arithmetic. Throws on a mistyped
 * range, which would otherwise match nothing, or far too much, without a word.
 */
export function parseIpv4Ranges(ranges: readonly string[]): Ipv4Range[] {
  return ranges.map((range) => {
    const [address, prefix] = range.split('/');
    const base = ipv4ToNumber(address);
    if (base === null || !/^\d{1,2}$/.test(prefix ?? '') || Number(prefix) > 32) {
      throw new Error(`Not an IPv4 range: ${range}`);
    }
    return { base, bits: Number(prefix) };
  });
}

export function inIpv4Ranges(address: number, ranges: readonly Ipv4Range[]): boolean {
  return ranges.some((range) => samePrefix(address, range.base, range.bits));
}
