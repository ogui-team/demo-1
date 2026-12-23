/**
 * The camera that floated a metre above the player — "the camera doesn't know
 * where to actually stand".
 *
 * WHAT BROKE
 * ----------
 * The same wrong premise as the avatar-root bug, in a second consumer:
 * `syncCameraToLocalPlayerEntity` adds an eye height to the player entity's
 * position, and its docblock asserted "the player entity's origin is at the
 * feet". It is not — the position is the capsule's **centre**:
 *
 *   `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT` documents the convention
 *   outright ("centre convention"), the arena spawns sit at `y = 1` on a slab
 *   whose top is `y = 0`, and Aurelia's spawn is `surface(2.9) + 1.0 = 3.9`
 *   (measured live: `wire y 3.9` at the Sunwell anchor whose surface is 2.9).
 *
 * So the standing eye landed at `centre + 1.65 = surface + 2.65` — one whole
 * half-height too high, exactly the avatar's 1.00 m float, on the camera
 * instead of the model. Both branches were affected: first person
 * (`playerPosition.y + cameraHeightOffset`) and third person
 * (`playerPosition.y + THIRD_PERSON_BOOM_HEIGHT`, documented as "boom height
 * above the player's feet").
 *
 * The earlier `Math.max(playerPosition.y, 1.6)` comment in that branch is about
 * a different, already-fixed defect — an absolute world floor. A relative eye
 * height was the right idea; it was simply measured from the wrong end of the
 * capsule.
 *
 * WHAT THESE TESTS PIN
 * --------------------
 * The eye height is measured from the FEET, in every branch, on real spawn data
 * from both conventions. The bug is one missing subtraction, so each case is
 * written to fail if the subtraction disappears: an eye at `centre + offset`
 * instead of `surface + offset` is a whole half-height away.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'
import { PHYSICS_CONSTANTS } from '../../client/src/PhysicsConstants'
import { syncCameraToLocalPlayerEntity } from '../../client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'
import { getAureliaWalkableSurfaceHeightAt } from '../../packages/shared-contracts/src/spatial/aurelia-terrain'
import { AURELIA_STARTING_SPAWN } from '../../packages/shared-contracts/src/world/aurelia-zones'

/**
 * What the camera adapter was actually asked to write.
 *
 * Hoisted because `vi.mock` factories are hoisted above module scope: anything
 * the factory closes over has to be created before the factory runs.
 */
const recorder = vi.hoisted(() => ({
  applied: [] as Array<{ position: { x: number; y: number; z: number }; source: string }>,
}))

// The two module-level dependencies this function reads. Both are replaced —
// the real Engine module boots the engine, and the real adapter owns a live
// THREE camera — and neither is under test here; the arithmetic between the
// entity position and the snapshot is.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', () => ({
  // A `vi.fn`, not a plain arrow: the guard test below has to change what this
  // returns for exactly one call, and a plain function has no `mockReturnValue`.
  getEngineMode: vi.fn(() => 'play'),
  getPlayController: () => null,
}))
vi.mock('../../client/src/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: () => ({
    applySnapshot: (
      snapshot: { position: { x: number; y: number; z: number } },
      source: string,
    ) => {
      recorder.applied.push({ position: snapshot.position, source })
      return true
    },
  }),
}))

type CameraMode = 'firstperson' | 'thirdperson'

function buildContext(options: {
  position: { x: number; y: number; z: number }
  isCrouching?: boolean
  cameraMode?: CameraMode
  cameraBoomDistance?: number
}) {
  return {
    engineController: { is: (state: string) => state === 'in_game' },
    networkSyncSystem: {
      getLocalPlayerTransform: () => ({
        position: options.position,
        rotation: { x: 0, y: 0, z: 0 },
      }),
      getLocalResolvedMovementState: () => ({ isCrouching: options.isCrouching ?? false }),
    },
    getLocalPlayerEntity: () => null,
    localStandCameraOffset: PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
    localCrouchCameraOffset: 1.1,
    cameraMode: options.cameraMode ?? 'firstperson' as CameraMode,
    cameraBoomDistance: options.cameraBoomDistance,
  }
}

/** The Y the camera adapter was last asked to write. */
function lastCameraY(): number {
  const last = recorder.applied.at(-1)
  if (!last) throw new Error('the camera sync wrote no snapshot')
  return last.position.y
}

beforeEach(() => {
  recorder.applied.length = 0
})

