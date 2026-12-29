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
// Scope is scripts/ because that is what scripts/tsconfig.json compiles ("*.ts", "qa/*.ts"), and
// because a bare specifier there is always a package: the directory has no path aliases and no URL
// imports. api/edge imports by URL (deno check covers it) and apps/web imports through the `src`
// alias, so both would need a different parser than this one.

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

// `import x from 'y'`, `export … from 'y'`, and the side-effect form `import 'y'`. Anchored to the
// start of a line so that the word "import" in a comment or a log message is not read as code.
const SPECIFIER =
  /^\s*(?:import|export)\b[^;'"]*\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

/** The installed package a specifier belongs to: '@scope/pkg/sub' and '@scope/pkg' are both '@scope/pkg'. */
function packageName(specifier: string): string {
  const segments = specifier.split('/');
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

function sourcesIn(dir: string): { name: string; source: string }[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => ({
      name: relative(repoRoot, join(dir, entry.name)),
      source: readFileSync(join(dir, entry.name), 'utf8'),
    }));
}

const scripts = [
  ...sourcesIn(join(repoRoot, 'scripts')),
  ...sourcesIn(join(repoRoot, 'scripts', 'qa')),
];

const imports = scripts.flatMap(({ name, source }) =>
  Array.from(source.matchAll(SPECIFIER))
    .map((match) => match[1] ?? match[2])
    .filter(
      (specifier) =>
        !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'),
    )
    .map((specifier) => ({ script: name, package: packageName(specifier) })),
);

describe('scripts/ dependencies', () => {
  it('imports only packages the root package.json declares', () => {
    const undeclared = imports.filter(({ package: name }) => !declared.has(name));

    expect(undeclared.map(({ script, package: name }) => `${script}: ${name}`)).toEqual([]);
  });

  // A parser that silently stopped matching would make the assertion above pass over an empty
  // list, so pin it to imports that are definitely there.
  it('finds the imports it is meant to check', () => {
    expect(imports.map(({ package: name }) => name)).toEqual(
      expect.arrayContaining(['dotenv', 'pg', 'playwright']),
    );
  });
});
