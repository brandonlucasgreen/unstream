import { describe, it, expect, vi, beforeEach } from 'vitest';

// Rate limits are counted per address, so the address has to be one the caller can't choose.
// unstream.stream is behind Cloudflare, where the visitor's address is in `cf-connecting-ip`; the
// site's netlify.app address is not, and there the header is whatever the caller typed. Until
// 2026-12-03 getClientIp read the header first and believed it anywhere, so a caller on
// netlify.app got a fresh bucket per request by changing it. These pin when it is believed.

vi.mock('../redis', () => ({
  getRedis: () => null,
  reportRedisFailure: vi.fn(),
}));

const captureMessage = vi.fn();
vi.mock('../../lib/sentry', () => ({
  Sentry: {
    captureMessage: (...args: unknown[]) => captureMessage(...args),
    captureException: vi.fn(),
  },
}));

vi.mock('../middleware', () => ({
  authenticateBearerFast: vi.fn(),
}));

import { isCloudflareAddress } from '../../lib/cloudflare-ips';
import { getClientIp } from '../ratelimit';

beforeEach(() => {
  captureMessage.mockClear();
});

describe('isCloudflareAddress', () => {
  it('recognises addresses inside Cloudflare\'s ranges', () => {
    expect(isCloudflareAddress('104.16.0.1')).toBe(true);
    expect(isCloudflareAddress('104.23.255.254')).toBe(true); // last address of 104.16.0.0/13
    expect(isCloudflareAddress('172.71.10.20')).toBe(true); // inside 172.64.0.0/13
    expect(isCloudflareAddress('162.159.1.1')).toBe(true); // inside 162.158.0.0/15
    expect(isCloudflareAddress('2606:4700:10::6816:1')).toBe(true);
    expect(isCloudflareAddress('2a06:98c7::1')).toBe(true); // 2a06:98c0::/29 runs to 98c7
    expect(isCloudflareAddress('::ffff:104.16.0.1')).toBe(true);
  });

  it('refuses addresses just outside them, and anything that is not an address', () => {
    expect(isCloudflareAddress('104.24.0.0')).toBe(true); // 104.24.0.0/14 starts here
    expect(isCloudflareAddress('104.28.0.0')).toBe(false); // and ends before here
    expect(isCloudflareAddress('172.72.0.1')).toBe(false);
    expect(isCloudflareAddress('203.0.113.9')).toBe(false);
    expect(isCloudflareAddress('2a06:98c8::1')).toBe(false);
    expect(isCloudflareAddress('2001:db8::1')).toBe(false);
    expect(isCloudflareAddress('::1')).toBe(false);
    expect(isCloudflareAddress('')).toBe(false);
    expect(isCloudflareAddress('104.16.0.1, 203.0.113.9')).toBe(false);
    expect(isCloudflareAddress('999.16.0.1')).toBe(false);
  });
});

describe('getClientIp', () => {
  it('reads the visitor from cf-connecting-ip when Cloudflare is who connected', () => {
    expect(getClientIp({
      'x-nf-client-connection-ip': '172.71.10.20',
      'cf-connecting-ip': '198.51.100.7',
    })).toBe('198.51.100.7');
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('ignores a cf-connecting-ip sent straight to the netlify.app address', () => {
    // The attack: a different made-up header on every request, each one a fresh bucket.
    const first = getClientIp({ 'x-nf-client-connection-ip': '203.0.113.9', 'cf-connecting-ip': '1.1.1.1' });
    const second = getClientIp({ 'x-nf-client-connection-ip': '203.0.113.9', 'cf-connecting-ip': '8.8.8.8' });
    expect(first).toBe('203.0.113.9');
    expect(second).toBe('203.0.113.9');
  });

  it('reports the unrecognised sender once, not once per request', () => {
    // An earlier test in this file may already have used the one report this container gets.
    getClientIp({ 'x-nf-client-connection-ip': '203.0.113.9', 'cf-connecting-ip': '1.1.1.1' });
    captureMessage.mockClear();
    getClientIp({ 'x-nf-client-connection-ip': '203.0.113.9', 'cf-connecting-ip': '8.8.4.4' });
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('uses Netlify\'s address for a caller who sends no Cloudflare header', () => {
    expect(getClientIp({ 'x-nf-client-connection-ip': '203.0.113.9' })).toBe('203.0.113.9');
    expect(getClientIp({ 'client-ip': '203.0.113.10' })).toBe('203.0.113.10');
  });

  it('never lets x-forwarded-for override Netlify\'s address', () => {
    expect(getClientIp({
      'x-nf-client-connection-ip': '203.0.113.9',
      'x-forwarded-for': '1.2.3.4, 5.6.7.8',
    })).toBe('203.0.113.9');
  });

  it('off Netlify, reads whatever header there is', () => {
    expect(getClientIp({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })).toBe('1.2.3.4');
    expect(getClientIp({})).toBe('unknown');
  });
});
