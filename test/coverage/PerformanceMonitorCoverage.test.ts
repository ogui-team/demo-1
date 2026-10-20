// @vitest-environment happy-dom

﻿import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('PerformanceMonitor coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
      return setTimeout(() => callback(performance.now())) as any
    }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    // `PerformanceMonitor` pulls in the `flightRecorder` module singleton, whose
    // constructor starts a self-rescheduling rAF sampler. Disposing it BEFORE
    // rAF is removed keeps that loop from firing a callback that references a
    // global a later test has deleted.
    const { flightRecorder } = await import('../../client/src/4-runtime/runtime/foundation/state/FlightRecorder')
    flightRecorder.dispose()
    delete (globalThis as any).requestAnimationFrame
  })

  it('records threshold alerts and persists metrics', async () => {
    const { PerformanceMonitor } = await import('../../client/src/4-runtime/runtime/PerformanceMonitor')
    const monitor = new PerformanceMonitor()

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    monitor.recordBootloaderMetrics(0, 450)
    monitor.recordChunkLoadMetrics('freeplay', 900)
    monitor.recordSessionMetrics(450, 200, 300, 900)

    const stats = monitor.getStats()
    const alerts = monitor.getAlerts()

    expect(stats.metricsCollected).toBeGreaterThanOrEqual(1)
    expect(stats.alertsTriggered).toBeGreaterThanOrEqual(2)
    expect(alerts.some((alert) => alert.metric === 'bootloaderToKernel')).toBe(true)
    expect(alerts.some((alert) => alert.metric === 'chunkLoadTime')).toBe(true)
    expect(setItemSpy).toHaveBeenCalled()

    monitor.clear()
    expect(monitor.getStats().metricsCollected).toBe(0)
    expect(monitor.getAlerts().length).toBe(0)
  })

  it('gracefully disables FPS monitoring when requestAnimationFrame is unavailable', async () => {
    delete (globalThis as any).requestAnimationFrame

    const { PerformanceMonitor } = await import('../../client/src/4-runtime/runtime/PerformanceMonitor')
    const monitor = new PerformanceMonitor()

    expect(monitor.getStats().metricsCollected).toBe(0)
    expect(() => monitor.recordBootloaderMetrics(0, 100)).not.toThrow()
  })

  it('stops the FlightRecorder tick sampler once disposed', async () => {
    const { FlightRecorder } = await import('../../client/src/4-runtime/runtime/foundation/state/FlightRecorder')
    const recorder = new FlightRecorder()
    recorder.dispose()

    // The constructor already queued one sampler callback; a spy installed
    // afterwards must never be called again, or the sampler outlived disposal.
    const requestSpy = vi.fn()
    globalThis.requestAnimationFrame = requestSpy as any
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(requestSpy).not.toHaveBeenCalled()
    expect(recorder.getEntries()).toHaveLength(0)
  })
})


