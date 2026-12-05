import { describe, it, expect, vi, beforeEach } from 'vitest';

// The MCP endpoint (mcp.ts): the gate, the refusals, the one rate-limit draw per tool call, and
// both protocol eras answering JSON. Tools are exercised through list_platforms, which reads only
// the platform registry; the tools' own behaviour is in mcp-tools.test.ts.

const mocks = vi.hoisted(() => ({
  flags: {} as Record<string, boolean>,
  production: false,
  consumeRateLimit: vi.fn(),
}));

vi.mock('../feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../feature-flags')>();
  return {
    ...actual,
    getFeatureFlags: async () => Object.fromEntries(actual.FEATURE_FLAGS.map((f) => [f, mocks.flags[f] === true])),
  };
});

vi.mock('../ratelimit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ratelimit')>()),
  consumeRateLimit: (...args: unknown[]) => mocks.consumeRateLimit(...args),
}));

vi.mock('../../lib/production-site', () => ({ isProductionSite: () => mocks.production }));

const { handleMcpRequest, clientNameOf, rateLimitKey } = await import('../mcp');
const { TOOLS } = await import('../../lib/tools/registry');

const ENVELOPE = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'Test-Client', version: '1.0' },
};

/** A 2026-07-28 request, with the headers a real client sends. */
function modern(method: string, params: Record<string, unknown> = {}, id = 1): Request {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    'x-forwarded-for': '203.0.113.9',
  };
  if (typeof params.name === 'string') headers['mcp-name'] = params.name;
  return new Request('http://localhost/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: ENVELOPE } }),
  });
}

function legacy(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
}

/** A JSON-RPC answer, loosely typed: these tests read whichever fields they assert on. */
type RpcAnswer = { id?: unknown; result?: any; error?: any };
const read = async (res: Response) => (await res.json()) as RpcAnswer;

beforeEach(() => {
  mocks.flags = {};
  mocks.production = false;
  mocks.consumeRateLimit.mockReset();
  mocks.consumeRateLimit.mockResolvedValue({ limited: false, remaining: 7, resetSeconds: 42, window: 'minute' });
});

describe('what reaches the server', () => {
  it('refuses GET and DELETE with 405: the endpoint is stateless, with no session stream', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await handleMcpRequest(new Request('http://localhost/mcp', { method }));
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST, OPTIONS');
    }
  });

  it('answers the preflight with CORS for any origin', async () => {
    const res = await handleMcpRequest(new Request('http://localhost/mcp', { method: 'OPTIONS' }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-headers')).toMatch(/Mcp-Protocol-Version/);
  });

  it('is closed in production until the mcpServer flag is on', async () => {
    mocks.production = true;
    expect((await handleMcpRequest(modern('server/discover'))).status).toBe(404);

    mocks.flags = { mcpServer: true };
    expect((await handleMcpRequest(modern('server/discover'))).status).toBe(200);
  });

  it('is open under npm run dev with the flag off, so it can be tried locally', async () => {
    expect((await handleMcpRequest(modern('server/discover'))).status).toBe(200);
  });

  it('refuses a body that is not JSON, a batch, and an oversized body', async () => {
    const notJson = await handleMcpRequest(new Request('http://localhost/mcp', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }));
    expect(notJson.status).toBe(415);

    const batch = await handleMcpRequest(legacy([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]));
    expect(batch.status).toBe(400);

    const huge = await handleMcpRequest(legacy({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(300_000) } }));
    expect(huge.status).toBe(413);
  });
});

