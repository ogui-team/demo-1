// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The unwired-primitive manifest must stay true.
 *
 * WHY THIS TEST EXISTS
 * -------------------
 * `docs/UNWIRED_PRIMITIVES.md` lists four modules that are fully tested and called
 * by nothing. That is a decision on the record rather than an accident, and this
 * is what keeps it a decision rather than a drift.
 *
 * Two failure modes, both silent:
 *
 *  1. **Someone wires one up and forgets the manifest.** The module stops being
 *     speculative and starts being load-bearing, while the document still says it
 *     has no consumer. The next reader either re-investigates settled ground or,
 *     worse, deletes a module that is now on the frame path.
 *
 *  2. **Someone edits a module and the manifest's claims go stale.** "Needs a
 *     WebGPU device" stops being true the day a device appears.
 *
 * So this asserts three things:
 *
 *   a. every export the manifest names still exists — the manifest cannot drift
 *      away from the code without this going red;
 *   b. **no production file imports these modules** — the tripwire. The first
 *      genuine consumer fails here, which is the moment to update the document;
 *   c. the capability claims still hold — zero WebGPU, zero `Atomics.` outside
 *      `CacheLine.ts` — so the *reasons* on the record stay accurate.
 *
 * Assertion (b) is the one that earns its keep. Without it, "unwired" is a
 * statement that decays silently; with it, it is a check.
 *
 * WHY (b) IS SCOPED THE WAY IT IS
 * -------------------------------
 * Imports of these modules from `test/**` are allowed, and so are imports from
 * inside `0-foundation` itself — the manifest file lives beside them and the
 * modules cross-reference each other. Everything else counts as a consumer.
 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const MANIFEST_PATH = path.join(REPO_ROOT, 'docs', 'UNWIRED_PRIMITIVES.md')
const SOURCE_ROOTS = [
  path.join(REPO_ROOT, 'client', 'src'),
  path.join(REPO_ROOT, 'server', 'src'),
  path.join(REPO_ROOT, 'packages'),
]

/**
 * Modules with NO production consumer at all.
 *
 * Importing any of these from production code fails the tripwire test below.
 */
const UNWIRED_SPECIFIERS = [
  '@engine/0-foundation/foundation/gpu/StagingRingBuffer',
  '@engine/0-foundation/foundation/gpu/IndirectDrawPlan',
  '@engine/0-foundation/foundation/gpu/GpuCullingWGSL',
  '@engine/0-foundation/foundation/gpu/FrustumCuller',
]

/**
 * A module that IS partially wired, and the exports of it that are not.
 *
 * `CacheLine.ts` has one real production consumer —
 * `FrameMemoryArena.ts:49` imports `CACHE_LINE_BYTES` for `allocCacheLine()`. The
 * manifest originally listed the whole module as unwired and the tripwire caught
 * the discrepancy on its first run, which was a mistake in the document.
 *
 * So the module cannot be listed wholesale, and the dead half still needs a
 * tripwire. It is tracked by EXPORT NAME instead, which is finer-grained: a
 * second import of `CACHE_LINE_BYTES` is fine, a first import of `CacheLineRegion`
 * is the event the manifest is waiting for.
 */
const PARTIALLY_WIRED = {
  specifier: '@engine/0-foundation/foundation/CacheLine',
  liveExports: ['CACHE_LINE_BYTES'],
  deadExports: [
    'CacheLineRegion',
    'CacheLineLayoutBuilder',
    'describeCacheLineLayout',
    'findFalseSharingPairs',
  ],
}

/**
 * Import specifiers that point at any module this manifest covers.
 *
 * Used for the tripwire's relative-path matching, where the specifier is a file
 * path rather than an alias and so cannot be compared against the alias list.
 */
const UNWIRED_FILE_SUFFIXES = [
  ...UNWIRED_SPECIFIERS.map((specifier) => specifier.replace('@engine/', '')),
  PARTIALLY_WIRED.specifier.replace('@engine/', ''),
]

/**
 * Files the manifest's own reasons refer to, which must not trip its claims.
 *
 * These are the primitives module's own files — they DOCUMENT the API they
 * cannot use, so `mapAsync(` in `StagingRingBuffer.ts` is the reason for the
 * claim, not a counterexample to it.
 *
 * BOTH DIRECTORIES ARE LISTED, AND THAT IS A FINDING RATHER THAN A
 * CONVENIENCE: the module exists twice — `0-foundation/gpu/` and
 * `0-foundation/foundation/gpu/` — with `StagingRingBuffer.ts` present in
 * both and both halves still exported through the foundation barrels into
 * `public-api.ts`. Excluding both copies is excluding ONE module, not
 * silencing two. The duplication itself needs its owner (whoever moved the
 * directory and left the old tree exported); removing a copy mid-flight
 * would break whichever half the public API currently resolves.
 */
