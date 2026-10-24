import { describe, expect, it } from 'vitest'
import { applyDelta, applyDirtyMask } from '../../../client/src/3-network/network/DeltaApply'

describe('DeltaApply', () => {
  it('applies delta fields', () => {
    const base = { id: 'e1', position: { x: 0, y: 0, z: 0 }, health: 100 }
    const delta = { position: { x: 1, y: 2, z: 3 }, health: 80 }
    const out = applyDelta(base, delta)
    expect(out.position.x).toBe(1)
    expect(out.health).toBe(80)
  })

  it('applyDirtyMask respects mask', () => {
    const base = { position: { x: 0, y: 0, z: 0 }, health: 100 }
    const delta = { position: { x: 5, y: 0, z: 0 }, health: 50 }
    const out = applyDirtyMask(base, delta, 0b0001) // position only
    expect(out.position.x).toBe(5)
    expect(out.health).toBe(100)
  })
})
