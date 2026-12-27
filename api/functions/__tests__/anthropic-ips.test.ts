import { describe, it, expect } from 'vitest';
import { isClaudeConnectorAddress } from '../../lib/anthropic-ips';
import { parseIpv4Ranges } from '../../lib/ip-ranges';

describe('isClaudeConnectorAddress', () => {
  it('covers both published connector ranges, edge to edge', () => {
    for (const ip of ['160.79.104.0', '160.79.111.255', '153.61.216.0', '153.61.223.255', '::ffff:160.79.106.35']) {
      expect(isClaudeConnectorAddress(ip), ip).toBe(true);
    }
  });

  it('refuses the addresses either side, and anything that is not an IPv4 address', () => {
    for (const ip of ['160.79.103.255', '160.79.112.0', '153.61.215.255', '153.61.224.0', '2607:6bc0::1', 'unknown', '', '160.79.104.0.evil.example', '160.79.104.999', '160.079.104.1']) {
      expect(isClaudeConnectorAddress(ip), ip).toBe(false);
    }
  });
});

describe('parseIpv4Ranges', () => {
  it('refuses a mistyped range instead of matching nothing, or too much', () => {
    for (const range of ['160.79.104.0', '160.79.104.0/', '160.79.104.0/33', '160.79.104.0/x', '160.79.104/21']) {
      expect(() => parseIpv4Ranges([range]), range).toThrow(/Not an IPv4 range/);
    }
  });
});
