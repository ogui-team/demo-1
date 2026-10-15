import { describe, it, expect } from 'vitest'
import {
  MAX_LOOK_PITCH,
  VIRTUAL_STICK_LOOK_DEADZONE,
  VIRTUAL_STICK_MOVE_DEADZONE,
  applyLookDeltaToRotation,
  applyLookResponse,
  applyRadialDeadzone,
  clampDynamicPadCenter,
  resolveLookSensitivity,
  resolveMoveMagnitude,
  resolveTouchLookSpeed,
} from '@engine/4-runtime/runtime/foundation/virtualStickMath'

/**
 * The movement knobs, as pure math.
 *
 * These pin the two defects the touch sticks had: a move stick that could
 * only express "full speed in a direction" (it fed booleans through a
 * deadzone), and a look stick with NO deadzone at all (a resting thumb
 * centimetres off centre rotated the camera forever).
 */
describe('virtualStickMath — move stick', () => {
  it('is neutral inside the deadzone', () => {
    const axis = applyRadialDeadzone(0.1, -0.1, VIRTUAL_STICK_MOVE_DEADZONE)
    expect(axis.magnitude).toBe(0)
    expect(axis.x).toBe(0)
    expect(axis.y).toBe(0)
  })

  it('ramps the magnitude from the deadzone edge to the rim', () => {
    const dead = VIRTUAL_STICK_MOVE_DEADZONE
    const atDeadzone = applyRadialDeadzone(dead, 0, dead)
    expect(atDeadzone.magnitude).toBeCloseTo(0, 5)
    const midway = applyRadialDeadzone((dead + 1) / 2, 0, dead)
    expect(midway.magnitude).toBeCloseTo(0.5, 5)
    const atRim = applyRadialDeadzone(1, 0, dead)
    expect(atRim.magnitude).toBe(1)
  })

  it('keeps the direction and scales the deflection by the magnitude', () => {
    const axis = applyRadialDeadzone(0.5, 0, 0.2)
    // Halfway between deadzone (0.2) and rim (1.0): magnitude 0.375, and the
    // axis component is the unit direction times that magnitude.
    expect(axis.x).toBeCloseTo(0.375, 5)
    expect(axis.y).toBeCloseTo(0, 5)
  })

  it('clamps beyond the rim to full magnitude in the same direction', () => {
    const axis = applyRadialDeadzone(3, 4, 0.2)
    expect(axis.magnitude).toBe(1)
    expect(axis.x).toBeCloseTo(0.6, 5)
    expect(axis.y).toBeCloseTo(0.8, 5)
  })

  it('treats the diagonals the same as the axes (radial, not per-axis)', () => {
    // A per-axis deadzone makes the diagonal dead in a square and alive on
    // the axes — the "sticky diagonals" knob bug. A radial deadzone cannot.
    const diagonal = applyRadialDeadzone(0.25, 0.25, 0.2)
    const axial = applyRadialDeadzone(Math.hypot(0.25, 0.25), 0, 0.2)
    expect(diagonal.magnitude).toBeCloseTo(axial.magnitude, 5)
  })

  it('survives a non-finite pointer offset instead of poisoning the frame', () => {
    const axis = applyRadialDeadzone(Number.NaN, 0, 0.2)
    expect(axis).toEqual({ x: 0, y: 0, magnitude: 0 })
  })

  it('resolves the payload magnitude: keyboard always full, stick analog', () => {
    expect(resolveMoveMagnitude(true, 0.3)).toBe(1)
    expect(resolveMoveMagnitude(false, 0.42)).toBeCloseTo(0.42, 5)
    expect(resolveMoveMagnitude(false, 0)).toBe(0)
    expect(resolveMoveMagnitude(false, Number.NaN)).toBe(0)
    // Clamped, so a buggy axis can never ask for more than full speed.
    expect(resolveMoveMagnitude(false, 1.4)).toBe(1)
  })
})

describe('virtualStickMath — look stick', () => {
  it('is neutral inside the look deadzone', () => {
    expect(applyLookResponse(applyRadialDeadzone(0.1, 0, VIRTUAL_STICK_LOOK_DEADZONE).x)).toBe(0)
    expect(applyLookResponse(0)).toBe(0)
  })

  it('squares the response so half deflection is a quarter of the rate', () => {
    const axis = applyRadialDeadzone(1, 0, VIRTUAL_STICK_LOOK_DEADZONE)
    expect(axis.magnitude).toBeCloseTo((1 - VIRTUAL_STICK_LOOK_DEADZONE) / (1 - VIRTUAL_STICK_LOOK_DEADZONE), 5)
    // Full deflection → full rate.
    expect(applyLookResponse(1)).toBeCloseTo(1, 5)
    // Half deflection → quarter rate (2² = 4): fine aim near the centre.
    expect(applyLookResponse(0.5)).toBeCloseTo(0.25, 5)
  })

  it('keeps the sign across the curve', () => {
    // A `Math.pow` of a negative base is NaN — the curve must be applied to
    // the magnitude and the sign restored, exactly like the axis case.
    expect(applyLookResponse(-0.5)).toBeCloseTo(-0.25, 5)
    expect(Number.isNaN(applyLookResponse(-1))).toBe(false)
  })

  it('scales the look rate by the sensitivity the player set', () => {
    expect(resolveTouchLookSpeed(260, 1)).toBe(260)
    expect(resolveTouchLookSpeed(260, 2)).toBe(520)
    expect(resolveTouchLookSpeed(260, 0.5)).toBe(130)
  })

  it('clamps a corrupted sensitivity instead of bricking the pad', () => {
    expect(resolveTouchLookSpeed(260, 0)).toBe(65) // clamped to 0.25
    expect(resolveTouchLookSpeed(260, 99)).toBe(780) // clamped to 3
    expect(resolveTouchLookSpeed(260, Number.NaN)).toBe(260) // default 1
  })
})

