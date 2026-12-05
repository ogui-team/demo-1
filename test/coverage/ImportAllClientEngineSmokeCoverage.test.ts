// @vitest-environment happy-dom

﻿import { describe, expect, it } from 'vitest'

/**
 * Lazy (non-eager) globs, one per numbered layer, each written out in full.
 *
 * The old single glob pointed into the removed engine directory. A glob is a
 * filesystem pattern, so no Vite alias could redirect it: it matched nothing,
 * the path count was 0, and the gate below had been passing on an empty set.
 *
 * Every glob is a literal on purpose. Vite's import-glob plugin rewrites these
 * during parsing and accepts only string literals — passing a variable fails
 * with "Invalid glob import syntax: Could only use literals". A loop over an
 * array of patterns reads like it should work and does not.
 */
const layerLoaders: Record<string, () => Promise<unknown>> = {
  ...(import.meta as any).glob('../../client/src/0-foundation/**/*.ts'),
  ...(import.meta as any).glob('../../client/src/1-kernel/**/*.ts'),
  ...(import.meta as any).glob('../../client/src/2-systems/**/*.ts'),
  ...(import.meta as any).glob('../../client/src/3-network/**/*.ts'),
  ...(import.meta as any).glob('../../client/src/4-runtime/**/*.ts'),
}

function isClass(value: unknown): value is new (...args: any[]) => any {
  return typeof value === 'function' && /^class\s/.test(Function.prototype.toString.call(value))
}

function tryCall(value: unknown): void {
  if (typeof value !== 'function') return

  if (isClass(value)) {
    try {
      const instance = new value()
      if (instance && typeof (instance as any).dispose === 'function') {
        ;(instance as any).dispose()
      }
      if (instance && typeof (instance as any).getCapabilities === 'function') {
        ;(instance as any).getCapabilities()
      }
      if (instance && typeof (instance as any).getDebugState === 'function') {
        ;(instance as any).getDebugState()
      }
    } catch (error) {
      // Some classes require constructor arguments or environment setup; ignore those.
    }
    return
  }

  try {
    ;(value as Function)()
  } catch (error) {
    // Many functions require parameters or specific environment; ignore failures.
  }
}

describe('client engine smoke coverage', () => {
  // 120 s, not the 30 s default. This one is a genuine smoke test of importability,
  // so its cost is a few hundred dynamic imports — which run in a couple of seconds
  // on their own and reliably exceed 30 s when the rest of the suite is competing
  // for the same worker pool. It was reported as a failure with no assertion and no
  // error, which is the least informative shape a test failure can have: the timeout
  // says "this machine is busy", not "this code is broken", and nobody reading the
  // report can tell those apart.
  it('imports many client source modules for coverage', async () => {
    const paths = Object.keys(layerLoaders)
    expect(paths.length, 'no client layer matched — a glob path is stale again').toBeGreaterThan(180)

    let successCount = 0
    for (const [path, loader] of Object.entries(layerLoaders)) {
      let module: unknown
      try {
        module = await loader()
      } catch (error) {
        continue
      }
      expect(module, `${path} resolved to undefined`).toBeDefined()
      successCount += 1
    }

    expect(successCount).toBeGreaterThan(120)
    // 300 s: the docblock above explains why 30 s was wrong; 120 s then proved
    // to be wrong the same way (the full 2026-12-05 run finished at 120.2 s).
    // The budget is about the machine's load, so it needs real headroom.
  }, 300_000)

  it('imports and exercises key engine runtime modules', async () => {
    const { ModeTransitionManager, modeTransitionManager } = await import('../../client/src/4-runtime/runtime/ModeTransitionManager')
    expect(typeof ModeTransitionManager).toBe('function')
    expect(modeTransitionManager).toBeDefined()

    const { performanceMonitor } = await import('../../client/src/4-runtime/runtime/PerformanceMonitor')
    expect(performanceMonitor).toBeDefined()
    expect(typeof performanceMonitor.getStats).toBe('function')

    const { PreloadingStrategy } = await import('../../client/src/4-runtime/runtime/PreloadingStrategy')
    const strategy = new PreloadingStrategy()
    expect(typeof strategy.getStats).toBe('function')
    strategy.destroy()
  })
})



