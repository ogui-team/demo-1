import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { SimulationWorkerClient } from '@engine/4-runtime/runtime/SimulationWorkerClient'

describe('SimulationWorkerClient (fallback)', () => {
  let client: SimulationWorkerClient

  beforeEach(() => {
    client = new SimulationWorkerClient({ capacity: 64, forceFallback: true })
  })

  afterEach(() => {
    if (client && !client.destroyed) client.dispose()
  })

  it('starts in fallback mode without a worker', async () => {
    await client.start()
    expect(client.started).toBe(true)
    expect(client.shared).toBe(false)
    expect(client.getCapacity()).toBe(64)
  })

  it('readTransform returns false before start and identity after', async () => {
    const out = { x: 0, y: 0, z: 0 }
    expect(client.readTransform(0, 0.5, out)).toBe(false)

    await client.start()
    expect(client.readTransform(0, 0.5, out)).toBe(true)
    expect(out.x).toBe(0)
    expect(out.y).toBe(0)
    expect(out.z).toBe(0)
  })

  it('frame() returns 0 in fallback', async () => {
    await client.start()
    expect(client.frame()).toBe(0)
  })

  it('dispose is idempotent and reusable after dispose', async () => {
    await client.start()
    client.dispose()
    expect(client.destroyed).toBe(true)
    client.dispose() // idempotent
  })

  it('tick does not throw in fallback', async () => {
    await client.start()
    expect(() => client.tick(1 / 60)).not.toThrow()
  })
})
