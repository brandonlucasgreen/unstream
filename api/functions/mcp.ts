// The MCP endpoint: unstream.stream/mcp. Stage 1, public tools only, no sign-in.
//
// Remote and stateless (MCP 2026-07-28, Streamable HTTP): every POST is answered by a fresh
// server built from the tool registry (api/lib/tools/), with a JSON body, and nothing is kept
// between requests. 2025-era clients are served by the SDK's stateless fallback from the same
// registry, over the SDK's stateless transport with JSON responses. GET and DELETE (2025 session
// streams) are refused with 405.
//
// The one function in this folder in Netlify's modern format (a default export taking a
// Request), because `config.path` lets it own /mcp without a redirect. So it is not on
// `endpoint()`, which speaks the older event shape; it does by hand only what that wrapper would
// (CORS, 405, the rate limit, the JSON parse), and endpoint-wrapper-adoption.test.ts skips it
// because it exports no `handler`. It is still wrapped in withSentry.
//
// Order of work, cheapest refusal first:
//   1. preflight, and 405 for anything but POST
//   2. the body: JSON, one message, under the size cap. None of this touches Redis.
//   3. one rate-limit draw for every request, by the caller's address: a tools/call on its tool's
//      tier, everything else (initialize, tools/list, discover, notifications) on 'lenient'. Over
//      the limit is an HTTP 429 with Retry-After and a sentence, before any other work.
//   4. the `mcpServer` flag (one HGETALL, which also brings the per-tool kill switches); off means
//      404, except on a localhost dev server
//   5. the SDK answers, and every tool result carries what is left of the budget
//
// Why the address alone (2026-12-05 review): keying on the client's name too gave a fresh bucket to
// anyone who changed the name they report, which is free, so the limit could be skipped entirely.
// By address, MCP shares the budget the site and the anonymous v1 API already draw on. The exception
// is Claude on the web, desktop and mobile, which calls from Anthropic's servers with many people
// behind each address: those addresses have a larger allowance of their own (mcpTier). Which address
// that is never comes from a header the caller chose — on Netlify it is Netlify's own record of the
// connection, or Cloudflare's cf-connecting-ip when Cloudflare is who connected (getClientIp), so a
// request cannot claim Claude's allowance by naming an Anthropic address.
//
// Why no Netlify `rateLimit` in the config below: Netlify would count by the address that
// connects to it, and behind Cloudflare that is Cloudflare's edge, so one bucket would be shared
// by everyone reaching a given edge. getClientIp reads the visitor's own address safely.

import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  CLIENT_INFO_META_KEY,
} from '@modelcontextprotocol/server';
import { Sentry, withSentry } from '../lib/sentry';
import { buildMcpServer, type McpRequestScope } from '../lib/tools/mcp-server';
import type { ToolRateTier } from '../lib/tools/define';
import { findTool } from '../lib/tools/registry';
import { getFeatureFlags, isFeatureFlag } from './feature-flags';
import { consumeRateLimit, getClientIp, isClaudeTier, mcpTier, type ClaudeTier, type RateLimitTier, type RateLimitVerdict } from './ratelimit';
import { buildPublicCorsHeaders } from './middleware';

export const config = {
  path: '/mcp',
  // GET and DELETE are listed only so they reach this function and get a 405. Left out, Netlify
  // would hand them to the SPA's catch-all, which answers 200 with the app's HTML.
  method: ['POST', 'GET', 'DELETE', 'OPTIONS'],
};

/** A request body larger than this is refused unread. Tool inputs are a few kilobytes at most. */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * Anyone may call the public tools from any origin (browser-based clients such as MCP Inspector
 * included): nothing here reads a cookie or a token. Stage 2 adds sign-in, and a signed-in
 * endpoint never answers `*` (api/functions/CLAUDE.md, CORS), so this changes with it.
 */
const { 'Content-Type': _jsonType, ...PUBLIC_CORS } = buildPublicCorsHeaders();
const CORS_HEADERS: Record<string, string> = {
  ...PUBLIC_CORS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Retry-After',
};

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...headers },
  });
}

function rpcError(status: number, id: unknown, code: number, message: string, headers: Record<string, string> = {}, data?: unknown): Response {
  return json(status, { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }, headers);
}

interface RpcMessage {
  id?: unknown;
  method?: unknown;
  params?: { name?: unknown; _meta?: Record<string, unknown> };
}

/**
 * The client's self-reported name: the 2026-07-28 envelope's clientInfo when it sends one, else
 * the product in its User-Agent. A Sentry tag only: anyone can send any name, so it decides nothing.
 */
export function clientNameOf(message: RpcMessage, userAgent: string | null): string {
  const info = message.params?._meta?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined;
  const raw = typeof info?.name === 'string' && info.name ? info.name : (userAgent ?? '').split(/[/\s]/)[0];
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40);
  return cleaned || 'unknown';
}

/**
 * The tier one request draws on: a call to a known tool spends that tool's tier; everything else,
 * an unknown tool included, spends 'lenient', so a flood of cheap requests is limited too.
 */
export function tierFor(message: RpcMessage): ToolRateTier | 'lenient' {
  if (message.method === 'tools/call' && typeof message.params?.name === 'string') {
    const tool = findTool(message.params.name);
    if (tool) return tool.rateTier;
  }
  return 'lenient';
}

