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

import {
  getRuntimePerformanceMode,
  initRuntimePerformanceMode,
  isDevMode,
  isReleaseMode,
  RuntimePerformanceMode,
  setRuntimePerformanceMode,
} from '../../client/src/1-kernel/core/RuntimePerformanceMode'

describe('RuntimePerformanceMode', () => {
  beforeEach(() => {
    delete (globalThis as any).__ENGINE_PERF_MODE__
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/?')
    }
    setRuntimePerformanceMode(RuntimePerformanceMode.STABLE)
  })

  it('defaults to stable mode', () => {
    expect(getRuntimePerformanceMode()).toBe(RuntimePerformanceMode.STABLE)
    expect(isDevMode()).toBe(false)
    expect(isReleaseMode()).toBe(false)
  })

  it('allows switching modes and reports dev/release correctly', () => {
    setRuntimePerformanceMode(RuntimePerformanceMode.DEV)
    expect(getRuntimePerformanceMode()).toBe(RuntimePerformanceMode.DEV)
    expect(isDevMode()).toBe(true)
    expect(isReleaseMode()).toBe(false)

    setRuntimePerformanceMode(RuntimePerformanceMode.RELEASE)
    expect(isDevMode()).toBe(false)
    expect(isReleaseMode()).toBe(true)
  })

  it('reads override from global __ENGINE_PERF_MODE__', () => {
    ;(globalThis as any).__ENGINE_PERF_MODE__ = 'dev'
    initRuntimePerformanceMode()
    expect(getRuntimePerformanceMode()).toBe(RuntimePerformanceMode.DEV)
  })

  it('ignores invalid perfMode query params and preserves default', () => {
    window.history.replaceState(null, '', '/?perfMode=invalid')
    initRuntimePerformanceMode()
    expect(getRuntimePerformanceMode()).toBe(RuntimePerformanceMode.STABLE)
  })

  it('accepts valid perfMode query params from the window location', () => {
    window.history.replaceState(null, '', '/?perfMode=release')
    initRuntimePerformanceMode()
    expect(getRuntimePerformanceMode()).toBe(RuntimePerformanceMode.RELEASE)
  })
})
