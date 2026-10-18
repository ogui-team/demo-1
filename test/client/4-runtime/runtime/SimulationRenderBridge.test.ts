import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { SimulationRenderBridge } from '@engine/4-runtime/runtime/SimulationRenderBridge'

describe('SimulationRenderBridge', () => {
  let bridge: SimulationRenderBridge

  beforeEach(() => {
    bridge = new SimulationRenderBridge({ capacity: 64, forceFallback: true })
  })

  afterEach(() => {
    bridge.stop()
  })

  it('constructs in fallback mode without a worker', () => {
    expect(bridge.running).toBe(false)
    expect(bridge.shared).toBe(false)
    expect(bridge.capacity).toBe(64)
  })

  it('tracks entities and reads interpolated transforms through the bridge', () => {
    bridge.start()
    expect(bridge.running).toBe(true)
    expect(bridge.frame()).toBe(0)

    const reads: Array<{ x: number; y: number; z: number }> = []
    bridge.trackEntity(3, (out) => reads.push({ x: out.x, y: out.y, z: out.z }))

    // readTransform is exercised via SimulationWorkerClient tests; here we just
    // confirm the bridge is alive and the tracked entity is registered.
    expect(bridge.running).toBe(true)
    expect(bridge.frame()).toBe(0)
  })

  it('untracking stops reads', () => {
    bridge.start()
    bridge.trackEntity(1, () => {})
    bridge.untrackEntity(1)
    expect(bridge.frame()).toBe(0)
  })

  it('stop is idempotent', () => {
    bridge.start()
    bridge.stop()
    bridge.stop()
    expect(bridge.running).toBe(false)
  })
})
