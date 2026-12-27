// The addresses Claude's custom connectors call from.
//
// Why the backend needs them: Claude on the web, desktop and mobile calls /mcp from Anthropic's
// servers, not from the person's device, so many people arrive from one address. Counted like one
// visitor, a few of them would use up everyone's rate limit. The MCP endpoint gives these addresses
// a larger allowance (mcpTier, api/functions/ratelimit.ts). Claude Code calls from the person's
// own machine and is counted like any visitor.
//
// The list is the ranges given for "Connectors" at
// https://platform.claude.com/docs/en/api/ip-addresses, copied on 2026-12-27. All Anthropic
// customers share them, so an address here says "came through Anthropic", never who: it may set an
// allowance, and must never grant access. If Anthropic adds a range this list lacks, Claude users
// arriving through it fall back to one visitor's allowance; the fix is to add the range here.

import { inIpv4Ranges, ipv4ToNumber, parseIpv4Ranges } from './ip-ranges';

const CONNECTOR_RANGES = parseIpv4Ranges(['160.79.104.0/21', '153.61.216.0/21']);

/** Is this one of the addresses Claude's connectors call from? */
export function isClaudeConnectorAddress(address: string): boolean {
  const v4 = ipv4ToNumber(address);
  return v4 !== null && inIpv4Ranges(v4, CONNECTOR_RANGES);
}
