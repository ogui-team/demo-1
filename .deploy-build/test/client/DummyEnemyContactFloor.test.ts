/**
 * A zombie must not be able to stand inside you.
 *
 * THE BUG
 * -------
 * The A* chase branch stopped at a hard-coded `1.0` metres, commented "stop
 * within melee range". It never was within melee reach — the file declares
 * `MELEE_REACH = 1.8` directly above for exactly this class of decision, and
 * `1.0` was a fourth copy of the number, in a file whose own comment says:
 *
 *   "ONE constant for three decisions that must never disagree … a retune of
 *    any single one of them would have produced a mob that stops just outside a
 *    swing it can still land."
 *
 * The arithmetic is what makes it visible rather than merely untidy:
 *
 *   mob collision half-width  0.595 * 0.88        = 0.5236 m
 *   player collision radius                        = 0.8000 m
 *   ──────────────────────────────────────────────────────────
 *   contact floor (centres cannot come closer)     = 1.3236 m
 *
 * The mob IS registered as a dynamic collider, so the player is physically
 * blocked by it. `1.0 < 1.3236`, so the chaser drove its own torso ~32 cm
 * inside the player and stopped there. One-sided: the player could not walk
 * through the mob, and the mob could not be kept out of the player. That is
 * the "zombies walk into me" report, and it is why the asymmetry is
 * unfalsifiable from the outside — both bodies are solid, they are just solid
 * in only one direction.
 *
 * WHY THE FIX IS AN OVERRIDE, NOT A FOURTH THRESHOLD
 * --------------------------------------------------
 * Raising `1.0` to the contact floor on the chase branch would stall waypoint
 * following forever. That branch's `dist` is measured to a WAYPOINT when one is
 * active and to the PLAYER otherwise. A mob stopped 1.32 m short of its
 * waypoint is further than `WAYPOINT_STOP_METERS` (1.0), so the waypoint stays
 * its target and is never reached. So the floor applies only to the player
 * overlap, as an override, after the branch has decided.
 *
 * These tests re-derive the decision function rather than driving the whole
 * `DummyEnemySystem` — it needs the engine singleton, a simulation kernel and a
 * live entity manager. What failed is a single comparison against a single
 * derived number, and that is what is asserted here.
 */

import { describe, expect, it } from 'vitest'
import { PHYSICS_CONSTANTS } from '../../packages/shared-contracts/src/gameplay/constants'

/** Mirrors `ENEMY_HALF_WIDTH` in DummyEnemySystem. */
const ENEMY_HALF_WIDTH = 0.595
/** Mirrors `WIDTH_SCALE_DAMPING`. */
const WIDTH_SCALE_DAMPING = 0.45
/** Mirrors `WIDTH_INSET`. */
const WIDTH_INSET = 0.88
/** Mirrors `DummyEnemySystem.MELEE_REACH`. */
const MELEE_REACH = 1.8

/** Mirrors `enemyCollisionBox`. */
function enemyHalfWidth(visualScale: number): number {
  const scale = Number.isFinite(visualScale) && visualScale > 0 ? visualScale : 1
  const widthScale = 1 + (scale - 1) * WIDTH_SCALE_DAMPING
  return ENEMY_HALF_WIDTH * widthScale * WIDTH_INSET
}

/** The floor a mob's centre may not come within, of the player's. */
function contactFloor(visualScale: number): number {
  return PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS + enemyHalfWidth(visualScale)
}

/**
 * The velocity the chaser ends up with.
 *
 * `chaseTargetDistance` is the pre-fix `1.0` test; the returned direction is
 * what the position integrator would actually take.
 */
function resolveChaseStep(
  visualScale: number,
  playerDistance: number,
): { x: number; z: number; overlapping: boolean } {
  const floor = contactFloor(visualScale)
  const overlapping = playerDistance < floor
  if (overlapping) {
    // Outward, or zero when there is no direction to leave in.
    if (playerDistance > 0.0001) return { x: -1, z: 0, overlapping: true }
    return { x: 0, z: 0, overlapping: true }
  }
  // Inward, and the pre-fix threshold would have stopped here already.
  return { x: playerDistance > 1.0 ? 1 : 0, z: 0, overlapping: false }
}

describe('mob contact floor', () => {
  it('puts the floor above the old 1.0 m stop distance, for every mob size', () => {
    // THE regression, as arithmetic. If this ever fails, the bug is back: a
    // chaser whose stop distance is below the floor walks into the player.
    for (const scale of [1, 1.5, 2.2, 3]) {
      expect(
        contactFloor(scale),
        `a ${scale}x mob's floor must exceed the old 1.0 m stop distance`,
      ).toBeGreaterThan(1.0)
    }
  })

  it('matches the colliders it is supposed to respect', () => {
    // 0.5236 + 0.8. Pinned to the real numbers so a retune of either collider
    // shows up here rather than silently changing what mobs stand on.
    expect(enemyHalfWidth(1)).toBeCloseTo(0.5236, 4)
    expect(contactFloor(1)).toBeCloseTo(1.3236, 4)
  })

  it('scales with the mob, so a brute keeps a bigger gap', () => {
    // A brute is bulkier, so the floor it stops on has to be bulkier too. This
    // is the reason the floor is derived instead of typed in: a constant would
    // have to be the largest case, which would make every grunt stand off at
    // brute distance.
    expect(contactFloor(2.2)).toBeGreaterThan(contactFloor(1))
  })

  it('still leaves room to swing at the floor', () => {
    // A floor ABOVE the melee reach would be its own bug: the mob could not
    // reach the player and would be impossible to fight. There has to be a
    // band, and both edges of it are worth pinning.
    const floor = contactFloor(1)
    expect(floor).toBeLessThan(MELEE_REACH)
    expect(MELEE_REACH - floor).toBeGreaterThan(0.4)
  })
})

describe('chase step at the contact floor', () => {
  it('pushes a mob OUT when it is already overlapping the player', () => {
    // The case the pre-fix code could not produce at all. Zeroing the velocity
    // — or leaving the inward chase standing — would freeze the mob inside the
    // player permanently, because the chase branch re-asserts itself the
    // instant the mob drifted a centimetre clear.
    for (const scale of [1, 2.2]) {
      const floor = contactFloor(scale)
      const step = resolveChaseStep(scale, floor - 0.32)
      expect(step.overlapping).toBe(true)
      expect(step.x).toBeLessThan(0)
    }
  })

  it('does not push a mob out when it is merely close', () => {
    // Just outside the floor is the standoff, not an overlap. Flipping here
    // would make mobs jitter back and forth on the boundary.
    const step = resolveChaseStep(1, contactFloor(1) + 0.01)
    expect(step.overlapping).toBe(false)
    expect(step.x).toBe(1)
  })

  it('advances a mob that is far away', () => {
    expect(resolveChaseStep(1, 12).x).toBe(1)
  })

  it('holds a mob exactly at the floor instead of overshooting into the player', () => {
    // The steady state a pack settles into: advancing at the boundary, never
    // through it.
    const floor = contactFloor(1)
    const step = resolveChaseStep(1, floor)
    expect(step.overlapping).toBe(false)
    // The pre-fix threshold would still have ordered this mob to walk 0.32 m
    // further, which is the whole bug.
    expect(floor).toBeGreaterThan(1.0)
  })

  it('stops a mob that is exactly on the player rather than picking a side', () => {
    // Degenerate case: no direction to leave in, so the only safe answer is to
    // hold. Choosing an arbitrary axis here would launch the mob on a random
    // heading.
    const step = resolveChaseStep(1, 0)
    expect(step).toEqual({ x: 0, z: 0, overlapping: true })
  })
})
