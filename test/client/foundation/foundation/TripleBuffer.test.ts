import { describe, expect, it } from 'vitest'
import { TripleBuffer } from '@engine/0-foundation/foundation/TripleBuffer'

describe('TripleBuffer', () => {
  it('samples interpolated position', () => {
    const buf = new TripleBuffer(16)
    const slot = buf.beginWrite()
    buf.write(0, slot, 0, 0, 0)
    buf.write(1, slot, 10, 0, 0, 0, 0, 0)
    buf.flip(slot)

    const out = { x: 0, y: 0, z: 0 }
    buf.sample(0, 0, out)
    expect(out.x).toBe(0)
    buf.sample(1, 1, out)
    expect(out.x).toBe(10)
    buf.sample(1, 0.5, out)
    expect(out.x).toBeCloseTo(5)
  })

  it('alpha clamps to [0,1]', () => {
    const buf = new TripleBuffer(4)
    expect(TripleBuffer.alpha(-5, 1)).toBe(0)
    expect(TripleBuffer.alpha(5, 1)).toBe(1)
    expect(TripleBuffer.alpha(0.5, 1)).toBeCloseTo(0.5)
  })
})