describe('camera eye height — measured from the FEET, not the capsule centre', () => {
  it('stands the eye at surface + eye height on a real Aurelia spawn', () => {
    // The Crownspire square anchor, the position measured live: the server
    // spawn ring around `AURELIA_STARTING_SPAWN`, seated on the walkable
    // surface. The eye belongs at surface + 1.65.
    // Use the first real spawn point rather than a hard-coded coordinate: the
    // spawn table is data owned by another workstream, and pinning this test to
    // (178, 128) made it fail the moment that point moved. The invariant is
    // "the spawn sits on the surface", which holds for every point.
    const spawn = getDefaultSpawnPointsForMap('aurelia_frontier')[0]
    expect(spawn).toBeDefined()
    const surface = getAureliaWalkableSurfaceHeightAt(spawn.x, spawn.z)
    expect(spawn.y).toBeCloseTo(surface + PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT, 6)

    syncCameraToLocalPlayerEntity(buildContext({ position: spawn }) as never)

    expect(lastCameraY()).toBeCloseTo(surface + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT, 6)
  })

  it('does the same for every spawn point of every Aurelia map', () => {
    for (const mapId of ['aurelia', 'aurelia_frontier'] as const) {
      for (const spawn of getDefaultSpawnPointsForMap(mapId)) {
        recorder.applied.length = 0
        const surface = getAureliaWalkableSurfaceHeightAt(spawn.x, spawn.z)

        syncCameraToLocalPlayerEntity(buildContext({ position: spawn }) as never)

        expect(
          lastCameraY(),
          `${mapId} spawn (${spawn.x.toFixed(2)}, ${spawn.z.toFixed(2)})`,
        ).toBeCloseTo(surface + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT, 6)
      }
    }
  })

  it('does the same on arena maps, whose spawn centre is 1 above a slab top of 0', () => {
    // The other convention, from the other side: `spawn.y = 1` is the centre of
    // a capsule of half-height 1 resting on a slab whose top is `y = 0`, so the
    // eye belongs at 0 + 1.65 — NOT at the spawn y + 1.65.
    for (const mapId of ['map_default', 'forest_arena', 'horde_arena'] as const) {
      for (const spawn of getDefaultSpawnPointsForMap(mapId)) {
        recorder.applied.length = 0

        syncCameraToLocalPlayerEntity(buildContext({ position: spawn }) as never)

        expect(
          lastCameraY(),
          `${mapId} spawn (${spawn.x.toFixed(2)}, ${spawn.z.toFixed(2)})`,
        ).toBeCloseTo(PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT, 6)
      }
    }
  })

  it('uses the crouch eye height, still measured from the feet', () => {
    const spawn = getDefaultSpawnPointsForMap('aurelia_frontier')[0]
    const surface = getAureliaWalkableSurfaceHeightAt(spawn.x, spawn.z)
    // Crouch moves the capsule centre down by the half-height delta so the feet
    // stay on the surface: centre = surface + crouchHalfHeight = spawn.y - 0.1.
    const crouchCentreY = spawn.y - (PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT - PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT)

    syncCameraToLocalPlayerEntity(buildContext({ position: { ...spawn, y: crouchCentreY }, isCrouching: true }) as never)

    // 1.10 is `LOCAL_CROUCH_CAMERA_OFFSET` — the crouched eye above the feet.
    expect(lastCameraY()).toBeCloseTo(surface + 1.1, 6)
  })

  it('third person places the boom from the feet too', () => {
    const spawn = getDefaultSpawnPointsForMap('aurelia_frontier')[0]
    const surface = getAureliaWalkableSurfaceHeightAt(spawn.x, spawn.z)

    syncCameraToLocalPlayerEntity(
      buildContext({ position: spawn, cameraMode: 'thirdperson' }) as never,
    )

    // THIRD_PERSON_BOOM_HEIGHT is documented as "boom height above the player's
    // feet" — 1.8. From the feet that is surface + 1.8; from the centre it would
    // be a half-height higher and the camera would hang above the avatar's head.
    expect(lastCameraY()).toBeCloseTo(surface + 1.8, 6)
  })

  it('honours the settings boom distance instead of a second hardcoded boom', () => {
    const spawn = getDefaultSpawnPointsForMap('aurelia_frontier')[0]

    syncCameraToLocalPlayerEntity(
      buildContext({ position: spawn, cameraMode: 'thirdperson', cameraBoomDistance: 2 }) as never,
    )
    const near = recorder.applied.at(-1)!

    recorder.applied.length = 0
    syncCameraToLocalPlayerEntity(
      buildContext({ position: spawn, cameraMode: 'thirdperson', cameraBoomDistance: 6 }) as never,
    )
    const far = recorder.applied.at(-1)!

    // The view rotation is identity, so the boom is straight along +Z.
    expect(near.position.z - spawn.z).toBeCloseTo(2, 6)
    expect(far.position.z - spawn.z).toBeCloseTo(6, 6)
  })

  it('writes nothing outside play mode', () => {
    // The guard is the first statement of the function, and the guard is the
    // reason the live probe could not measure this: a session that has not
    // entered play leaves the camera wherever the last stage put it — in the
    // probe that was the default three.js camera at (0, 5, 10).
    vi.mocked(Engine.getEngineMode).mockReturnValueOnce('editor')

    syncCameraToLocalPlayerEntity(
      buildContext({ position: getDefaultSpawnPointsForMap('aurelia_frontier')[0] }) as never,
    )

    expect(recorder.applied).toHaveLength(0)
  })
})
