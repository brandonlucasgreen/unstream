# api/lib/tools/ — the tool registry and the MCP server

Read this with the root `CLAUDE.md` ("MCP first") and `api/functions/CLAUDE.md`, whose plain functions every tool calls.

Each capability Unstream offers an assistant is defined here once: a file per tool, `defineTool({ name, title, description, input, output, annotations, auth, rateTier, backedBy, rest?, handler })` (`define.ts`), listed in `registry.ts`. Today the MCP endpoint (`api/functions/mcp.ts`, unstream.stream/mcp) serves them; the v1 REST API is meant to be built from the same definitions later, and `rest` records the v1 route each one matches until then. Plan: the Claude Doc "Unstream MCP server plan". Stage 1, shipped here, is the eleven public, read-only tools; fan tools with sign-in (stage 2) and artist tools (stage 3) come with OAuth.

## Rules

- **No product logic in a tool.** A handler calls an endpoint's exported plain function (`searchSources`, `resolveUrl`, `artistPage`, `releaseDetail`, `artistDirectory`, `suggestArtistNames`, `publicSavedArtists`, `listPlatforms`, `findStoredArtists`, `tipEligibility`) and shapes the answer for a model (`format.ts`). If a tool needs something no plain function answers, add the plain function beside its endpoint, make the endpoint call it, and call it from the tool: the site and the assistant then can't describe an artist differently. `get_artist` and `list_artist_releases` both read `artistPage`, for that reason.
- **`backedBy` names the function files whose capability a tool serves.** `tools-adoption.test.ts` fails on a function in `api/functions/` that backs no tool and carries no `mcp: { exclude: '<reason>' }` or `mcp: { later: '<stage>' }` in its `endpoint()` options. Money (tips checkout, Stripe), account security, admin, API keys, public posting and internal jobs are excluded for good.
- **Names are verb_noun** (`search_artists`, `get_release`). Descriptions say when to use the tool and what to call next, and only ever name this server's tools.
- **Never guess a slug.** Slug inputs are pattern-checked (`slugs.ts`) and a miss answers with a sentence pointing at `search_artists` / `lookup_artists`. The server instructions (`instructions.ts`) say the same to the model.
- **A failure is a sentence.** A handler returns `{ ok: false, message }` with one plain sentence; a throw is caught by the adapter (`mcp-server.ts`), reported to Sentry with the tool and client names, and answered with a generic sentence. Never pass a stack or a status code to the model.
- **Annotations:** `readOnlyHint: true` on every stage-1 tool; `openWorldHint: true` on anything that searches live or fetches from Spotify or Apple, and those spend the `strict` tier (the test checks).
- **Stay well under the function's time limit.** Anything that waits on live sources races a deadline (`deadline.ts`) and answers with what it has: `search_artists` falls back to stored artists after 20 seconds; `lookup_artists` reads at most 50 entries, answers from stored artists first, and searches only `LIVE_SEARCH_LIMIT` (3) of the rest live.
- **Licensing, as in v1:** search results leave out bios and Commons photos (Wikipedia text and most Commons photos are CC BY-SA). `get_artist` includes a bio only when the artist claimed the page and wrote it.

## The endpoint (`api/functions/mcp.ts`)

Netlify's modern function format (`export default`, `config.path = '/mcp'`), on Node, not edge. Stateless: a fresh server per request, built with only the tools the caller's level allows (`toolsFor`) minus any switched off. 2026-07-28 requests (`server/discover` included) go through the SDK's `createMcpHandler`; 2025-era requests through its stateless transport with JSON responses. GET and DELETE answer 405. `@modelcontextprotocol/server` is v2 of the official TypeScript SDK and is pinned exactly; upgrade it on purpose and rerun `mcp.test.ts`.

- **The gate:** the `mcpServer` flag opens the endpoint in production; off, it answers 404. Under `npm run dev` it is always open, so it can be tried without touching the flag store. **Kill switches:** `mcpOff:<tool>` flags, one per tool, read the other way round: on takes that tool off the list. One `HGETALL` reads all of them per request. Adding a tool means adding its kill switch to `FEATURE_FLAGS` (the test checks).
- **Rate limits:** one draw per `tools/call`, on the tool's tier (`strict` for live searches, `standard` for reads), from the same Upstash limiters as the site and v1 (`consumeRateLimit` in `ratelimit.ts`), keyed on a hash of the caller's address and the client's self-reported name (`rateLimitKey`). `tools/list`, `server/discover` and `initialize` draw nothing. Over the limit is an HTTP 429 with `Retry-After` and a sentence; under it, every result carries `rateLimit: { remaining, resetSeconds }` (null when Redis didn't answer: limits fail open). No Netlify `rateLimit` in the config: Netlify would count by Cloudflare's edge address, so everyone behind one edge would share a bucket.
- **Sentry:** each request runs in its own isolation scope tagged `mcp_client` and `mcp_method`, each tool call adds a breadcrumb, and a tool that throws is captured with `mcp_tool`.
- **Cloudflare:** Bot Fight Mode challenges non-browser clients on unstream.stream, so Claude and ChatGPT need a WAF skip rule for `/mcp` (and `/.well-known/*` once OAuth arrives) before they can reach it. That is a dashboard change, not code.

## Trying it locally

`npm run dev -- --functions "$PWD/api/functions"` in a worktree (`api/CLAUDE.md`), then `npx @modelcontextprotocol/inspector` and connect to `http://localhost:8888/mcp` with the Streamable HTTP transport. Tool calls read production data, like everything under `npm run dev`; every stage-1 tool is read-only.
