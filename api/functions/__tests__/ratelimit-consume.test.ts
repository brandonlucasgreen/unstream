import { describe, it, expect, vi, beforeEach } from 'vitest';

// consumeRateLimit reports what is left as well as whether a request was refused (the MCP
// endpoint puts it on every tool result), and checkRateLimit is built on it. These pin the
// figures it reports; ratelimit-account-tier.test.ts pins which buckets are spent.

const answers = vi.hoisted(() => new Map<string, { success: boolean; remaining: number; reset: number }>());
const redis = vi.hoisted(() => ({ client: {} as object | null, fail: false }));

vi.mock('../redis', () => ({ getRedis: () => redis.client, reportRedisFailure: vi.fn() }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../middleware', () => ({ authenticateBearerFast: vi.fn() }));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    prefix: string;
    constructor(opts: { prefix: string }) { this.prefix = opts.prefix; }
    static slidingWindow() { return {}; }
    async limit() {
      if (redis.fail) throw new Error('upstash down');
      return answers.get(this.prefix)!;
    }
  },
}));

const { consumeRateLimit, checkRateLimit } = await import('../ratelimit');
const inSeconds = (s: number) => Date.now() + s * 1000;

beforeEach(() => {
  answers.clear();
  redis.client = {};
  redis.fail = false;
});

describe('consumeRateLimit', () => {
  it("reports the minute's figures when they bind", async () => {
    answers.set('rl:standard', { success: true, remaining: 12, reset: inSeconds(40) });
    expect(await consumeRateLimit('k', 'standard')).toEqual({ limited: false, remaining: 12, resetSeconds: 40, window: 'minute' });
  });

  it("reports the day's figures when fewer are left there", async () => {
    answers.set('rl:strict', { success: true, remaining: 9, reset: inSeconds(30) });
    answers.set('rl:daily:strict', { success: true, remaining: 3, reset: inSeconds(5000) });
    expect(await consumeRateLimit('k', 'strict')).toEqual({ limited: false, remaining: 3, resetSeconds: 5000, window: 'day' });
  });

  it('names the window that refused, so the wait can be stated truthfully', async () => {
    answers.set('rl:strict', { success: true, remaining: 9, reset: inSeconds(30) });
    answers.set('rl:daily:strict', { success: false, remaining: 0, reset: inSeconds(7200) });
    expect(await consumeRateLimit('k', 'strict')).toEqual({ limited: true, remaining: 0, resetSeconds: 7200, window: 'day' });
  });

  it('fails open, as null, when Redis is unconfigured or errors', async () => {
    redis.client = null;
    expect(await consumeRateLimit('k', 'standard')).toBeNull();
    redis.client = {};
    redis.fail = true;
    expect(await consumeRateLimit('k', 'standard')).toBeNull();
  });
});

describe('checkRateLimit, built on it', () => {
  it('answers the same 429s as before', async () => {
    answers.set('rl:strict', { success: true, remaining: 9, reset: inSeconds(30) });
    answers.set('rl:daily:strict', { success: false, remaining: 0, reset: inSeconds(100) });
    const daily = await checkRateLimit('k', 'strict', { 'X-Cors': '1' });
    expect(daily.limited).toBe(true);
    expect(daily.response?.statusCode).toBe(429);
    expect(daily.response?.headers).toEqual({ 'X-Cors': '1', 'Retry-After': '100' });
    expect(JSON.parse(daily.response!.body)).toEqual({ error: 'Daily request limit exceeded. Please try again tomorrow.' });

    answers.set('rl:standard', { success: false, remaining: 0, reset: inSeconds(20) });
    const minute = await checkRateLimit('k', 'standard', {});
    expect(JSON.parse(minute.response!.body)).toEqual({ error: 'Too many requests. Please try again later.' });

    answers.set('rl:lenient', { success: true, remaining: 100, reset: inSeconds(20) });
    expect(await checkRateLimit('k', 'lenient', {})).toEqual({ limited: false });
  });
});
