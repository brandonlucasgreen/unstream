import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * MCP first (api/lib/tools/CLAUDE.md): every capability is defined once, in the tool registry,
 * and every function in api/functions/ either backs a registered tool or says why it doesn't.
 *
 * Modelled on endpoint-wrapper-adoption.test.ts. A new function passes only by being named in a
 * tool's `backedBy`, or by carrying `mcp: { exclude: '<reason>' }` or `mcp: { later: '<stage>' }`
 * in its endpoint() options, so nobody adds an endpoint without deciding whether assistants get it.
 */

const { TOOLS } = await import('../../lib/tools/registry');
const { FEATURE_FLAGS } = await import('../feature-flags');

const functionsDir = join(__dirname, '..');
const source = (name: string) => readFileSync(join(functionsDir, name), 'utf8');

// Classic functions export `handler`; the modern-format one exports a default and a config.
const functionFiles = readdirSync(functionsDir)
  .filter((name) => name.endsWith('.ts'))
  .filter((name) => /export const handler = |export default /.test(source(name)));

// The MCP endpoint itself is the adapter the tools are served through, not a capability.
const ADAPTER = 'mcp.ts';

const backed = new Set(TOOLS.flatMap((tool) => tool.backedBy));
const DECLARATION = /\bmcp: \{ (exclude|later): (['"])(.{10,}?)\2 \}/;

describe('every function backs a tool or says why not', () => {
  it('finds the functions', () => {
    expect(functionFiles.length).toBeGreaterThanOrEqual(76);
    expect(functionFiles).toContain(ADAPTER);
  });

  it.each(functionFiles.filter((name) => name !== ADAPTER))('%s', (name) => {
    const isBacking = backed.has(name.replace(/\.ts$/, ''));
    const declaration = source(name).match(DECLARATION);
    if (isBacking) {
      // Both would be two answers to one question.
      expect(declaration, `${name} backs a tool and also says it is excluded`).toBeNull();
    } else {
      expect(declaration, `${name} backs no tool: name it in a tool's backedBy, or add mcp: { exclude: '<reason>' } to its endpoint()`).not.toBeNull();
    }
  });

  it("names only real functions in tools' backedBy", () => {
    for (const name of backed) {
      expect(existsSync(join(functionsDir, `${name}.ts`)), `${name}.ts`).toBe(true);
    }
  });
});

describe('the registry', () => {
  it('has unique verb_noun names', () => {
    const names = TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z]+(_[a-z]+)+$/);
  });

  it('gives every tool a kill switch, and every kill switch a tool', () => {
    const switches = FEATURE_FLAGS.filter((flag) => flag.startsWith('mcpOff:')).map((flag) => flag.slice('mcpOff:'.length));
    expect([...switches].sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
  });

  it('is public in stage 1, and read-only except the two live searches', () => {
    for (const tool of TOOLS) expect(tool.auth, tool.name).toBe('none');
    // A live search saves the artists it finds (ToolAnnotations in define.ts). Anything else that
    // stops being read-only is a decision to make on purpose, not by editing this list.
    const notReadOnly = TOOLS.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name).sort();
    expect(notReadOnly).toEqual(['lookup_artists', 'search_artists']);
  });

  it('puts every tool that reaches outside Unstream on the strict tier', () => {
    // openWorldHint means a live search or a fetch from Spotify/Apple: the expensive kind, which
    // the strict tier (and its daily quota) exists to front.
    for (const tool of TOOLS.filter((t) => t.annotations.openWorldHint)) {
      expect(tool.rateTier, tool.name).toBe('strict');
    }
  });

  it('describes moments, never another server\'s tools', () => {
    // Names of the big assistants' own tools a description might lean on. The instructions and
    // descriptions may only refer to this server's tools.
    for (const tool of TOOLS) {
      expect(tool.description).not.toMatch(/web_search|web_fetch|spotify_|apple_music_/i);
    }
  });
});
