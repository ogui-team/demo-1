// @vitest-environment happy-dom

﻿import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

describe('ModeTransitionManager coverage', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('transitions modes and returns memory metrics', async () => {
    vi.doMock('../../client/src/4-runtime/diagnostics/FailFastGuards', () => ({
      getFailFastGuards: () => ({
        recordModeTransition: vi.fn(),
        recordFrameMetrics: vi.fn(() => 'PASS'),
      }),
      getCurrentHeapMB: () => 10,
    }))

    vi.doMock('../../client/src/4-runtime/foundation/Engine', () => ({
      getInputManager: () => ({ disable: vi.fn() }),
      getNetworkSyncSystem: () => ({ disconnect: vi.fn(async () => Promise.resolve()) }),
      getReplicationSystem: () => ({ dispose: vi.fn() }),
      getCullingSystem: () => ({ dispose: vi.fn() }),
    }))

    const { ModeTransitionManager } = await import('../../client/src/4-runtime/runtime/ModeTransitionManager')
    const manager = new ModeTransitionManager()

    const metrics = await manager.transitionMode({
      sourceMode: 'freeplay',
      targetMode: 'multiplayer',
      onCleanupStart: vi.fn(),
      onCleanupEnd: vi.fn(),
      onInitStart: vi.fn(),
      onInitEnd: vi.fn(),
    })

    expect(metrics.beforeCleanup).toBeGreaterThanOrEqual(0)
    expect(metrics.afterCleanup).toBeGreaterThanOrEqual(0)
    expect(metrics.freed).toBeGreaterThanOrEqual(0)
    expect(metrics.duration).toBeGreaterThanOrEqual(0)
    expect(manager.getCurrentMode()).toBe('multiplayer')
    expect(manager.isInProgress()).toBe(false)
  })

  it('throws when a transition is already running', async () => {
    vi.doMock('../../client/src/4-runtime/diagnostics/FailFastGuards', () => ({
      getFailFastGuards: () => ({
        recordModeTransition: vi.fn(),
        recordFrameMetrics: vi.fn(() => 'PASS'),
      }),
      getCurrentHeapMB: () => 10,
    }))

    vi.doMock('../../client/src/4-runtime/foundation/Engine', () => ({
      getInputManager: () => ({ disable: vi.fn() }),
      getNetworkSyncSystem: () => ({ disconnect: vi.fn(async () => Promise.resolve()) }),
      getReplicationSystem: () => ({ dispose: vi.fn() }),
      getCullingSystem: () => ({ dispose: vi.fn() }),
    }))

    const { ModeTransitionManager } = await import('../../client/src/4-runtime/runtime/ModeTransitionManager')
    const manager = new ModeTransitionManager()

    const promise = manager.transitionMode({
      sourceMode: null,
      targetMode: 'editor',
      onInitStart: vi.fn(),
      onInitEnd: vi.fn(),
    })

    await expect(manager.transitionMode({ sourceMode: 'editor', targetMode: 'freeplay' })).rejects.toThrow(
      'Transition already in progress'
    )
    await promise
  })

  it('returns correct stats and history after a transition', async () => {
    vi.doMock('../../client/src/4-runtime/diagnostics/FailFastGuards', () => ({
      getFailFastGuards: () => ({
        recordModeTransition: vi.fn(),
        recordFrameMetrics: vi.fn(() => 'PASS'),
      }),
      getCurrentHeapMB: () => 5,
    }))

    vi.doMock('../../client/src/4-runtime/foundation/Engine', () => ({
      getInputManager: () => ({ disable: vi.fn() }),
      getNetworkSyncSystem: () => null,
      getReplicationSystem: () => null,
      getCullingSystem: () => null,
    }))

    const { ModeTransitionManager } = await import('../../client/src/4-runtime/runtime/ModeTransitionManager')
    const manager = new ModeTransitionManager()

    await manager.transitionMode({
      sourceMode: null,
      targetMode: 'editor',
      onInitStart: vi.fn(),
      onInitEnd: vi.fn(),
    })

    const stats = manager.getStats()
    const history = manager.getHistory()

    expect(stats.totalTransitions).toBe(1)
    expect(stats.averageDuration).toBeGreaterThanOrEqual(0)
    // The production string is real UTF-8: `none → editor (…)`. The corrupted
    // bytes `â†’` were this file's own encoding fault, not a rendering change.
    expect(stats.lastTransition).toContain('none → editor')
    expect(history).toHaveLength(1)
    expect(history[0].to).toBe('editor')
  })
})



