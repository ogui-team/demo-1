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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../client/src/engine/runtime/bootstrapClientRuntime', () => ({
  bootstrapRuntime: vi.fn(),
}))

import { bootstrapRuntime } from '../../../../../client/src/4-runtime/runtime/bootstrapClientRuntime'
import { initializeMode } from '../../../../../client/src/4-runtime/runtime/bootstrapFreeplayRuntime'

describe('bootstrapFreeplayRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete (window as any).__gameLaunchCoordinator
  })

  afterEach(() => {
    delete (window as any).__gameLaunchCoordinator
    vi.restoreAllMocks()
  })

  it('bootstraps the client runtime and starts freeplay if coordinator is available', async () => {
    const startLocalFreeplay = vi.fn()
    ;(window as any).__gameLaunchCoordinator = {
      startLocalFreeplay,
    }

    await initializeMode()

    expect(bootstrapRuntime).toHaveBeenCalledTimes(1)
    expect(startLocalFreeplay).toHaveBeenCalledTimes(1)
  })

  it('resolves even when the game launch coordinator is not present', async () => {
    await expect(initializeMode()).resolves.toBeUndefined()
    expect(bootstrapRuntime).toHaveBeenCalledTimes(1)
  })
})
