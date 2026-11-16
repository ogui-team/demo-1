// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import { UnifiedCameraSystem } from '@engine/2-systems/gameplay/modes/rts/systems/UnifiedCameraSystem'
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants'

/**
 * Smooth zoom, 3rd -> 1st person.
 *
 * The old camera had exactly two poses and an `if` between them. These cases
 * assert the property that makes it a ZOOM rather than a mode switch: the boom
 * length is a continuous function of time, and the first frame of the
 * transition is still (nearly) where the last frame was.
 */

const recorder = vi.hoisted(() => ({
  applied: [] as Array<{ position: THREE.Vector3; fov?: number }>,
}))

vi.mock('@engine/2-systems/render/Camera', () => ({
  getCamera: () => new THREE.PerspectiveCamera(),
}))

vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: () => ({
    applySnapshot: (snapshot: { position: { x: number; y: number; z: number } }) => {
      recorder.applied.push({ position: new THREE.Vector3(snapshot.position.x, snapshot.position.y, snapshot.position.z) })
      return true
    },
  }),
  setCameraAuthority: vi.fn(),
  getCameraAuthority: vi.fn(() => 'game'),
}))

const PLAYER = { x: 0, y: 1, z: 0 }
const VIEW = { x: 0, y: 0, z: 0 }
const STEP = 1 / 60

function headPivot(): THREE.Vector3 {
  return new THREE.Vector3(
    PLAYER.x,
    PLAYER.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
    PLAYER.z,
  )
}

function makeSystem(): UnifiedCameraSystem {
  return new UnifiedCameraSystem({
    bounds: { minX: -1024, minZ: -1024, maxX: 1024, maxZ: 1024 },
    settings: { boomDistance: 4, boomHeight: 0 },
  })
}

function lastPosition(): THREE.Vector3 {
  const last = recorder.applied.at(-1)
  if (!last) throw new Error('the camera system wrote no snapshot')
  return last.position
}

function advance(system: UnifiedCameraSystem, frames: number, ads: boolean): number[] {
  system.setAds(ads)
  const distances: number[] = []
  for (let i = 0; i < frames; i++) {
    system.update(STEP, PLAYER, VIEW)
    distances.push(lastPosition().distanceTo(headPivot()))
  }
  return distances
}

beforeEach(() => {
  recorder.applied.length = 0
})

describe('UnifiedCameraSystem smooth zoom', () => {
  it('starts at the full boom and treats ADS as a target, not a jump', () => {
    const system = makeSystem()
    system.update(STEP, PLAYER, VIEW)

    expect(lastPosition().distanceTo(headPivot())).toBeCloseTo(4, 5)

    system.setAds(true)
    system.update(STEP, PLAYER, VIEW)

    // One frame of a 10/s exponential at 60 Hz moves ~15% of the way, not 100%.
    // Asserted on the BOOM, not the camera position: the position has its own
    // lerp, and a test that measures only the position passes even when the boom
    // itself cuts, because the position lag hides it for one frame.
    const first = lastPosition().distanceTo(headPivot())
    expect(first).toBeLessThan(4)
    expect(first).toBeGreaterThan(3)
    expect(system.getBoomBlend()).toBeGreaterThan(0.5)
    expect(system.getBoomBlend()).toBeLessThan(1)
  })

  it('converges on the eye without overshooting or cutting', () => {
    const system = makeSystem()
    system.update(STEP, PLAYER, VIEW)

    const distances = advance(system, 120, true)

    // Monotone: a zoom that moves out again mid-transition is a spring, not a
    // blend, and it reads as the camera hunting.
    for (let i = 1; i < distances.length; i++) {
      expect(distances[i]).toBeLessThanOrEqual(distances[i - 1] + 1e-9)
    }

    expect(distances.at(-1)).toBeLessThan(0.01)
    expect(system.getBoomBlend()).toBeLessThan(0.01)
  })

  it('returns to the full boom when ADS is released', () => {
    const system = makeSystem()
    system.update(STEP, PLAYER, VIEW)
    advance(system, 120, true)
    expect(system.getBoomBlend()).toBeLessThan(0.01)

    const distances = advance(system, 120, false)

    expect(distances.at(-1)).toBeCloseTo(4, 3)
    expect(system.getBoomBlend()).toBeCloseTo(1, 3)
  })

  it('keeps the camera at the head pivot at full zoom, so the view is first person', () => {
    const system = makeSystem()
    system.update(STEP, PLAYER, VIEW)
    advance(system, 120, true)

    expect(lastPosition().distanceTo(headPivot())).toBeLessThan(0.01)
  })

  it('is frame-rate independent: the same wall time gives the same distance', () => {
    const slow = makeSystem()
    slow.update(STEP, PLAYER, VIEW)
    for (let i = 0; i < 60; i++) slow.update(STEP, PLAYER, VIEW)
    slow.setAds(true)
    for (let i = 0; i < 30; i++) slow.update(STEP, PLAYER, VIEW)
    const at60 = lastPosition().distanceTo(headPivot())

    const coarse = makeSystem()
    coarse.update(STEP, PLAYER, VIEW)
    coarse.setAds(true)
    for (let i = 0; i < 15; i++) coarse.update(STEP * 2, PLAYER, VIEW)
    const at30 = lastPosition().distanceTo(headPivot())

    expect(at30).toBeCloseTo(at60, 1)
  })
})

describe('UnifiedCameraSystem user boom distance', () => {
  it('defaults to the configured distance', () => {
    expect(makeSystem().getBoomDistance()).toBe(4)
  })

  it('nudges, clamps at both ends, and reports the new value', () => {
    const system = makeSystem()

    expect(system.adjustBoomTarget(2)).toBe(6)
    expect(system.getBoomDistance()).toBe(6)

    // Far clamp: 12 m.
    system.adjustBoomTarget(100)
    expect(system.getBoomDistance()).toBe(12)

    // Near clamp: 0.5 m, never inside the capsule's head.
    system.adjustBoomTarget(-100)
    expect(system.getBoomDistance()).toBe(0.5)
  })

  it('places the camera at the nudged distance', () => {
    const system = makeSystem()
    system.adjustBoomTarget(2) // 4 -> 6
    system.update(STEP, PLAYER, VIEW)

    expect(lastPosition().distanceTo(headPivot())).toBeCloseTo(6, 3)
  })

  it('scales the blend against the nudged distance, not the configured one', () => {
    const system = makeSystem()
    system.adjustBoomTarget(2) // full boom is now 6
    system.update(STEP, PLAYER, VIEW)

    expect(system.getBoomBlend()).toBeCloseTo(1, 3)

    system.setAds(true)
    for (let i = 0; i < 120; i++) system.update(STEP, PLAYER, VIEW)

    expect(system.getBoomBlend()).toBeLessThan(0.01)
  })
})