import { describe, it, expect } from 'vitest';
import { isClaudeConnectorAddress } from '../../lib/anthropic-ips';

describe('isClaudeConnectorAddress', () => {
  it('covers both published connector ranges, edge to edge', () => {
    for (const ip of ['160.79.104.0', '160.79.111.255', '153.61.216.0', '153.61.223.255', '::ffff:160.79.106.35']) {
      expect(isClaudeConnectorAddress(ip), ip).toBe(true);
    }
  });

  it('refuses the addresses either side, and anything that is not an IPv4 address', () => {
    for (const ip of ['160.79.103.255', '160.79.112.0', '153.61.215.255', '153.61.224.0', '2607:6bc0::1', 'unknown', '', '160.79.104.0.evil.example', '160.79.104.999']) {
      expect(isClaudeConnectorAddress(ip), ip).toBe(false);
    }
  });
});