const MANIFEST_OWNED_FILES = [
  'client/src/0-foundation/gpu/index.ts',
  'client/src/0-foundation/gpu/StagingRingBuffer.ts',
  'client/src/0-foundation/gpu/IndirectDrawPlan.ts',
  'client/src/0-foundation/gpu/IndirectBuffer.ts',
  'client/src/0-foundation/gpu/GpuCullingWGSL.ts',
  'client/src/0-foundation/gpu/FrustumCuller.ts',
  'client/src/0-foundation/foundation/gpu/StagingRingBuffer.ts',
  'client/src/0-foundation/foundation/gpu/IndirectDrawPlan.ts',
  'client/src/0-foundation/foundation/gpu/GpuCullingWGSL.ts',
  'client/src/0-foundation/foundation/gpu/FrustumCuller.ts',
]

/**
 * The WebGPU capability PROBE — `navigator.gpu` detection with no renderer.
 *
 * Exempt from the "no `GPUDevice` token" claim because the probe *detects*
 * capability rather than using it: it resolves a device or null and never
 * draws, uploads, or submits. Exempting it is NOT the same as weakening the
 * claim — the claim's meaning ("the primitives are blocked because there is
 * no WebGPU path to use them") is preserved by the companion claim below,
 * which fires the moment anything CONSUMES the probe. A probe that nothing
 * calls cannot unblock a staging ring.
 */
const WEBGPU_PROBE_FILE = 'client/src/0-foundation/gpu/WebGPUDevice.ts';

/**
 * The whole source tree, read ONCE.
 *
 * This suite walked the tree six times - once per case - and each walk read
 * every file in `client/src`, `server/src` and `packages` from disk and
 * parsed it with the TypeScript compiler. That was the suite's single
 * biggest cost: the scan cases took 35 seconds EACH under the coverage
 * provider, and the file was over two minutes of a five-minute budget.
 *
 * Six walks of the same tree is six owners of one scan. The index below is
 * walked once and every case reads it, and it keeps the file TEXT because
 * four of the six cases need the contents (an `Atomics.` call, a pool
 * construction) and two need only the imports - and reading a file twice to
 * get the second thing out of it is the same mistake one level down.
 *
 * It is built lazily, on first use, so a case that never needs the tree does
 * not pay for it.
 */
interface SourceIndexEntry {
  /** The path relative to the repository root, with forward slashes. */
  relative: string
  /** The file contents. */
  text: string
  /**
   * The PARSED file.
   *
   * The parse is the expensive part - the TypeScript compiler walked every
   * file in the tree six times, once per case - so it is done once, here, and
   * the AST is what the cases read. `imports` is derived from it rather than
   * parsed a second time.
   */
  source: ts.SourceFile
  /** The module specifiers the file imports. */
  imports: string[]
}

let sourceIndex: SourceIndexEntry[] | null = null

function allSourceFiles(): SourceIndexEntry[] {
  if (sourceIndex !== null) return sourceIndex
  const entries: SourceIndexEntry[] = []
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      let text = ''
      try {
        text = fs.readFileSync(file, 'utf8')
      } catch {
        continue
      }
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      entries.push({
        relative: path.relative(REPO_ROOT, file).split(path.sep).join('/'),
        text,
        source,
        imports: importSpecifiersOf(source),
      })
    }
  }
  sourceIndex = entries
  return entries
}

/** Every `.ts` under `dir`, recursively. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (current: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__tests__') {
          continue
        }
        walk(full)
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        out.push(full)
      }
    }
  }
  walk(dir)
  return out
}

/** Every module specifier imported by `file`, via the AST. */
/** The module specifiers a PARSED file imports. */
function importSpecifiersOf(source: ts.SourceFile): string[] {
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments[0]
      && ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push((node.arguments[0] as ts.StringLiteral).text)
    } else if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'require'
      && node.arguments[0]
      && ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push((node.arguments[0] as ts.StringLiteral).text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return specifiers
}

/** The module specifiers a FILE imports - the one-file wrapper. */
function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  return importSpecifiersOf(source)
}

