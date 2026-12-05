// The registry as an MCP server. One is built per HTTP request (api/functions/mcp.ts) and holds
// nothing between requests: the endpoint is stateless, so any instance can answer any request.

import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { Sentry } from '../sentry';
import { toolsFor } from './registry';
import { SERVER_INSTRUCTIONS } from './instructions';
import type { ToolAuth, ToolDefinition } from './define';
import type { RateLimitVerdict } from '../../functions/ratelimit';

export const SERVER_INFO = {
  name: 'unstream',
  title: 'Unstream',
  version: '1.0.0',
  websiteUrl: 'https://unstream.stream',
};

/** What one request knows that the tools need. */
export interface McpRequestScope {
  /** The caller's level; stage 1 is always 'none'. */
  level: ToolAuth;
  clientName: string;
  /** Tools whose kill switch is on: neither listed nor callable. */
  switchedOff: ReadonlySet<string>;
  /**
   * The draw this request made on its tier, made before the server was built (mcp.ts), so a
   * refusal could be an HTTP 429. Null when no draw was made (not a tool call) or Redis didn't answer.
   */
  rateLimit: RateLimitVerdict | null;
}

/** Added to every tool's result, so a client can pace itself. Null when the limit couldn't be read. */
export const rateLimitSchema = z.object({
  remaining: z.number().nullable().describe('Calls left in the current window'),
  resetSeconds: z.number().nullable().describe('Seconds until the window resets'),
});

/** The tools this request may see. */
export function availableTools(scope: Pick<McpRequestScope, 'level' | 'switchedOff'>): ToolDefinition[] {
  return toolsFor(scope.level).filter((tool) => !scope.switchedOff.has(tool.name));
}

export function buildMcpServer(scope: McpRequestScope): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions: SERVER_INSTRUCTIONS,
    // The tool list never changes during a request, and a stateless server has no stream to announce on.
    capabilities: { tools: { listChanged: false } },
  });

  for (const tool of availableTools(scope)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output.extend({ rateLimit: rateLimitSchema }),
        annotations: {
          title: tool.title,
          readOnlyHint: tool.annotations.readOnlyHint,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: tool.annotations.openWorldHint,
        },
      },
      // The SDK has parsed the arguments with tool.input before this runs.
      (args: unknown) => runTool(tool, args, scope),
    );
  }
  return server;
}

/** One call, answered as an MCP tool result. A failure is a result the model can read, never a throw. */
export async function runTool(tool: ToolDefinition, args: unknown, scope: McpRequestScope): Promise<CallToolResult> {
  Sentry.addBreadcrumb({
    category: 'mcp',
    message: `tool ${tool.name}`,
    data: { tool: tool.name, client: scope.clientName },
  });
  const rateLimit = {
    remaining: scope.rateLimit?.remaining ?? null,
    resetSeconds: scope.rateLimit?.resetSeconds ?? null,
  };

  let outcome;
  try {
    outcome = await tool.handler(args as never, { clientName: scope.clientName });
  } catch (error) {
    Sentry.captureException(error, { tags: { mcp_tool: tool.name, mcp_client: scope.clientName } });
    outcome = { ok: false as const, message: 'Something went wrong on Unstream\'s side. Try again in a moment.' };
  }

  if (!outcome.ok) {
    return {
      isError: true,
      content: [{ type: 'text', text: outcome.message }],
    };
  }
  const structured = { ...outcome.data, rateLimit };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}
