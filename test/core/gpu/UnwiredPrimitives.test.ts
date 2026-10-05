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

/** Files the manifest's own reasons refer to, which must not trip its claims. */
const MANIFEST_OWNED_FILES = [
  'client/src/0-foundation/foundation/gpu/StagingRingBuffer.ts',
  'client/src/0-foundation/foundation/gpu/IndirectDrawPlan.ts',
  'client/src/0-foundation/foundation/gpu/GpuCullingWGSL.ts',
  'client/src/0-foundation/foundation/gpu/FrustumCuller.ts',
]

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
function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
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

/** `relative/import` strings that point into `0-foundation` at a manifest module. */
function relativeMatches(file: string): string[] {
  const dir = path.dirname(file)
  return importsOf(file).filter((specifier) => {
    if (!specifier.startsWith('.')) return false
    const resolved = path.resolve(dir, specifier).replace(/\\/g, '/')
    return UNWIRED_FILE_SUFFIXES.some((target) => resolved.endsWith(target))
  })
}

function isTestFile(file: string): boolean {
  const normalised = file.replace(/\\/g, '/')
  return normalised.includes('/test/')
}

function isInsideFoundation(file: string): boolean {
  return file.replace(/\\/g, '/').includes('/client/src/0-foundation/')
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
    for (const root of SOURCE_ROOTS) {
      for (const file of sourceFiles(root)) {
        if (isTestFile(file) || isInsideFoundation(file)) {
          continue
        }
        const aliasHits = importsOf(file).filter((specifier) => UNWIRED_SPECIFIERS.includes(specifier))
        if (aliasHits.length > 0) {
          consumers.push(`${path.relative(REPO_ROOT, file)} -> ${aliasHits.join(', ')}`)
        }
        const relativeHits = relativeMatches(file)
        if (relativeHits.length > 0) {
          consumers.push(`${path.relative(REPO_ROOT, file)} -> ${relativeHits.join(', ')}`)
        }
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
    for (const root of SOURCE_ROOTS) {
      for (const file of sourceFiles(root)) {
        if (isTestFile(file) || isInsideFoundation(file)) {
          continue
        }
        const imported = importsOf(file)
        if (!imported.includes(PARTIALLY_WIRED.specifier)) continue
        const text = fs.readFileSync(file, 'utf8')
        for (const name of PARTIALLY_WIRED.deadExports) {
          // A named import is the signal; a bare module import that only mentions
          // the live constant is fine and must not trip this.
          const usesNamedImport = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(text)
          if (usesNamedImport) {
            consumers.push(`${path.relative(REPO_ROOT, file)} -> ${name}`)
          }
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
  })

  it('CLAIM: still no Atomics outside CacheLine, so cache-line isolation has no target', () => {
    const files = SOURCE_ROOTS.flatMap(sourceFiles)
    const offenders: string[] = []
    for (const file of files) {
      if (isTestFile(file) || isInsideFoundation(file)) continue
      if (fs.readFileSync(file, 'utf8').includes('Atomics.')) {
        offenders.push(path.relative(REPO_ROOT, file))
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
  })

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
  })
})