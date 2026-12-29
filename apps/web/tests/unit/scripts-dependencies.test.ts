// Every package a script imports must be declared in the root package.json.
//
// Nine files in scripts/ imported 'dotenv' while nothing declared it. It existed only as a hoisted
// transitive dependency of @sentry/bundler-plugin-core, so bumping @sentry/vite-plugin from 5.2.0
// to 11.29.0 (#902) — which moved its internals to @sentry/bundler-plugins and dropped dotenv —
// took it out of node_modules and `npm run typecheck:scripts` failed with TS2307 in all nine.
//
// `tsc` cannot catch this by itself. It resolves a hoisted package exactly like a declared one, so
// the import compiles indefinitely and breaks only when something upstream changes the hoisting.
// Comparing the import against the manifest is the only check that can tell the two apart, and it
// names the offending script, which TS2307 does not.
//
// Scope is everything under scripts/, recursively, because a bare specifier there is always a
// package: the directory has no path aliases and no URL imports. api/edge imports by URL (deno
// check covers it) and apps/web imports through the `src` alias, so both would need a different
// parser than this. Recursing rather than listing directories means a new subdirectory is checked
// the day it is added — scripts/qa/ arrived after scripts/ did — including one that
// scripts/tsconfig.json's "*.ts" glob would miss.

import { readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

// A script runs from the repo root, so its imports resolve against the root manifest. Node's own
// modules need no declaration.
const declared = new Set([
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.devDependencies ?? {}),
  ...builtinModules,
]);

// The statement forms: `import x from 'y'`, `export … from 'y'`, and the side-effect `import 'y'`.
// Anchored to the start of a line so the word "import" in prose is not read as code. `[^;'"]`
// rather than `.` so that a multi-line `import {\n a,\n} from 'y'` still matches.
const STATEMENT_SPECIFIER =
  /^\s*(?:import|export)\b[^;'"]*\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

// The call forms, `import('y')` and `require('y')`. They appear mid-expression, so they cannot be
// anchored, which means a comment quoting `import('pkg')` would be reported as an import. That is
// the safe direction: it fails loudly and the comment gets reworded, where a missed import is the
// silent failure this whole file exists to prevent.
const CALL_SPECIFIER = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g;

/** The installed package a specifier belongs to: '@scope/pkg/sub' and '@scope/pkg' are both '@scope/pkg'. */
function packageName(specifier: string): string {
  const segments = specifier.split('/');
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

/** The bare package specifiers a source file imports, in the order they appear. */
function specifiersIn(source: string): string[] {
  return [...source.matchAll(STATEMENT_SPECIFIER), ...source.matchAll(CALL_SPECIFIER)]
    .map((match) => match[1] ?? match[2])
    .filter(
      (specifier) =>
        !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'),
    );
}

function sourcesIn(dir: string): { name: string; source: string }[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({
      name: relative(repoRoot, join(dir, file)),
      source: readFileSync(join(dir, file), 'utf8'),
    }));
}

const scripts = sourcesIn(join(repoRoot, 'scripts'));

const imports = scripts.flatMap(({ name, source }) =>
  specifiersIn(source).map((specifier) => ({ script: name, package: packageName(specifier) })),
);

describe('scripts/ dependencies', () => {
  it('imports only packages the root package.json declares', () => {
    const undeclared = imports.filter(({ package: name }) => !declared.has(name));

    expect(undeclared.map(({ script, package: name }) => `${script}: ${name}`)).toEqual([]);
  });

  // The parser is the part that can fail silently, so assert its behaviour on a literal sample
  // instead of trusting whatever scripts/ happens to import today: both the multi-line form and
  // the call forms are easy to miss, and a miss here reads as "nothing to report".
  it('reads every import form, and ignores relative and built-in specifiers', () => {
    const sample = `
      import { a, b } from 'single-line';
      import {
        c,
        d,
      } from 'multi-line';
      import 'side-effect';
      export { e } from 're-export';
      const f = await import('dynamic');
      const g = require('required');
      import { h } from './relative';
      import { readFileSync } from 'node:fs';
    `;

    expect(specifiersIn(sample)).toEqual([
      'single-line',
      'multi-line',
      'side-effect',
      're-export',
      'dynamic',
      'required',
    ]);
  });

  // A parser that stopped matching would make the assertion above pass over an empty list, so pin
  // it to imports that are definitely present. 'playwright' arrives through the multi-line import
  // in scripts/qa/a11y-pass.ts, which is also what proves the recursion reaches that subdirectory.
  it('finds the imports it is meant to check', () => {
    expect(imports.map(({ package: name }) => name)).toEqual(
      expect.arrayContaining(['dotenv', 'pg', 'playwright']),
    );
  });
});
