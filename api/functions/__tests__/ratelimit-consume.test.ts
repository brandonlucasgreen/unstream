import { describe, it, expect, vi, beforeEach } from 'vitest';

// consumeRateLimit reports what is left as well as whether a request was refused (the MCP
// endpoint puts it on every tool result), and checkRateLimit is built on it. These pin the
// figures it reports; ratelimit-account-tier.test.ts pins which buckets are spent.

const answers = vi.hoisted(() => new Map<string, { success: boolean; remaining: number; reset: number }>());
const allowances = vi.hoisted(() => new Map<string, unknown>());
const redis = vi.hoisted(() => ({ client: {} as object | null, fail: false }));

vi.mock('../redis', () => ({ getRedis: () => redis.client, reportRedisFailure: vi.fn() }));
vi.mock('../../lib/sentry', () => ({ Sentry: { captureException: vi.fn(), captureMessage: vi.fn() } }));
vi.mock('../middleware', () => ({ authenticateBearerFast: vi.fn() }));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    prefix: string;
    constructor(opts: { prefix: string; limiter: unknown }) { this.prefix = opts.prefix; allowances.set(opts.prefix, opts.limiter); }
    static slidingWindow(count: number, window: string) { return { count, window }; }
    async limit() {
      if (redis.fail) throw new Error('upstash down');
      return answers.get(this.prefix)!;
    }
  },
}));

const { consumeRateLimit, checkRateLimit, getClientIp, mcpTier, isClaudeTier } = await import('../ratelimit');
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

describe("Claude's connectors", () => {
  const CLAUDE = '160.79.106.35';

  it('draw on their own tiers, and everyone else on the usual ones', () => {
    expect(['strict', 'standard', 'lenient'].map((t) => mcpTier(t as 'strict', CLAUDE))).toEqual(['claudeStrict', 'claudeStandard', 'claudeLenient']);
    expect(['strict', 'standard', 'lenient'].map((t) => mcpTier(t as 'strict', '203.0.113.9'))).toEqual(['strict', 'standard', 'lenient']);
  });

  it('are recognised through Cloudflare, and not from a header a caller typed', () => {
    const tierOf = (headers: Record<string, string>) => mcpTier('strict', getClientIp(headers));
    const cloudflare = '104.16.0.1';
    const caller = '203.0.113.9';
    expect(tierOf({ 'x-nf-client-connection-ip': cloudflare, 'cf-connecting-ip': CLAUDE })).toBe('claudeStrict');
    // Sent straight to the netlify.app address, outside Cloudflare.
    expect(tierOf({ 'x-nf-client-connection-ip': caller, 'cf-connecting-ip': CLAUDE })).toBe('strict');
    expect(tierOf({ 'x-nf-client-connection-ip': caller, 'x-forwarded-for': CLAUDE })).toBe('strict');
    // Through Cloudflare, which sets cf-connecting-ip itself.
    expect(tierOf({ 'x-nf-client-connection-ip': cloudflare, 'cf-connecting-ip': caller, 'x-forwarded-for': CLAUDE })).toBe('strict');
  });

  it('leave a tier they carry nothing for on the ordinary tiers, never on a Claude bucket', () => {
    expect(isClaudeTier('account')).toBe(false);
    // What the call becomes if a tier is ever added without a Claude mapping: itself, not the
    // largest Claude bucket. If the parameter's unions were widened, mcpTier must drop it back to
    // the ordinary allowance rather than default into one.
    expect(mcpTier('account' as 'strict', CLAUDE)).toBe('account');
  });

  it('spend their own buckets, with a larger allowance and a daily quota on live searches', async () => {
    // Only Claude's buckets have an answer here, so a draw on the site's own would throw and read as null.
    answers.set('rl:claude:strict', { success: true, remaining: 59, reset: inSeconds(30) });
    answers.set('rl:daily:claude:strict', { success: false, remaining: 0, reset: inSeconds(7200) });
    answers.set('rl:claude:standard', { success: true, remaining: 179, reset: inSeconds(30) });
    answers.set('rl:claude:lenient', { success: true, remaining: 719, reset: inSeconds(30) });
    expect(await consumeRateLimit(CLAUDE, 'claudeStrict')).toEqual({ limited: true, remaining: 0, resetSeconds: 7200, window: 'day' });
    expect((await consumeRateLimit(CLAUDE, 'claudeStandard'))?.remaining).toBe(179);
    expect((await consumeRateLimit(CLAUDE, 'claudeLenient'))?.remaining).toBe(719);
    expect(Object.fromEntries([...allowances].filter(([prefix]) => prefix.includes('claude')))).toEqual({
      'rl:claude:strict': { count: 60, window: '1 m' },
      'rl:daily:claude:strict': { count: 5000, window: '24 h' },
      'rl:claude:standard': { count: 180, window: '1 m' },
      'rl:claude:lenient': { count: 720, window: '1 m' },
    });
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