describe('the 2026-07-28 protocol', () => {
  it('answers server/discover with the version and the instructions, as JSON', async () => {
    const res = await handleMcpRequest(modern('server/discover'));
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const body = await read(res);
    expect(body.result.supportedVersions).toContain('2026-07-28');
    expect(body.result.instructions).toMatch(/Never guess an artist slug/);
    // Stateless: there is no stream to announce a changed list on.
    expect(body.result.capabilities.tools.listChanged).toBe(false);
  });

  it('answers a malformed slug with a sentence, not a validation error', async () => {
    const body = await read(await handleMcpRequest(modern('tools/call', { name: 'get_artist', arguments: { slug: 'Not_A_Slug' } })));
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/^No artist on Unstream has the address "Not_A_Slug"\. Get the slug from search_artists/);
  });

  it('lists every registered tool, read-only, and spends nothing doing it', async () => {
    const body = await read(await handleMcpRequest(modern('tools/list')));
    const names = body.result.tools.map((t: { name: string }) => t.name);
    expect(names.sort()).toEqual(TOOLS.map((t) => t.name).sort());
    for (const tool of body.result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.outputSchema.properties.rateLimit).toBeDefined();
    }
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
  });

  it("draws once per call, on the tool's tier, and puts what is left on the result", async () => {
    const body = await read(await handleMcpRequest(modern('tools/call', { name: 'list_platforms', arguments: {} })));
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.rateLimit).toEqual({ remaining: 7, resetSeconds: 42 });
    expect(body.result.structuredContent.platforms.length).toBeGreaterThan(5);
    expect(mocks.consumeRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(rateLimitKey('203.0.113.9', 'test-client'), 'standard');
  });

  it('carries null figures when the limit could not be read (Redis down fails open)', async () => {
    mocks.consumeRateLimit.mockResolvedValue(null);
    const body = await read(await handleMcpRequest(modern('tools/call', { name: 'list_platforms', arguments: {} })));
    expect(body.result.structuredContent.rateLimit).toEqual({ remaining: null, resetSeconds: null });
  });

  it('answers 429 with Retry-After and a sentence when over the limit, and runs nothing', async () => {
    mocks.consumeRateLimit.mockResolvedValue({ limited: true, remaining: 0, resetSeconds: 30, window: 'minute' });
    const res = await handleMcpRequest(modern('tools/call', { name: 'list_platforms', arguments: {} }, 9));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    const body = await read(res);
    expect(body.id).toBe(9);
    expect(body.error.message).toBe('Too many requests to Unstream in the last minute. Try again in 30 seconds.');
    expect(body.error.data).toEqual({ retryAfterSeconds: 30 });
  });

  it('says "tomorrow"-sized waits plainly when the daily quota is spent', async () => {
    mocks.consumeRateLimit.mockResolvedValue({ limited: true, remaining: 0, resetSeconds: 7200, window: 'day' });
    const body = await read(await handleMcpRequest(modern('tools/call', { name: 'list_platforms', arguments: {} })));
    expect(body.error.message).toMatch(/daily limit .* resets in about 2 hours/);
  });

  it('hides a tool whose kill switch is on, and never charges for calling it', async () => {
    mocks.flags = { 'mcpOff:list_platforms': true };
    const list = await read(await handleMcpRequest(modern('tools/list')));
    expect(list.result.tools.map((t: { name: string }) => t.name)).not.toContain('list_platforms');
    expect(list.result.tools.length).toBe(TOOLS.length - 1);

    const call = await read(await handleMcpRequest(modern('tools/call', { name: 'list_platforms', arguments: {} })));
    expect(call.result?.structuredContent).toBeUndefined();
    expect(mocks.consumeRateLimit).not.toHaveBeenCalled();
  });
});

describe('2025-era clients', () => {
  it('get the same server statelessly, as JSON', async () => {
    const init = await handleMcpRequest(legacy({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } },
    }));
    expect(init.status).toBe(200);
    expect(init.headers.get('content-type')).toMatch(/application\/json/);
    const body = await read(init);
    expect(body.result.serverInfo.name).toBe('unstream');
    expect(body.result.instructions).toMatch(/Never guess an artist slug/);

    const call = await handleMcpRequest(legacy(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_platforms', arguments: {} } },
      { 'mcp-protocol-version': '2025-06-18', 'user-agent': 'OldClient/2.1' },
    ));
    const result = (await read(call)).result;
    expect(result.structuredContent.rateLimit.remaining).toBe(7);
    expect(mocks.consumeRateLimit).toHaveBeenCalledWith(expect.stringMatching(/^mcp:[0-9a-f]{32}$/), 'standard');
  });
});

describe('the rate-limit bucket', () => {
  it("names the client from the envelope, else the User-Agent's product, cleaned", () => {
    expect(clientNameOf({ params: { _meta: ENVELOPE } }, 'ignored/1')).toBe('test-client');
    expect(clientNameOf({}, 'Claude-User/1.0 (+https://example.com)')).toBe('claude-user');
    expect(clientNameOf({}, null)).toBe('unknown');
  });

  it('hashes address and client together, so neither appears in the key', () => {
    const key = rateLimitKey('198.51.100.4', 'claude-ai');
    expect(key).toMatch(/^mcp:[0-9a-f]{32}$/);
    expect(key).not.toContain('198.51.100.4');
    expect(rateLimitKey('198.51.100.4', 'chatgpt')).not.toBe(key);
    expect(rateLimitKey('198.51.100.4', 'claude-ai')).toBe(key);
  });
});
