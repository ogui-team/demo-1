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

import { describe, expect, it, vi } from 'vitest'
import { startGameLoop, onUpdate, onRender, stopGameLoop, isGameLoopRunning, getDeltaTime } from '../../../../client/src/4-runtime/runtime/foundation/GameLoop'

describe('GameLoop', () => {
  it('registers and unregisters update callbacks', () => {
    const callback = vi.fn()
    const unsubscribe = onUpdate(callback)
    expect(typeof unsubscribe).toBe('function')
    unsubscribe()
  })

  it('registers and unregisters render callbacks', () => {
    const callback = vi.fn()
    const unsubscribe = onRender(callback)
    expect(typeof unsubscribe).toBe('function')
    unsubscribe()
  })

  it('reports loop state and delta time without starting', () => {
    expect(isGameLoopRunning()).toBe(false)
    expect(getDeltaTime()).toBeTypeOf('number')
    stopGameLoop()
    expect(isGameLoopRunning()).toBe(false)
  })

  it('starts the game loop and executes callbacks through requestAnimationFrame', () => {
    const updateCallback = vi.fn()
    const renderCallback = vi.fn()
    let frameCount = 0
    const rafSpy = vi.fn((cb: FrameRequestCallback) => {
      frameCount += 1
      if (frameCount === 1) {
        cb(performance.now() + 16)
      }
      return 0
    })

    const originalRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = rafSpy

    const unsubscribeUpdate = onUpdate(updateCallback)
    const unsubscribeRender = onRender(renderCallback)

    try {
      startGameLoop()
      expect(isGameLoopRunning()).toBe(true)
      stopGameLoop()
      expect(isGameLoopRunning()).toBe(false)
      expect(updateCallback).toHaveBeenCalled()
      expect(renderCallback).toHaveBeenCalled()
      expect(rafSpy).toHaveBeenCalled()
    } finally {
      unsubscribeUpdate()
      unsubscribeRender()
      globalThis.requestAnimationFrame = originalRaf
    }
  })

  it('does not stack RAF callbacks across stop and restart', () => {
    const callbacks: FrameRequestCallback[] = []
    const cancelSpy = vi.fn()
    const originalRaf = globalThis.requestAnimationFrame
    const originalCancel = globalThis.cancelAnimationFrame

    globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      callbacks.push(cb)
      return callbacks.length
    })
    globalThis.cancelAnimationFrame = cancelSpy

    try {
      startGameLoop()
      expect(callbacks).toHaveLength(1)

      stopGameLoop()
      expect(cancelSpy).toHaveBeenCalledWith(1)
      expect(isGameLoopRunning()).toBe(false)

      callbacks[0]?.(performance.now() + 16)
      expect(callbacks).toHaveLength(1)

      startGameLoop()
      expect(callbacks).toHaveLength(2)
      expect(isGameLoopRunning()).toBe(true)
    } finally {
      stopGameLoop()
      globalThis.requestAnimationFrame = originalRaf
      globalThis.cancelAnimationFrame = originalCancel
    }
  })
})
