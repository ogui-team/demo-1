// @vitest-environment happy-dom
//
// The FPS readout is a SLIDING AVERAGE over the last few seconds, sampled from
// real requestAnimationFrame timestamps in the render path. These cases pin the
// two properties that make it a counter rather than a guess: it averages over
// frames (not the instantaneous 1/dt), and it is independent of the simulation
// time scale (a paused simulation still presents frames).

import { afterEach, describe, expect, it } from 'vitest'
import {
  FPS_AVERAGE_WINDOW_SECONDS,
  getFps,
  setEngineTimeScale,
  startGameLoop,
  stopGameLoop,
} from '../../../../client/src/4-runtime/runtime/foundation/GameLoop'

function withManualRaf() {
  let pending: FrameRequestCallback | null = null
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancel = globalThis.cancelAnimationFrame

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    pending = cb
    return 1
  }) as typeof globalThis.requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => {
    pending = null
  }) as typeof globalThis.cancelAnimationFrame

  return {
    frame(timestamp: number) {
      const cb = pending
      pending = null
      cb?.(timestamp)
    },
    restore() {
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancel
    },
  }
}

afterEach(() => {
  stopGameLoop()
  setEngineTimeScale(1)
})

describe('GameLoop FPS counter', () => {
  it('averages over a multi-second window instead of the instantaneous rate', () => {
    const raf = withManualRaf()
    try {
      startGameLoop()
      // Alternating 5 ms / 15 ms deltas: the instantaneous rate swings between
      // 200 and ~66, but the windowed average stays near a steady 100.
      let t = performance.now()
      for (let i = 0; i < 80; i += 1) {
        t += i % 2 === 0 ? 5 : 15
        raf.frame(t)
      }
      expect(getFps()).toBeGreaterThan(95)
      expect(getFps()).toBeLessThan(105)
    } finally {
      raf.restore()
    }
  })

  it('is sampled from presentation timestamps, not the scaled update delta', () => {
    const raf = withManualRaf()
    try {
      // 0 freezes update callbacks; rendering continues. A counter built on the
      // update delta would read 0 here.
      setEngineTimeScale(0)
      startGameLoop()
      let t = performance.now()
      for (let i = 0; i < 80; i += 1) {
        t += 10
        raf.frame(t)
      }
      expect(getFps()).toBeCloseTo(100, 0)
    } finally {
      raf.restore()
    }
  })

  it('exposes the averaging window as a few seconds', () => {
    expect(FPS_AVERAGE_WINDOW_SECONDS).toBeGreaterThanOrEqual(2)
  })
})