// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Characters hovering a metre above the ground — "the camera doesn't know where
 * to stand".
 *
 * WHAT BROKE
 * ----------
 * Three Y conventions meet on one player and none of them is expressed in a
 * type, so the conversion between two of them was silently wrong:
 *
 *   server / wire / prediction   = capsule CENTRE   (`PLAYER_STANDING_HALF_HEIGHT`
 *                                = 1, "centre convention": arena spawn `y=1` on a
 *                                slab whose top is `y=0`, Sunwell spawn
 *                                `surface(2.9) + 1.0 = 3.9`)
 *   shared height function       = ground SURFACE   (Sunwell = 2.9)
 *   avatar model root            = the model's FEET (legs span y≈0.005…0.555)
 *
 * `PlayerModelSystem.toVisualGroundY(position.y)` drops the model root at the
 * entity position minus `AVATAR_ROOT_OFFSET_Y`. That constant was `0.925` — the
 * model's own mid-height — and became `0` in commit `c5d1ca7`, a 1200-file
 * refactor whose entire commit message is "yes". At 0 the model's FEET are
 * drawn at the capsule's CENTRE, i.e. exactly one half-height too high.
 *
 * The measured tell, live on `aurelia_frontier`, sampled in one window:
 *
 *     wire y 3.9   avatar root y 3.9   surface 2.9   → 1.00 m under the boots
 *
 * Every number in that row was individually correct — that is the whole point:
 * the entity, the wire, the interpolation buffer and the terrain agreed, and
 * only the drawn model was wrong. AGENTS.md §3's shape, with the defect in the
 * presentation conversion rather than in any pass that could have complained.
 *
 * WHAT THESE TESTS PIN
 * --------------------
 * The constant is only half the story — a "correct" offset would still float if
 * the model's origin were not where we assume it is. So all three links are
 * asserted: the model's origin really is at its feet (measured from the built
 * geometry), the offset equals the physics half-height (the centre→feet unit
 * conversion), and applying the REAL method to the REAL spawn points of every
 * map lands the root exactly on the ground each map stands on.
 */

import { describe, expect, it } from 'vitest'
import { Box3, Vector3 } from 'three'
import {
  avatarRootOffsetY,
  createAvatarGroup,
} from '../../client/src/2-systems/gameplay/game/AvatarBuilder'
import { PlayerModelSystem } from '../../client/src/2-systems/gameplay/game/PlayerModelSystem'
import { PHYSICS_CONSTANTS } from '../../client/src/PhysicsConstants'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'
import { getAureliaWalkableSurfaceHeightAt } from '../../packages/shared-contracts/src/spatial/aurelia-terrain'

/** The private conversion, called for real through the prototype. */
const toVisualGroundY = (
  PlayerModelSystem.prototype as unknown as { toVisualGroundY(worldY: number): number }
).toVisualGroundY
const fromVisualGroundY = (
  PlayerModelSystem.prototype as unknown as { fromVisualGroundY(visualY: number): number }
).fromVisualGroundY

/** A stand-in `this`: neither method reads instance state. */
const system = Object.create(PlayerModelSystem.prototype) as PlayerModelSystem

const AURELIA_MAPS = ['aurelia', 'aurelia_frontier'] as const
const ARENA_MAPS = ['map_default', 'forest_arena', 'horde_arena', 'freeplay_test'] as const

describe('avatar grounding — the model root lands on the ground', () => {
  it('the offset IS the centre→feet conversion (standing capsule half-height)', () => {
    expect(avatarRootOffsetY(false)).toBe(PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT)
    // The convention itself, asserted rather than assumed: if the replication
    // ever moves to a feet/origin convention, this is the row that tells you
    // the avatar offset has to change with it.
    expect(PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT).toBe(1)
  })

  it('the built model really does have its origin at its FEET', () => {
    const group = createAvatarGroup()
    const box = new Box3().setFromObject(group)

    // Lowest point of the mesh ≈ the root: legs bottom out at y≈0.005.
    expect(box.min.y).toBeGreaterThan(-0.02)
    expect(box.min.y).toBeLessThan(0.05)
    // A standing humanoid, not a shrunk or scaled-down rig: the head must be
    // around 1.5–2.0 up, otherwise "offset = half-height" would be measuring
    // the wrong body.
    expect(box.max.y).toBeGreaterThan(1.4)
    expect(box.max.y).toBeLessThan(2.1)

    group.removeFromParent()
  })

  it('puts every AURELIA spawn point exactly on the surface it stands on', () => {
    for (const mapId of AURELIA_MAPS) {
      const spawns = getDefaultSpawnPointsForMap(mapId)
      expect(spawns.length).toBeGreaterThan(0)
      for (const spawn of spawns) {
        const surface = getAureliaWalkableSurfaceHeightAt(spawn.x, spawn.z)
        const root = toVisualGroundY.call(system, spawn.y)
        expect(
          Math.abs(root - surface),
          `${mapId} spawn (${spawn.x.toFixed(2)}, ${spawn.z.toFixed(2)}) `
            + `root=${root} surface=${surface}`,
        ).toBeLessThan(1e-6)
      }
    }
  })

  it('puts every ARENA spawn point on the floor slab (top face at y = 0)', () => {
    // The arena convention, from the other side: spawn y = 1 is the CENTRE of a
    // capsule of half-height 1 resting on a slab whose top is y = 0 — which is
    // exactly what `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT`'s docblock
    // documents. Root must therefore sit at 0.
    for (const mapId of ARENA_MAPS) {
      const spawns = getDefaultSpawnPointsForMap(mapId)
      expect(spawns.length).toBeGreaterThan(0)
      for (const spawn of spawns) {
        expect(
          toVisualGroundY.call(system, spawn.y),
          `${mapId} spawn (${spawn.x.toFixed(2)}, ${spawn.z.toFixed(2)})`,
        ).toBeCloseTo(0, 10)
      }
    }
  })

  it('round-trips, so nothing downstream double-applies the offset', () => {
    for (const worldY of [3.9, 2.9, 1, 0, -4.25, 178.125]) {
      expect(fromVisualGroundY.call(system, toVisualGroundY.call(system, worldY))).toBe(worldY)
    }
    // The offset is a SUBTRACTION: an inverted sign here draws every avatar a
    // half-height INTO the ground, which is the mirror image of the reported
    // bug and would look like "characters sunk into the terrain".
    expect(toVisualGroundY.call(system, 3.9)).toBeCloseTo(2.9, 10)
    expect(toVisualGroundY.call(system, 3.9)).toBeLessThan(3.9)
  })
})