describe('virtualStickMath — dynamic pad placement', () => {
  const radius = 55

  it('places the pad under the finger when there is room', () => {
    const center = clampDynamicPadCenter(200, 500, radius, 390, 844, 20)
    expect(center).toEqual({ x: 200, y: 500 })
  })

  it('clamps a touch near the screen edge so the whole pad stays visible', () => {
    const topLeft = clampDynamicPadCenter(2, 3, radius, 390, 844, 20)
    expect(topLeft).toEqual({ x: radius, y: radius })
    const bottomRight = clampDynamicPadCenter(388, 842, radius, 390, 844, 20)
    expect(bottomRight).toEqual({ x: 390 - radius, y: 844 - 20 - radius })
  })

  it('never inverts on a viewport smaller than the pad', () => {
    const center = clampDynamicPadCenter(10, 10, radius, 40, 30, 0)
    expect(center.x).toBeGreaterThanOrEqual(radius)
    expect(center.y).toBeGreaterThanOrEqual(radius)
  })
})

/**
 * The mouse look maths, with the settings panel's two knobs applied.
 *
 * `applyLookDeltaToRotation` is the one place the invert signs live. The
 * invert control existed as a word on a button and then as a flag read by
 * nobody; pinning it here is what makes it real, and every consumer
 * (PlayController's mouse look, the drag look) goes through this function.
 */
describe('virtualStickMath - mouse look', () => {
  const SPEED = 0.003

  it('turns down for a downward mouse move by default', () => {
    const rotation = applyLookDeltaToRotation(0, 0, 0, 100, { rotationSpeed: SPEED })
    expect(rotation.pitch).toBeCloseTo(-0.3, 9)
    expect(rotation.yaw).toBe(0)
  })

  it('flips the vertical sign when inverted', () => {
    const rotation = applyLookDeltaToRotation(0, 0, 0, 100, { rotationSpeed: SPEED, invertY: true })
    expect(rotation.pitch).toBeCloseTo(0.3, 9)
  })

  it('flips the horizontal sign when inverted, leaving yaw free', () => {
    const rotation = applyLookDeltaToRotation(0, 0, 100, 0, { rotationSpeed: SPEED, invertX: true })
    expect(rotation.yaw).toBeCloseTo(0.3, 9)
  })

  it('multiplies by the sensitivity rather than re-tuning the base speed', () => {
    const doubled = applyLookDeltaToRotation(0, 0, 0, 100, { rotationSpeed: SPEED, sensitivity: 2 })
    expect(doubled.pitch).toBeCloseTo(-0.6, 9)
  })

  it('compounds invert and sensitivity', () => {
    const both = applyLookDeltaToRotation(0, 0, 0, 100, {
      rotationSpeed: SPEED,
      sensitivity: 0.5,
      invertY: true,
    })
    expect(both.pitch).toBeCloseTo(0.15, 9)
  })

  it('clamps the pitch short of the gimbal singularity', () => {
    const up = applyLookDeltaToRotation(0, 0, 0, -1e6, { rotationSpeed: SPEED })
    const down = applyLookDeltaToRotation(0, 0, 0, 1e6, { rotationSpeed: SPEED })
    expect(up.pitch).toBeCloseTo(MAX_LOOK_PITCH, 9)
    expect(down.pitch).toBeCloseTo(-MAX_LOOK_PITCH, 9)
  })

  it('starts from the pitch it is given rather than from zero', () => {
    const rotation = applyLookDeltaToRotation(0.5, 0, 0, 10, { rotationSpeed: SPEED })
    expect(rotation.pitch).toBeCloseTo(0.5 - 0.03, 9)
  })

  it('ignores a NaN delta rather than poisoning the rotation', () => {
    const rotation = applyLookDeltaToRotation(0.2, 0.3, NaN, 5, { rotationSpeed: SPEED })
    expect(rotation.pitch).toBe(0.2)
    expect(rotation.yaw).toBe(0.3)
  })

  it('clamps a hand-edited or corrupt sensitivity into the slider range', () => {
    expect(resolveLookSensitivity(2)).toBe(2)
    expect(resolveLookSensitivity(0.05)).toBe(0.1)
    expect(resolveLookSensitivity(30)).toBe(3)
    expect(resolveLookSensitivity(NaN)).toBe(1)
    expect(resolveLookSensitivity('7' as unknown as number)).toBe(1)
  })
})