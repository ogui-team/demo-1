// @vitest-environment happy-dom

/**
 * UnifiedCameraSystem — rigid boom-arm chase camera for third-person mode.
 *
 * Doctrine 8: Convention is part of the data. Boom arm position must strictly be:
 *   headPivot = playerPosition + Vector3(0, headHeight, 0)
 *   forwardVector = Vector3(sin(yaw) * cos(pitch), sin(pitch), -cos(yaw) * cos(pitch))
 *   cameraPos = headPivot - forwardVector * boomDistance
 *
 * Rotating the player yaw must orbit cameraPos around headPivot on a circle of
 * radius boomDistance. No accumulated world offsets.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import { UnifiedCameraSystem } from '@engine/2-systems/gameplay/modes/rts/systems/UnifiedCameraSystem'
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants'

const recorder = vi.hoisted(() => ({
  applied: [] as Array<{ position: THREE.Vector3; rotation: THREE.Euler; fov?: number }>,
}))

vi.mock('@engine/2-systems/render/Camera', () => ({
  getCamera: () => new THREE.PerspectiveCamera(),
}))

vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: () => ({
    applySnapshot: (
      snapshot: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; fov?: number },
      source: string,
    ) => {
      recorder.applied.push({
        position: new THREE.Vector3(snapshot.position.x, snapshot.position.y, snapshot.position.z),
        rotation: new THREE.Euler(snapshot.rotation.x, snapshot.rotation.y, snapshot.rotation.z),
        fov: snapshot.fov,
      })
      return true
    },
  }),
  setCameraAuthority: vi.fn(),
  getCameraAuthority: vi.fn(() => 'game'),
}))

function lastCameraPosition(): THREE.Vector3 {
  const last = recorder.applied.at(-1)
  if (!last) throw new Error('the camera system wrote no snapshot')
  return last.position
}

function makeSystem(): UnifiedCameraSystem {
  return new UnifiedCameraSystem({
    bounds: { minX: -1024, minZ: -1024, maxX: 1024, maxZ: 1024 },
    settings: { boomDistance: 4, boomHeight: 0 },
  })
}

function closeToVec3(actual: THREE.Vector3, expected: THREE.Vector3, precision: number): void {
  expect(actual.x).toBeCloseTo(expected.x, precision)
  expect(actual.y).toBeCloseTo(expected.y, precision)
  expect(actual.z).toBeCloseTo(expected.z, precision)
}

beforeEach(() => {
  recorder.applied.length = 0
})

describe('UnifiedCameraSystem — rigid boom-arm chase camera', () => {
  it('places the camera at boomDistance from the head pivot and looks directly at it', () => {
    const system = makeSystem()
    const playerPosition = { x: 0, y: 1, z: 0 }
    const viewRotation = { x: 0, y: 0, z: 0 }

    system.update(100, playerPosition, viewRotation)

    const last = recorder.applied.at(-1)
    if (!last) throw new Error('the camera system wrote no snapshot')
    const cameraPos = last.position
    const headPivot = new THREE.Vector3(
      0,
      playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      0,
    )
    expect(cameraPos.distanceTo(headPivot)).toBeCloseTo(4, 6)

    const forward = new THREE.Vector3(
      Math.sin(last.rotation.y) * Math.cos(last.rotation.x),
      Math.sin(last.rotation.x),
      -Math.cos(last.rotation.y) * Math.cos(last.rotation.x),
    )
    const toPivot = new THREE.Vector3(headPivot.x - cameraPos.x, headPivot.y - cameraPos.y, headPivot.z - cameraPos.z).normalize()
    expect(forward.dot(toPivot)).toBeCloseTo(1, 6)
  })

  it('places camera behind the head pivot at boomDistance when yaw=0, pitch=0', () => {
    const system = makeSystem()
    const playerPosition = { x: 0, y: 1, z: 0 }
    const viewRotation = { x: 0, y: 0, z: 0 }

    system.update(100, playerPosition, viewRotation)

    const headPivot = new THREE.Vector3(
      0,
      playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      0,
    )
    const expected = headPivot.clone().sub(new THREE.Vector3(0, 0, -1).multiplyScalar(4))
    const actual = lastCameraPosition()

    closeToVec3(actual, expected, 6)
  })

  it('rotates cameraPos around headPivot on a circle of radius boomDistance when yaw rotates 90°', () => {
    const system = makeSystem()
    const playerPosition = { x: 0, y: 1, z: 0 }
    const headPivot = new THREE.Vector3(
      0,
      playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      0,
    )

    // yaw = 0: camera behind the player (along -Z)
    system.update(100, playerPosition, { x: 0, y: 0, z: 0 })
    const pos0 = lastCameraPosition().clone()

    // yaw = +90° (PI/2): camera should be to the player's left (along -X)
    system.update(100, playerPosition, { x: 0, y: Math.PI / 2, z: 0 })
    const pos90 = lastCameraPosition().clone()

    // Both positions must be exactly boomDistance from headPivot.
    expect(pos0.distanceTo(headPivot)).toBeCloseTo(4, 6)
    expect(pos90.distanceTo(headPivot)).toBeCloseTo(4, 6)

    // The chord between them should match a 90° rotation on a radius-4 circle:
    // chord = 2 * r * sin(45°) = 2 * 4 * 0.7071 ≈ 5.657
    expect(pos0.distanceTo(pos90)).toBeCloseTo(2 * 4 * Math.sin(Math.PI / 4), 6)

    // pos0 should be at (0, headY, +4), pos90 at (-4, headY, 0).
    expect(pos0.x).toBeCloseTo(0, 6)
    expect(pos0.z).toBeCloseTo(4, 6)
    expect(pos90.x).toBeCloseTo(-4, 6)
    expect(pos90.z).toBeCloseTo(0, 6)
  })

  it('rotates cameraPos around headPivot when yaw rotates 180°', () => {
    const system = makeSystem()
    const playerPosition = { x: 0, y: 1, z: 0 }
    const headPivot = new THREE.Vector3(
      0,
      playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      0,
    )

    system.update(100, playerPosition, { x: 0, y: 0, z: 0 })
    const pos0 = lastCameraPosition().clone()

    system.update(100, playerPosition, { x: 0, y: Math.PI, z: 0 })
    const pos180 = lastCameraPosition().clone()

    // Both at radius 4 from headPivot.
    expect(pos0.distanceTo(headPivot)).toBeCloseTo(4, 6)
    expect(pos180.distanceTo(headPivot)).toBeCloseTo(4, 6)

    // 180° rotation: pos180 should be the exact opposite of pos0 across headPivot.
    const expectedOpposite = headPivot.clone().sub(pos0).add(headPivot)
    closeToVec3(pos180, expectedOpposite, 6)
  })

  it('keeps camera at constant distance from headPivot when pitch changes', () => {
    const system = makeSystem()
    const playerPosition = { x: 0, y: 1, z: 0 }
    const headPivot = new THREE.Vector3(
      0,
      playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      0,
    )

    system.update(100, playerPosition, { x: 0, y: 0, z: 0 })
    const pos0 = lastCameraPosition().clone()

    // Pitch clamped to -PI/3 (-60°): forward = (0, -sin(PI/3), 0) = (0, -0.866, 0)
    // camera = headPivot - forward * 4 = headPivot + (0, +0.866 * 4, 0)
    // (minus sign: cameraPos = headPivot - forward * boomDistance)
    system.update(100, playerPosition, { x: -Math.PI / 2, y: 0, z: 0 })
    const posDown = lastCameraPosition().clone()

    expect(pos0.distanceTo(headPivot)).toBeCloseTo(4, 6)
    expect(posDown.distanceTo(headPivot)).toBeCloseTo(4, 6)
    expect(posDown.y).toBeCloseTo(headPivot.y + 4 * Math.sin(Math.PI / 3), 6)
  })
})