/** `relative/import` strings that point into `0-foundation` at a manifest module. */
function relativeMatches(entry: SourceIndexEntry): string[] {
  const dir = path.dirname(path.join(REPO_ROOT, entry.relative))
  return entry.imports.filter((specifier) => {
    if (!specifier.startsWith('.')) return false
    const resolved = path.resolve(dir, specifier).replace(/\\/g, '/')
    return UNWIRED_FILE_SUFFIXES.some((target) => resolved.endsWith(target))
  })
}

function isTestFile(file: string): boolean {
  const normalised = file.replace(/\\/g, '/')
  // BOTH forms. The predicate used to be handed absolute paths, and it matched
  // the leading `/test/`. The index hands it paths RELATIVE to the repository
  // root, which have no leading slash - so `includes('/test/')` stopped
  // matching, the test files stopped being excluded, and the guard reported
  // the test suite as a production consumer of the very modules it claims are
  // unwired.
  //
  // A predicate that only understands one shape of path is a predicate that
  // will silently answer a different question the next time its input changes
  // shape. This one now answers it for both.
  return normalised.startsWith('test/') || normalised.includes('/test/')
}

function isInsideFoundation(file: string): boolean {
  const normalised = file.replace(/\\/g, '/')
  // The same shape change, and the same reason.
  return (
    normalised.startsWith('client/src/0-foundation/')
    || normalised.includes('/client/src/0-foundation/')
  )
}

