/**
 * scripts/v8-jit/register-ts.cjs
 *
 * A minimal `require` hook that lets plain Node load the engine's TypeScript,
 * so a JIT harness can import real production modules without a bundler.
 *
 * WHY THIS EXISTS AT ALL
 * ---------------------
 * The V8 flags that matter here — `--trace-opt`, `--trace-deopt`,
 * `--allow-natives-syntax` — only take effect at **process start**. There is no
 * API to turn them on afterwards. So the harness cannot run inside vitest, and
 * cannot be bundled: both control their own process and its flags.
 *
 * That leaves "run Node directly against the TypeScript sources", which needs
 * three things this file provides:
 *
 *   1. `Module._extensions['.ts']` — transpile on require.
 *   2. A resolver for the `@engine/<layer>/…` and `@shared/contracts` aliases,
 *      which webpack and tsconfig normally supply.
 *   3. `import.meta`/`import()` avoidance, so output is CommonJS.
 *
 * WHY NOT `ts-node` OR `tsx`
 * --------------------------
 * `ts-node` is already a devDependency and would do all of this. It is not used
 * because its own startup work (reading and reconciling a tsconfig, building a
 * full program) contributes a few hundred milliseconds of its own JIT activity,
 * and this script's job is to produce a *clean* deopt trace where every line
 * belongs to the engine. `ts-node`'s type-check mode also rewrites the emitted
 * helper names, which would show up as anonymous functions in the trace and make
 * attribution guesswork. Transpiling with the compiler API and no program means
 * the only functions in the trace are ours.
 *
 * SCOPE
 * -----
 * Transpile-only, `transpileModule`, CommonJS output. No type checking — `npm run
 * type-check` is the authority for that, and doing it twice in one measurement
 * run is pure cost. Type errors here surface as runtime failures, which is
 * acceptable for a harness.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const ts = require('typescript');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const CLIENT_SRC = path.join(ROOT_DIR, 'client', 'src');
const CONTRACTS_SRC = path.join(ROOT_DIR, 'packages', 'shared-contracts', 'src');

/** Layers the webpack/tsconfig aliases point at, in declaration order. */
const ENGINE_LAYERS = ['0-foundation', '1-kernel', '2-systems', '3-network', '4-runtime'];

/**
 * Alias prefixes that resolve to a file we can transpile.
 *
 * `@engine/x` is a directory in the browser build but a *file* on disk
 * (`index.ts`), so both have to be tried.
 */
const ALIAS_ROOTS = [
  { prefix: '@engine/', roots: ENGINE_LAYERS.map((layer) => path.join(CLIENT_SRC, layer)) },
  { prefix: '@engine/', roots: [CLIENT_SRC] },
  { prefix: '@shared/contracts/', roots: [CONTRACTS_SRC] },
  { prefix: '@shared/contracts', roots: [CONTRACTS_SRC] },
];

const RESOLVE_EXTENSIONS = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.js', '.json'];

/** Load order for the transpiler: a single shared instance, created once. */
const transpilerOptions = {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    esModuleInterop: true,
    inlineSourceMap: false,
    inlineSources: false,
    removeComments: false,
    // Not enabling `useDefineForClassFields`: ES2022 class-field semantics
    // change the shape of a transpiled class (fields become own properties
    // defined in the constructor), which alters the hidden-class transitions the
    // trace is meant to observe. ES2020 target keeps the emitted shape the same
    // as the browser build, so the trace describes the shipping code.
    useDefineForClassFields: false,
  },
  fileNames: [],
};

const sourceCache = new Map();

function transpile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const cached = sourceCache.get(filePath);
  if (cached && cached.source === source) {
    return cached.output;
  }
  const output = ts.transpileModule(source, {
    ...transpilerOptions,
    fileNames: [filePath],
  }).outputText;
  sourceCache.set(filePath, { source, output });
  return output;
}

Module._extensions['.ts'] = function compileTypeScript(module, filePath) {
  module._compile(transpile(filePath), filePath);
};

Module._extensions['.tsx'] = Module._extensions['.ts'];

function firstExisting(candidate) {
  // `''` first: an exact path is already a file, and on Windows `fs.statSync`
  // would throw for a directory that merely looks like a module specifier.
  for (const extension of RESOLVE_EXTENSIONS) {
    const full = candidate + extension;
    try {
      if (fs.statSync(full).isFile()) {
        return full;
      }
    } catch {
      // Not a file. Try the next extension.
    }
  }
  return null;
}

/**
 * Resolve one alias prefix to an on-disk file.
 *
 * @returns the resolved absolute path, or null.
 */
function resolveAlias(request) {
  for (const { prefix, roots } of ALIAS_ROOTS) {
    if (!request.startsWith(prefix)) {
      continue;
    }
    const rest = request.slice(prefix.length);
    for (const root of roots) {
      const resolved = firstExisting(path.join(root, rest));
      if (resolved) {
        return resolved;
      }
    }
  }
  return null;
}

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveWithEngineAliases(request, ...rest) {
  const aliased = resolveAlias(request);
  if (aliased) {
    return aliased;
  }
  return originalResolve.call(this, request, ...rest);
};

/**
 * A minimal `Engine.time.now()` stand-in.
 *
 * `SimulationKernel.recordFrameToBite` calls the ambient `Engine` global with no
 * import — in the browser that comes from a bootstrap script, and in vitest from
 * `test/setup/engine-globals.ts`. A harness running outside both has to provide
 * it, or the kernel throws before the measured loop starts and the trace is
 * useless. It is set on `globalThis` rather than imported precisely so the
 * harness measures the kernel's own code and not a shim's.
 */
if (typeof globalThis.Engine === 'undefined') {
  let fakeNow = 0;
  globalThis.Engine = {
    get time() {
      return {
        now() {
          // Monotonic and deterministic: a real clock here would make the state
          // hash vary between runs, and the determinism trace compares it.
          fakeNow += 1;
          return fakeNow;
        },
      };
    },
    random: {
      next: () => 0.5,
    },
  };
}

module.exports = { ROOT_DIR, CLIENT_SRC, CONTRACTS_SRC, resolveAlias, transpile };