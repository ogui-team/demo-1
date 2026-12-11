#!/usr/bin/env node
/**
 * audit-import-cycles — the honest cycle count.
 *
 * The repository has two stale cycle figures in circulation: `docs/ENGINE_JOURNEY.md`
 * says "37 cycles" and a 2026-10-23 skott report says 29. Neither is a count of
 * *initialisation-order* cycles. They include:
 *
 *   - `import type` / `export type`, which TypeScript erases and which cannot
 *     produce a runtime `undefined` binding;
 *   - dynamic `import()`, which is a lazy chunk boundary. A dynamic edge cannot
 *     make module A evaluate before module B; it is the opposite of an
 *     init-order cycle.
 *
 * This tool counts only synchronous VALUE edges (imports, re-exports, `require`),
 * then reports strongly connected components. A component larger than one file
 * is a real cycle in the module graph. It is diagnostic, not a gate.
 *
 * (stabilization marathon, S1-T4, 2026-12-11): the last component — a
 * 6-file SCC in 4-runtime closed by a dead `import * as Engine` in
 * EditorEventRouter.ts (imported, never referenced) — is gone. Groups = 0.
 * Treat any future group as a regression to break, preferably by deleting
 * the dead edge that closes the loop before reaching for lazy imports.
 *
 * Usage:
 *   node scripts/audit-import-cycles.mjs
 *   node scripts/audit-import-cycles.mjs --include-dynamic
 *   node scripts/audit-import-cycles.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const ROOTS = ['client/src', 'server/src', 'packages/shared-contracts/src'];
const INCLUDE_DYNAMIC = process.argv.includes('--include-dynamic');
const JSON_OUT = process.argv.includes('--json');

const ALIASES = [
  // Numbered layers are the production spelling.
  [/^@engine\/0-foundation\/(.*)$/, 'client/src/0-foundation/$1'],
  [/^@engine\/1-kernel\/(.*)$/, 'client/src/1-kernel/$1'],
  [/^@engine\/2-systems\/(.*)$/, 'client/src/2-systems/$1'],
  [/^@engine\/3-network\/(.*)$/, 'client/src/3-network/$1'],
  [/^@engine\/4-runtime\/(.*)$/, 'client/src/4-runtime/$1'],
  // Legacy/readability aliases still used by tests and a few older files.
  [/^@engine\/gameplay\/(.*)$/, 'client/src/2-systems/gameplay/$1'],
  [/^@engine\/render\/(.*)$/, 'client/src/2-systems/render/$1'],
  [/^@engine\/camera\/(.*)$/, 'client/src/2-systems/camera/$1'],
  [/^@engine\/core\/(.*)$/, 'client/src/1-kernel/core/$1'],
  [/^@engine\/foundation\/(.*)$/, 'client/src/0-foundation/foundation/$1'],
  [/^@engine\/network\/(.*)$/, 'client/src/3-network/network/$1'],
  [/^@engine\/runtime\/(.*)$/, 'client/src/4-runtime/runtime/$1'],
  [/^@engine\/ui\/(.*)$/, 'client/src/4-runtime/ui/$1'],
  [/^@engine\/diagnostics\/(.*)$/, 'client/src/4-runtime/diagnostics/$1'],
  [/^@engine\/(.*)$/, 'client/src/$1'],
  [/^@shared\/contracts$/, 'packages/shared-contracts/src/index.ts'],
  [/^@shared\/contracts\/(.*)$/, 'packages/shared-contracts/src/$1'],
];

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(p, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(path.relative(ROOT, p).replace(/\\/g, '/'));
    }
  }
  return out;
}

function tryFile(p) {
  for (const candidate of [p + '.ts', p + '.tsx', path.join(p, 'index.ts'), p]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(ROOT, candidate).replace(/\\/g, '/');
    }
  }
  return null;
}

function resolveFrom(from, spec) {
  if (spec.startsWith('.')) return tryFile(path.resolve(path.dirname(from), spec));
  for (const [pattern, target] of ALIASES) {
    const match = spec.match(pattern);
    if (match) {
      let resolved = target;
      for (let i = 1; i < match.length; i += 1) resolved = resolved.replace(`$${i}`, match[i]);
      return tryFile(path.resolve(ROOT, resolved));
    }
  }
  return null;
}

function layerOf(file) {
  if (file.startsWith('client/src/')) return file.split('/').slice(0, 3).join('/');
  if (file.startsWith('server/src/')) return 'server/src';
  if (file.startsWith('packages/')) return 'packages';
  return 'other';
}

function valueEdges(file) {
  const text = fs.readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = new Map();

  const add = (spec, binding) => {
    const target = resolveFrom(file, spec);
    if (!target) return;
    const bindings = out.get(target) ?? [];
    if (!bindings.includes(binding)) bindings.push(binding);
    out.set(target, bindings);
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = [];
      let isValue = true;
      if (clause) {
        if (clause.isTypeOnly) isValue = false;
        if (clause.name) bindings.push(clause.name.text);
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            bindings.push(`*:${clause.namedBindings.name.text}`);
          } else {
            const valueSpecs = clause.namedBindings.elements.filter((element) => !element.isTypeOnly);
            const typeSpecs = clause.namedBindings.elements.filter((element) => element.isTypeOnly);
            bindings.push(...valueSpecs.map((element) => element.name.text));
            if (valueSpecs.length === 0 && typeSpecs.length > 0) isValue = false;
          }
        }
      } else {
        bindings.push('side-effect');
      }
      if (isValue) add(node.moduleSpecifier.text, bindings.join(',') || 'side-effect');
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      let isValue = !node.isTypeOnly;
      const bindings = [];
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        const valueSpecs = node.exportClause.elements.filter((element) => !element.isTypeOnly);
        const typeSpecs = node.exportClause.elements.filter((element) => element.isTypeOnly);
        bindings.push(...valueSpecs.map((element) => `export:${element.name.text}`));
        if (valueSpecs.length === 0 && typeSpecs.length > 0) isValue = false;
      } else if (!node.exportClause) {
        bindings.push('export:*');
      }
      if (isValue) add(node.moduleSpecifier.text, bindings.join(',') || 'export');
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const arg = node.arguments[0];
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isImport || isRequire) && ts.isStringLiteral(arg)) {
        if (!isImport || INCLUDE_DYNAMIC) add(arg.text, isImport ? 'dynamic-import' : 'require');
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return out;
}

function stronglyConnected(graph) {
  let index = 0;
  const indices = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];

  function connect(v) {
    indices.set(v, index);
    low.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v)?.keys() ?? []) {
      if (!graph.has(w)) continue;
      if (!indices.has(w)) {
        connect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const component = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      components.push(component);
    }
  }

  for (const v of graph.keys()) if (!indices.has(v)) connect(v);
  return components
    .filter((component) => component.length > 1 || (graph.get(component[0])?.has(component[0]) ?? false))
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

const files = ROOTS.flatMap((root) => walk(root, []));
const graph = new Map();
for (const file of files) graph.set(file, valueEdges(file));

const edgeCount = [...graph.values()].reduce((sum, targets) => sum + targets.size, 0);
const groups = stronglyConnected(graph);

if (JSON_OUT) {
  console.log(
    JSON.stringify(
      {
        files: files.length,
        valueEdges: edgeCount,
        includeDynamic: INCLUDE_DYNAMIC,
        groups: groups.map((members) => {
          const set = new Set(members);
          return {
            size: members.length,
            layers: [...new Set(members.map(layerOf))].sort(),
            members: [...members].sort(),
            internalEdges: members
              .flatMap((from) =>
                [...(graph.get(from)?.entries() ?? [])]
                  .filter(([to]) => set.has(to))
                  .map(([to, bindings]) => ({ from, to, bindings })),
              )
              .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
          };
        }),
      },
      null,
      2,
    ),
  );
} else {
  console.log(
    `files=${files.length} value-edges=${edgeCount} dynamic=${INCLUDE_DYNAMIC ? 'included' : 'excluded'}`,
  );
  console.log(`value-cycle groups=${groups.length}`);
  for (const [i, members] of groups.entries()) {
    const set = new Set(members);
    const layers = [...new Set(members.map(layerOf))].sort();
    console.log(`\n=== group ${i + 1}: ${members.length} file(s) — ${layers.join(', ')} ===`);
    for (const from of [...members].sort()) {
      console.log(from);
      for (const [to, bindings] of [...(graph.get(from)?.entries() ?? [])].filter(([target]) =>
        set.has(target),
      )) {
        console.log(`   -> ${to}  [${bindings.join(', ')}]`);
      }
    }
  }
}
