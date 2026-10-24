import { describe, expect, it } from 'vitest'
import { computeDirtyMask, isKeyframeTick, KEYFRAME_INTERVAL_TICKS } from '@shared/contracts'

describe('BinaryDeltaCodec', () => {
  it('computes dirty mask', () => {
    const prev = { x: 0, y: 0, z: 0, health: 100, anim: 'idle', transform: 't' }
    const next = { x: 1, y: 0, z: 0, health: 100, anim: 'idle', transform: 't' }
    const mask = computeDirtyMask(prev, next)
    expect(mask & 1).toBeTruthy()
  })

  it('keyframe every K ticks', () => {
    expect(KEYFRAME_INTERVAL_TICKS).toBe(60)
    expect(isKeyframeTick(0)).toBe(true)
    expect(isKeyframeTick(60)).toBe(true)
    expect(isKeyframeTick(1)).toBe(false)
  })
})
