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
import { initializeMode } from '../../../../../client/src/4-runtime/runtime/bootstrapMultiplayerRuntime'

describe('bootstrapMultiplayerRuntime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    delete (window as any).__multiplayerRuntime
  })

  afterEach(() => {
    vi.useRealTimers()
    delete (window as any).__multiplayerRuntime
    vi.restoreAllMocks()
  })

  it('boots the runtime and transitions to the multiplayer lobby', async () => {
    const transitionEngineState = vi.fn()
    const prepareMultiplayerLobby = vi.fn()

    ;(window as any).__multiplayerRuntime = {
      transitionEngineState,
      prepareMultiplayerLobby,
    }

    const modePromise = initializeMode()
    vi.advanceTimersByTime(150)
    await modePromise

    expect(bootstrapRuntime).toHaveBeenCalledTimes(1)
    expect(transitionEngineState).toHaveBeenCalledWith('lobby', 'auto_start_multiplayer')
    expect(prepareMultiplayerLobby).toHaveBeenCalledWith('auto_start_multiplayer')
  })

  it('does not throw when multiplayer runtime is unavailable', async () => {
    const modePromise = initializeMode()
    vi.advanceTimersByTime(150)
    await expect(modePromise).resolves.toBeUndefined()
    expect(bootstrapRuntime).toHaveBeenCalledTimes(1)
  })
})
