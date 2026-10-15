import { describe, it, expect } from 'vitest'
import {
  TRAUMA_DECAY_PER_SECOND,
  TRAUMA_MAX_PITCH_OFFSET,
  TRAUMA_MAX_YAW_OFFSET,
  TRAUMA_SHAKE_FREQUENCY,
  addTrauma,
  clampTrauma,
  computeTraumaShakeOffset,
  decayTrauma,
  hashNoise1D,
} from '@engine/4-runtime/runtime/foundation/TraumaShake'

/**
 * TRAUMA CAMERA SHAKE — deterministic, trauma-based.
 *
 * The properties that make this feel right are the properties that are easy
 * to get silently wrong, so they are what these tests pin:
 *
 *   1. THE SQUARE — light hits tremble, heavy hits land. An offset linear in
 *      trauma makes every hit feel the same size.
 *   2. DETERMINISM — same (trauma, tick) in, same offset out. No `Math.random`
 *      anywhere: the engine forbids unseeded randomness on simulation paths,
 *      and both sides of the net must see the same shake.
 *   3. DECAY — exponential, clamped, and settling to EXACTLY zero so a
 *      "calm" camera holds no denormal wiggle.
 *   4. THE SEAM — applied at the view rotation, so aim shakes while the
 *      movement vector does not (that half is covered in the PlayController
 *      suite; this one owns the maths).
 */

describe('clampTrauma / addTrauma', () => {
  it('clamps into [0,1] and survives nonsense', () => {
    expect(clampTrauma(0.5)).toBe(0.5)
    expect(clampTrauma(4)).toBe(1)
    expect(clampTrauma(-2)).toBe(0)
    expect(clampTrauma(Number.NaN)).toBe(0)
  })

  it('saturates instead of summing past 1', () => {
    // Two simultaneous explosions are ONE maximally violent moment, not a
    // camera that snaps the player's neck.
    expect(addTrauma(0.9, 0.5)).toBe(1)
    expect(addTrauma(0.2, 0.3)).toBeCloseTo(0.5, 6)
  })

  it('ignores non-positive and non-finite amounts rather than poisoning the state', () => {
    expect(addTrauma(0.4, 0)).toBe(0.4)
    expect(addTrauma(0.4, -1)).toBe(0.4)
    expect(addTrauma(0.4, Number.NaN)).toBe(0.4)
    expect(addTrauma(Number.NaN, 0.3)).toBeCloseTo(0.3, 6)
  })
})

describe('decayTrauma', () => {
  it('decays exponentially toward zero', () => {
    const once = decayTrauma(1, 1 / TRAUMA_DECAY_PER_SECOND)
    // One decay time constant lands at 1/e ≈ 0.368 — the definition of the
    // constant, so a retuned decay rate cannot silently change the curve.
    expect(once).toBeCloseTo(Math.exp(-1), 5)
  })

  it('settles to EXACTLY zero, holding no denormal wiggle', () => {
    let trauma = 1
    for (let step = 0; step < 600; step += 1) trauma = decayTrauma(trauma, 1 / 60)
    expect(trauma).toBe(0)
  })

  it('never goes negative — a negative trauma squared would shake "in reverse"', () => {
    expect(decayTrauma(0.001, 10)).toBe(0)
    expect(decayTrauma(0.5, -1)).toBe(0.5)
    expect(decayTrauma(0.5, Number.NaN)).toBe(0.5)
  })
})

describe('hashNoise1D', () => {
  it('is deterministic — the same input always yields the same output', () => {
    expect(hashNoise1D(12345)).toBe(hashNoise1D(12345))
    expect(hashNoise1D(0)).toBe(hashNoise1D(0))
  })

  it('stays inside [-1, 1] across a wide input range', () => {
    for (let value = -5000; value < 5000; value += 137) {
      const noise = hashNoise1D(value)
      expect(noise).toBeGreaterThanOrEqual(-1)
      expect(noise).toBeLessThanOrEqual(1)
    }
  })

  it('actually varies — a constant would be a fixed camera bias, not a shake', () => {
    const values = new Set<number>()
    for (let tick = 0; tick < 200; tick += 1) values.add(hashNoise1D(tick))
    expect(values.size).toBeGreaterThan(150)
  })
})

describe('computeTraumaShakeOffset', () => {
  it('is exactly zero with no trauma — a settled camera is the authored camera', () => {
    expect(computeTraumaShakeOffset(0, 12.5)).toEqual({ yaw: 0, pitch: 0 })
  })

  it('scales with the SQUARE of trauma, not linearly', () => {
    // Half the trauma is a QUARTER of the shake. This is the whole feel: a
    // graze is a tremble, a heavy hit is a landing. A linear offset would
    // make every hit the same size.
    const full = computeTraumaShakeOffset(1, 3)
    const half = computeTraumaShakeOffset(0.5, 3)
    expect(Math.abs(half.yaw)).toBeCloseTo(Math.abs(full.yaw) * 0.25, 6)
    expect(Math.abs(half.pitch)).toBeCloseTo(Math.abs(full.pitch) * 0.25, 6)
  })

  it('never exceeds the configured maxima', () => {
    for (const trauma of [0.25, 0.5, 0.75, 1]) {
      for (let tick = 0; tick < 400; tick += 1) {
        const offset = computeTraumaShakeOffset(trauma, tick / 60, TRAUMA_SHAKE_FREQUENCY)
        expect(Math.abs(offset.yaw)).toBeLessThanOrEqual(TRAUMA_MAX_YAW_OFFSET + 1e-9)
        expect(Math.abs(offset.pitch)).toBeLessThanOrEqual(TRAUMA_MAX_PITCH_OFFSET + 1e-9)
      }
    }
  })

  it('is deterministic in (trauma, tick) — replays and both net sides agree', () => {
    const a = computeTraumaShakeOffset(0.7, 2.5, TRAUMA_SHAKE_FREQUENCY)
    const b = computeTraumaShakeOffset(0.7, 2.5, TRAUMA_SHAKE_FREQUENCY)
    expect(a).toEqual(b)
  })

  it('moves the two axes on different phases — no diagonal judder', () => {
    // If yaw and pitch sampled the same phase they would move in lockstep
    // and read as one diagonal shake rather than a camera being knocked.
    let lockstepFrames = 0
    for (let tick = 0; tick < 200; tick += 1) {
      const offset = computeTraumaShakeOffset(1, tick / 60, TRAUMA_SHAKE_FREQUENCY)
      const sameSign = Math.sign(offset.yaw) === Math.sign(offset.pitch)
      if (sameSign) lockstepFrames += 1
    }
    // Different phases still coincide sometimes; they must not ALWAYS agree.
    expect(lockstepFrames).toBeLessThan(160)
  })

  it('changes over time at the shake frequency', () => {
    const first = computeTraumaShakeOffset(1, 0)
    const later = computeTraumaShakeOffset(1, 1 / TRAUMA_SHAKE_FREQUENCY)
    expect(first.yaw === 0 && later.yaw === 0).toBe(false)
  })
})