/**
 * True only on a dev server on this machine, where `URL` is localhost. There the endpoint opens
 * without the flag. Anywhere else, `URL` missing or odd included, the flag decides.
 */
export function isLocalDevServer(url: string | undefined = process.env.URL): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** The sentence a 429 carries. */
function limitSentence(verdict: RateLimitVerdict): string {
  return verdict.window === 'day'
    ? `Unstream's daily limit for searches from this connection is used up. It resets in about ${Math.ceil(verdict.resetSeconds / 3600)} hours.`
    : `Too many requests to Unstream in the last minute. Try again in ${verdict.resetSeconds} seconds.`;
}

let reportedClaudeTierDraw = false;

/**
 * The first request to draw one of Claude's tiers tells Sentry, once per container: the receipt
 * that an Anthropic address really reaches this decision through Cloudflare → Netlify, which
 * nothing else can confirm from the headers (its unit tests exercise the non-Netlify branch).
 * Without it, the ranges never matching would just look like ordinary traffic — Claude users
 * served from the one shared small bucket until someone reads up on their 429s.
 */
function reportClaudeTierDraw(tier: RateLimitTier | ClaudeTier): void {
  if (!isClaudeTier(tier) || reportedClaudeTierDraw) return;
  reportedClaudeTierDraw = true;
  Sentry.captureMessage("an MCP request drew one of Claude's connector tiers", { level: 'info', tags: { mcp_tier: tier } });
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== 'POST') {
    return json(405, { error: 'Method not allowed. This MCP endpoint is stateless: POST JSON-RPC to it.' }, { Allow: 'POST, OPTIONS' });
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return rpcError(415, null, -32700, 'Send the request as application/json.');
  }
  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (declaredLength > MAX_BODY_BYTES) return rpcError(413, null, -32600, 'The request body is too large.');
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return rpcError(413, null, -32600, 'The request body is too large.');

  let message: RpcMessage;
  try {
    message = JSON.parse(text) as RpcMessage;
  } catch {
    return rpcError(400, null, -32700, 'The request body is not valid JSON.');
  }
  // JSON-RPC batches left the protocol in 2025-06-18, and a batch would let one request draw on
  // the limit once for many tool calls.
  if (message === null || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(400, null, -32600, 'Send one JSON-RPC message per request; batches are not supported.');
  }

  // One draw per request, by address, before any other work (see the header).
  const ip = getClientIp(Object.fromEntries(request.headers));
  const tier = mcpTier(tierFor(message), ip);
  reportClaudeTierDraw(tier);
  const rateLimit = await consumeRateLimit(ip, tier);
  if (rateLimit?.limited) {
    return rpcError(429, message.id, -32000, limitSentence(rateLimit), { 'Retry-After': String(rateLimit.resetSeconds) }, {
      retryAfterSeconds: rateLimit.resetSeconds,
    });
  }

  const flags = await getFeatureFlags();
  if (!flags.mcpServer && !isLocalDevServer()) return json(404, { error: 'Not found' });
  const switchedOff = new Set(
    Object.entries(flags)
      .filter(([name, on]) => on && name.startsWith('mcpOff:') && isFeatureFlag(name))
      .map(([name]) => name.slice('mcpOff:'.length)),
  );

  const clientName = clientNameOf(message, request.headers.get('user-agent'));
  const level = 'none' as const;

  return Sentry.withIsolationScope(async (sentryScope) => {
    sentryScope.setTag('mcp_client', clientName);
    if (typeof message.method === 'string') sentryScope.setTag('mcp_method', message.method);
    // Which allowance this request drew, so any event a real Claude connector request produces
    // carries the tier its address really got.
    sentryScope.setTag('mcp_tier', tier);

    const scope: McpRequestScope = { level, clientName, switchedOff, rateLimit };
    const answer = (await isLegacyRequest(request, message))
      ? await answerLegacy(request, message, scope)
      : await answerModern(request, message, scope);
    const headers = new Headers(answer.headers);
    for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
    return new Response(answer.body, { status: answer.status, statusText: answer.statusText, headers });
  });
}

/** A 2026-07-28 request: the per-request handler, which also answers server/discover. */
async function answerModern(request: Request, message: RpcMessage, scope: McpRequestScope): Promise<Response> {
  const handler = createMcpHandler(() => buildMcpServer(scope), {
    // 2025-era requests never reach this handler (see answerLegacy).
    legacy: 'reject',
    // 'auto' answers with one JSON body unless a handler sends a message before its result, and
    // none does, so every answer here is JSON. 'json' would say the same and log a warning on
    // every request.
    responseMode: 'auto',
    maxRequestBodySize: MAX_BODY_BYTES,
    onerror: (error) => Sentry.captureException(error, { tags: { context: 'mcp.handler' } }),
  });
  try {
    return await handler.fetch(request, { parsedBody: message });
  } finally {
    await handler.close();
  }
}

/**
 * A 2025-era request (initialize, then calls with no per-request envelope). Served statelessly,
 * by a fresh server over the SDK's own transport, as createMcpHandler's built-in fallback would,
 * except that this answers with a JSON body where the fallback answers with a one-event SSE stream.
 */
async function answerLegacy(request: Request, message: RpcMessage, scope: McpRequestScope): Promise<Response> {
  const server = buildMcpServer(scope);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, { parsedBody: message });
  } finally {
    await server.close();
  }
}

export default withSentry(handleMcpRequest);
