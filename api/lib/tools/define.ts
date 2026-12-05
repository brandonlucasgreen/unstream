// The shape every capability is defined in, once.
//
// A tool is a plain object: its name and description, zod schemas for what it takes and what it
// answers, who may call it, which rate-limit tier a call spends, and a handler that calls the
// existing plain functions in api/functions/ (searchSources, artistPage, releaseDetail, ...).
// It holds no product logic of its own: what an artist page or a search answers is decided where
// the website's endpoint decides it, so the two can't drift.
//
// Today the one consumer is the MCP endpoint (api/functions/mcp.ts). The v1 REST API is the
// next: `rest` records the route that serves the same capability, which is the seam for building
// v1 routes and docs/openapi.yaml from these definitions later. Until then it is documentation.
//
// See api/lib/tools/CLAUDE.md for the rules ("MCP first").

import type * as z from 'zod';

/**
 * Who may call a tool.
 *   'none'   — anyone; stage 1 of the MCP server.
 *   'fan'    — a signed-in fan (stage 2, with OAuth).
 *   'artist' — a signed-in artist acting on their own profile (stage 3).
 * The MCP endpoint registers only the tools the caller's level allows, so a tool a caller can't
 * use is not listed to them at all.
 */
export type ToolAuth = 'none' | 'fan' | 'artist';

/**
 * Which existing Upstash tier one call spends (api/functions/ratelimit.ts). 'strict' for anything
 * that searches live (it carries the 500/day quota that fronts search on the site and in v1);
 * 'standard' for reads of what Unstream already holds. One call is one draw, whatever the tool
 * does inside it.
 */
export type ToolRateTier = 'strict' | 'standard';

/** What a tool's handler is told about the call, beyond its input. */
export interface ToolCall {
  /** The MCP client's self-reported name ('claude-ai', 'chatgpt', ...), or 'unknown'. */
  clientName: string;
}

/**
 * A handler's answer. `ok: false` carries one plain sentence the model can relay to a person
 * ("No artist on Unstream has the address 'x'."), never a stack or an HTTP status.
 */
export type ToolOutcome<Out> = { ok: true; data: Out } | { ok: false; message: string };

/** The hints MCP clients read to decide how carefully to treat a call. */
export interface ToolAnnotations {
  /**
   * True when a call changes nothing. False for the two tools that run a live search
   * (search_artists, lookup_artists): a search saves the artists it finds and warms caches, as
   * every search on the site does, so calling them read-only would let clients that auto-approve
   * read-only tools run them unasked (2026-12-05 review). No stage-1 tool is destructive.
   */
  readOnlyHint: boolean;
  /** True when the call reaches outside Unstream's own data (a live search, Spotify). */
  openWorldHint: boolean;
}

export interface ToolDefinition<In extends z.ZodObject = z.ZodObject, Out extends z.ZodObject = z.ZodObject> {
  /** verb_noun, lowercase: `search_artists`, `get_release`. */
  name: string;
  /** A few words for a person choosing a tool in a client's UI. */
  title: string;
  /** For the model: when to use it, what it returns, and what to do next. */
  description: string;
  input: In;
  output: Out;
  annotations: ToolAnnotations;
  auth: ToolAuth;
  rateTier: ToolRateTier;
  /**
   * The function files in api/functions/ (without `.ts`) whose capability this tool serves.
   * tools-adoption.test.ts reads it: every function file backs a tool or says why it doesn't.
   */
  backedBy: string[];
  /** The v1 route serving the same capability, when there is one. See the header. */
  rest?: { method: 'GET'; path: string };
  // Method syntax on purpose: it lets a list hold tools with different schemas (ToolDefinition[]).
  // The adapter always parses input with the tool's own schema before calling it.
  handler(input: z.infer<In>, call: ToolCall): Promise<ToolOutcome<z.infer<Out>>>;
}

const TOOL_NAME = /^[a-z]+(_[a-z]+)+$/;

/** Declare a tool. Checks only what types can't: the name's shape. */
export function defineTool<In extends z.ZodObject, Out extends z.ZodObject>(
  definition: ToolDefinition<In, Out>,
): ToolDefinition<In, Out> {
  if (!TOOL_NAME.test(definition.name)) {
    throw new Error(`Tool name "${definition.name}" must be verb_noun in lowercase`);
  }
  return definition;
}
