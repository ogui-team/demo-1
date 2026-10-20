// @vitest-environment happy-dom

﻿import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

describe('PreloadingStrategy coverage', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('registers modes and records selections', async () => {
    const { PreloadingStrategy } = await import('../../client/src/4-runtime/runtime/PreloadingStrategy')
    const strategy = new PreloadingStrategy()

    strategy.registerMode('multiplayer')
    strategy.registerMode('freeplay')
    strategy.recordSelection('freeplay')
    strategy.recordSelection('freeplay')
    strategy.recordSelection('editor')

    const stats = strategy.getStats()
    expect(stats.preloadedModes).toEqual([])
    expect(stats.totalPreloaded).toBe(0)
    expect(stats.totalSavingsMs).toBe(0)

    strategy.destroy()
  })

  it('loads a mode normally and caches the module for instant reuse', async () => {
    vi.doMock('../../client/src/4-runtime/runtime/bootstrapFreeplayRuntime', () => ({
      initializeMode: vi.fn(async () => Promise.resolve()),
    }))

    const { PreloadingStrategy } = await import('../../client/src/4-runtime/runtime/PreloadingStrategy')
    const strategy = new PreloadingStrategy()

    const module = await strategy.getMode('freeplay')
    expect(module).toBeDefined()
    expect(typeof module.initializeMode).toBe('function')

    const secondModule = await strategy.getMode('freeplay')
    expect(secondModule).toBe(module)

    const stats = strategy.getStats()
    expect(stats.preloadedModes).toContain('freeplay')
    expect(stats.totalPreloaded).toBe(1)
    expect(stats.totalSavingsMs).toBeGreaterThanOrEqual(400)

    strategy.destroy()
  })

  it('preloads the predicted mode after idle inactivity', async () => {
    vi.useFakeTimers()

    let now = 0
    const nowSpy = vi.spyOn(globalThis.performance, 'now').mockImplementation(() => now)

    vi.doMock('../../client/src/4-runtime/runtime/bootstrapMultiplayerRuntime', () => ({
      initializeMode: vi.fn(async () => Promise.resolve()),
    }))

    const { PreloadingStrategy } = await import('../../client/src/4-runtime/runtime/PreloadingStrategy')
    const strategy = new PreloadingStrategy()

    strategy.registerMode('multiplayer')
    strategy.recordSelection('multiplayer')
    strategy.startIdleMonitoring()

    now = 1000
    await vi.advanceTimersByTimeAsync(200)
    await Promise.resolve()

    const stats = strategy.getStats()
    expect(stats.preloadedModes).toContain('multiplayer')
    expect(stats.totalPreloaded).toBe(1)

    strategy.destroy()
    nowSpy.mockRestore()
  })
})