describe('unwired primitives manifest', () => {
  it('exists', () => {
    expect(fs.existsSync(MANIFEST_PATH)).toBe(true)
  })

  it('names every module it claims is unwired', () => {
    const manifest = fs.readFileSync(MANIFEST_PATH, 'utf8')
    for (const specifier of [...UNWIRED_SPECIFIERS, PARTIALLY_WIRED.specifier]) {
      const fileName = specifier.split('/').pop() as string
      expect(manifest, `manifest does not mention ${fileName}`).toContain(fileName)
    }
    // The partially-wired module is the interesting case: the manifest has to say
    // which half is live, or "unwired" is simply the wrong word for it.
    expect(manifest).toContain('HALF WIRED')
  })

  it('names every dead export of the partially-wired module', () => {
    const manifest = fs.readFileSync(MANIFEST_PATH, 'utf8')
    for (const name of PARTIALLY_WIRED.deadExports) {
      expect(manifest, `manifest does not mention the dead export ${name}`).toContain(name)
    }
  })

  it('every export the manifest relies on still exists', async () => {
    // Imported dynamically so this test does not itself register as a consumer in
    // any future import-graph-based check.
    const cacheLine = await import('../../../client/src/0-foundation/foundation/CacheLine')
    const staging = await import('../../../client/src/0-foundation/foundation/gpu/StagingRingBuffer')
    const indirect = await import('../../../client/src/0-foundation/foundation/gpu/IndirectDrawPlan')
    const culler = await import('../../../client/src/0-foundation/foundation/gpu/FrustumCuller')

    for (const name of [...PARTIALLY_WIRED.liveExports, ...PARTIALLY_WIRED.deadExports]) {
      expect(
        (cacheLine as Record<string, unknown>)[name],
        `CacheLine no longer exports ${name}`,
      ).toBeDefined()
    }

    expect(typeof staging.StagingRingBuffer).toBe('function')
    expect(staging.MIN_STAGING_SLOTS).toBe(3)

    expect(typeof indirect.IndirectDrawPlan).toBe('function')
    expect(typeof indirect.IndirectDrawPlanBuilder).toBe('function')

    expect(typeof culler.FrustumCuller).toBe('function')
    expect(typeof culler.popcount32).toBe('function')
  })

  it('TRIPWIRE: no production code imports them', () => {
    // The assertion that makes "unwired" a check rather than a claim.
    //
    // If this fails, one of these modules has just gained its first real caller.
    // That is good news — and the manifest is now wrong. Update
    // docs/UNWIRED_PRIMITIVES.md and remove it from UNWIRED_SPECIFIERS.
    const consumers: string[] = []
    for (const entry of allSourceFiles()) {
      if (isTestFile(entry.relative) || isInsideFoundation(entry.relative)) {
        continue
      }
      const aliasHits = entry.imports.filter((specifier) => UNWIRED_SPECIFIERS.includes(specifier))
      if (aliasHits.length > 0) {
        consumers.push(`${entry.relative} -> ${aliasHits.join(', ')}`)
      }
      const relativeHits = relativeMatches(entry)
      if (relativeHits.length > 0) {
        consumers.push(`${entry.relative} -> ${relativeHits.join(', ')}`)
      }
    }

    expect(
      consumers,
      'an unwired primitive now has a production consumer. That is the moment this '
      + 'manifest was for: move the module out of docs/UNWIRED_PRIMITIVES.md and '
      + 'remove it from UNWIRED_SPECIFIERS in this test.\n'
      + consumers.join('\n'),
    ).toEqual([])
    // SCOPED TIMEOUT — see the note above `SOURCE_ROOTS`.
    //
    // This walks every source file in client/src and server/src and parses each
    // one with the TypeScript compiler API. That is the check: a textual grep
    // cannot see a re-export or an aliased specifier, which is precisely the
    // shape a first consumer arrives in. So the cost is inherent, not incidental,
    // and it scales with the size of the tree rather than with anything this test
    // controls.
    //
    // Measured 6,777 ms here and 4,290 ms for the sibling tripwire below, against
    // a default `testTimeout` of 30,000 ms — a 4.4x margin on the slowest one.
    // A full parallel run on a loaded machine stretches the same walk by roughly
    // 7x, which is what produced `Test timed out in 30000ms` on a tree where
    // nothing had gained a consumer. 120 s covers the worst observed case
    // (6.8 s x 7 = 48 s) with headroom, and a genuine regression — which is a
    // FAILURE here, not a hang — still reports immediately rather than waiting.
    //
    // Note the contrast with `HiddenTabFrameGuard`, fixed the same day: there the
    // cost was a wall-clock assertion that should never have existed. Here the
    // work IS the assertion, so the answer is budget, not removal.
  }, 120_000)

  it('TRIPWIRE: nothing imports the dead half of the partially-wired module', () => {
    // `CacheLine.ts` has one live consumer — `FrameMemoryArena` imports
    // `CACHE_LINE_BYTES` — so the module cannot be listed wholesale. This checks
    // the half that has no caller, by export name.
    const consumers: string[] = []
    for (const entry of allSourceFiles()) {
      if (isTestFile(entry.relative) || isInsideFoundation(entry.relative)) {
        continue
      }
      if (!entry.imports.includes(PARTIALLY_WIRED.specifier)) continue
      const text = entry.text
      for (const name of PARTIALLY_WIRED.deadExports) {
        // A named import is the signal; a bare module import that only mentions
        // the live constant is fine and must not trip this.
        const usesNamedImport = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(text)
        if (usesNamedImport) {
          consumers.push(`${entry.relative} -> ${name}`)
        }
      }
    }

    expect(
      consumers,
      'a dead export of CacheLine.ts now has a consumer. Move it out of '
      + "PARTIALLY_WIRED.deadExports and update docs/UNWIRED_PRIMITIVES.md.\n"
      + consumers.join('\n'),
    ).toEqual([])
  }, 120_000)

  it('CLAIM: there is still no WebGPU, so the WebGPU primitives are still blocked', () => {
    const files = SOURCE_ROOTS.flatMap(sourceFiles)
    const offenders: string[] = []
    for (const file of files) {
      if (isTestFile(file)) continue
      // The manifest's own modules are excluded: they *document* the API they
      // cannot use, so `mapAsync(` in `StagingRingBuffer.ts` is the reason for
      // this claim, not a counterexample to it.
      const relative = path.relative(REPO_ROOT, file).replace(/\\/g, '/')
      if (MANIFEST_OWNED_FILES.includes(relative)) continue
      if (relative === WEBGPU_PROBE_FILE) continue
      const text = fs.readFileSync(file, 'utf8')
      for (const token of ['navigator.gpu', 'GPUDevice', 'drawIndexedIndirect', 'mapAsync(']) {
        if (text.includes(token)) {
          offenders.push(`${relative}: ${token}`)
        }
      }
    }
    // Once a WebGPU renderer exists, the manifest's reason column is wrong and
    // this test says so instead of letting the document quietly become a lie.
    expect(
      offenders,
      'WebGPU has appeared in production code. The staging ring, the indirect '
      + 'draw plan and the WGSL cull are no longer blocked — update '
      + 'docs/UNWIRED_PRIMITIVES.md and wire them.\n' + offenders.join('\n'),
    ).toEqual([])
  }, 120_000)

  it('CLAIM: the WebGPU probe still has no consumer, so no render path exists', () => {
    // The companion to the claim above, and the one that actually gates the
    // primitives. A capability probe with no caller cannot unblock anything:
    // `navigator.gpu` returning a device that nobody renders with leaves the
    // staging ring exactly as blocked as before. This fires on the event that
    // matters — the first import of the probe, direct or through the gpu
    // barrel — rather than on a class merely existing, which is how the
    // probe's arrival tripped the token scan above.
    //
    // The barrel itself is in the module's own directory and is not a
    // consumer: `export *` is the module SURFACE, not usage, and counting it
    // would make this claim permanently red for no reason. The foundation
    // barrel (`0-foundation/index.ts`) is the same shape one level up: it
    // re-exports the gpu barrel, which re-exports the probe. A re-export
    // chain is packaging, not wiring.
    const consumers: string[] = []
    for (const entry of allSourceFiles()) {
      if (isTestFile(entry.relative)) continue
      const relative = entry.relative
      if (relative.startsWith('client/src/0-foundation/gpu/')) continue
      if (relative.endsWith('/index.ts')) continue
      const specifiers = entry.imports
      const wiresIt = specifiers.some((specifier) => {
        if (specifier.includes('WebGPUDevice')) return true
        // Through the barrel: `.../foundation/gpu` (the alias resolves to the
        // index that re-exports the probe).
        return /(^|\/)gpu$/.test(specifier.replace(/^@engine\//, ''))
      })
      if (wiresIt) consumers.push(relative)
    }
    expect(
      consumers,
      'The WebGPU probe now has a consumer, so a WebGPU path exists. The '
      + 'staging ring, the indirect draw plan and the WGSL cull are no longer '
      + 'blocked — update docs/UNWIRED_PRIMITIVES.md and wire them.\n'
      + consumers.join('\n'),
    ).toEqual([])
  }, 120_000)

/**
 * Does this file actually CALL `Atomics`, as opposed to mentioning it?
 *
 * The AST is the only answer that is right: a comment, a string, and a
 * property named `Atomics` on some other object are all different things from
 * `Atomics.wait(...)`, and only the last one is a second thread.
 */
function usesAtomicsCall(source: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'Atomics'
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

  it('CLAIM: still no Atomics outside CacheLine, so cache-line isolation has no target', () => {
    const offenders: string[] = []
    for (const entry of allSourceFiles()) {
      if (isTestFile(entry.relative) || isInsideFoundation(entry.relative)) continue
      // The AST, not the text.
      //
      // A raw `.includes('Atomics.')` also matches PROSE, and it did:
      // `SimulationWorkerClient.ts` says in a comment that "the render thread
      // never calls Atomics.wait; it polls the atomic head index", and the guard
      // reported a second thread that does not exist. A comment is not a
      // capability, and a guard that trips on one is a guard that teaches people
      // to ignore it.
      if (usesAtomicsCall(entry.source)) {
        offenders.push(entry.relative)
      }
    }
    // The reason CacheLineRegion has no caller is that there is exactly one
    // SharedArrayBuffer and no concurrent writer. The first `Atomics.` in
    // production code changes that.
    expect(
      offenders,
      'a production file now uses Atomics. There is a second thread, so '
      + 'CacheLineRegion has a target — see docs/UNWIRED_PRIMITIVES.md.\n'
      + offenders.join('\n'),
    ).toEqual([])
  }, 120_000)

  it('CLAIM: the trace ring still has a single writer, so isolating its fields would be pointless', () => {
    const coordinator = path.join(
      REPO_ROOT, 'client', 'src', '1-kernel', 'core', 'kernel', 'BinaryTraceCoordinator.ts',
    )
    const text = fs.readFileSync(coordinator, 'utf8')
    // One ring buffer, one writer. Isolate its fields and you would change the
    // .trace byte format that BinaryTraceExporter parses at hardcoded offsets, to
    // protect against a concurrency that does not exist.
    expect(text).toContain('new SharedArrayBuffer')
    expect(text).not.toContain('Atomics.')
  }, 120_000)

  // ── Constructed, but never asked ──────────────────────────────────────────
  //
  // `ChunkSeedWorkerPool` is a different failure shape from the four above: it IS
  // constructed, on the default boot path. What it has is no caller for its one
  // public method — `requestSeed`. The manifest documents why in
  // docs/UNWIRED_PRIMITIVES.md: the streamed terrain is fed geometry, not seeds,
  // so there is no procedural chunk generator for a sector seed to feed.
  //
  // This pair of assertions is deliberately shaped so the negative one cannot
  // pass vacuously. `AGENTS.md` §3 calls out a source-scanning test whose region
  // extraction silently matched nothing as a test that "passes on any input
  // whatsoever, including the bug" — and a scanner that finds no call sites
  // because it cannot resolve anything is exactly that. So the control asserts
  // the SAME scan DOES find the pool's construction. If the control goes red the
  // scanner broke; if only the second goes red, a caller appeared.
  const POOL_CONSTRUCTION = 'ChunkSeedWorkerPool'

  /**
   * Every production call site of a name, as `file:line`.
   *
   * Matches BOTH shapes a call takes, and the first version of this scanner only
   * matched one of them — which the control assertion below caught on its first
   * run, because `new ChunkSeedWorkerPool()` is a `NewExpression` over a bare
   * identifier rather than a property access. A scanner that silently finds
   * nothing is indistinguishable from a scanner that works and the code has no
   * caller.
   *
   *   - `pool.requestSeed(...)` / `this.requestSeed(...)` — property access
   *   - `new ChunkSeedWorkerPool(...)` / `ChunkSeedWorkerPool(...)` — identifier
   */
  function productionCallSitesOf(name: string): string[] {
    const hits: string[] = []
    for (const root of SOURCE_ROOTS) {
      for (const file of sourceFiles(root)) {
        if (isTestFile(file)) continue
        const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
        const calleeName = (expression: ts.Expression): string | null => {
          if (ts.isPropertyAccessExpression(expression)) return expression.name.text
          if (ts.isIdentifier(expression)) return expression.text
          return null
        }
        const record = (expression: ts.Expression): void => {
          if (calleeName(expression) !== name) return
          const { line } = source.getLineAndCharacterOfPosition(expression.getStart())
          hits.push(`${path.relative(REPO_ROOT, file).replace(/\\/g, '/')}:${line + 1}`)
        }
        const visit = (node: ts.Node): void => {
          if (ts.isCallExpression(node)) record(node.expression)
          else if (ts.isNewExpression(node)) record(node.expression)
          ts.forEachChild(node, visit)
        }
        visit(source)
      }
    }
    return hits
  }

  it('CONTROL: the call-site scanner really does see the pool being constructed', () => {
    // Without this, "no caller" below is unfalsifiable.
    //
    // Matched on the FILE, not on `file:line`. A line number in an assertion like
    // this is a tripwire that fires on every unrelated edit above it — and a
    // control that cries wolf gets deleted, which would take the only thing
    // making the negative assertion meaningful with it.
    const constructions = productionCallSitesOf(POOL_CONSTRUCTION)
    const constructingFiles = constructions.map((hit) => hit.split(':')[0])
    expect(
      constructingFiles,
      'ChunkSeedWorkerPool is no longer constructed anywhere. Either it moved or it '
      + 'was deleted — in both cases docs/UNWIRED_PRIMITIVES.md is wrong and this '
      + 'control has nothing to be a control for.\n'
      + constructions.join('\n'),
    ).toContain('client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts')
  }, 120_000)

  it('TRIPWIRE: requestSeed still has no production caller', () => {
    const callers = productionCallSitesOf('requestSeed')
    expect(
      callers,
      'requestSeed now has a production caller. That is good news — a procedural '
      + 'chunk generator now feeds on sector seeds, which is exactly the event '
      + 'docs/UNWIRED_PRIMITIVES.md was waiting for. Update the manifest.\n'
      + callers.join('\n'),
    ).toEqual([])
  }, 120_000)

  it('CLAIM: the streamed terrain takes no seed, which is why there is no caller', () => {
    // The manifest's reason. If a seed parameter appears, the reason is stale and
    // the entry belongs in the "wire it" column instead of the prose above.
    const terrainFiles = [
      'client/src/2-systems/render/world/terrain/TerrainChunkPool.ts',
      'client/src/2-systems/render/world/terrain/TerrainChunkStore.ts',
      'client/src/2-systems/render/cinematic/StreamedTerrain.ts',
    ]
    const seeded: string[] = []
    for (const relative of terrainFiles) {
      const full = path.join(REPO_ROOT, ...relative.split('/'))
      if (!fs.existsSync(full)) {
        seeded.push(`${relative}: FILE MISSING`)
        continue
      }
      if (/seed/i.test(fs.readFileSync(full, 'utf8'))) seeded.push(relative)
    }
    expect(
      seeded,
      'the terrain pipeline now mentions a seed. The manifest claims it is mesh-fed, '
      + 'which would now be false — and there may be a caller for the worker pool.\n'
      + seeded.join('\n'),
    ).toEqual([])
  }, 120_000)
})