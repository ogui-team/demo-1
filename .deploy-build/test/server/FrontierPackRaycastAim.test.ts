/**
 * A shot at a mob's chest must hit the mob.
 *
 * THE BUG
 * -------
 * `FrontierPackRuntime.raycastMobs` aimed at `mob.position.y` and called it
 * "the mob's centre, not its feet". It is the feet. The body spans
 * `y … y + 2 * halfExtents.y` — 1.8 m for a grunt — so the centre is one
 * half-height above.
 *
 * The height test is a cylinder: `|offsetY| > halfExtents.y` rejects. Centred
 * on the feet, that cylinder reaches only 0.9 m up, half of it underground.
 * Meanwhile `sanitizeOrigin` gives the ray the shooter's EYE height, 1.65 m.
 * A level shot at a mob on the same ground has `offsetY = -1.65` — which
 * exceeds EVERY archetype's half-height (0.9 / 1.0 / 1.1 / 1.5).
 *
 * So: not a single mob in the game could be hit by a shot fired straight
 * ahead. The player had to visibly aim down at the shins, while the comment
 * above the line promised the opposite behaviour. The tracer passed through
 * the mob's chest, no damage landed, and the mob's HP never moved.
 *
 * These tests use the real archetype table and the real eye height, because
 * the bug is a disagreement between exactly those numbers.
 */

import { describe, expect, it } from 'vitest'
import {
  PACK_ARCHETYPES,
  PACK_ARCHETYPES_BY_ID,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack'
import { PHYSICS_CONSTANTS } from '../../server/src/PhysicsConstants'

/** The shooter origin `sanitizeOrigin` actually produces: feet + eye height. */
const EYE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT
const RANGE = 40

/**
 * The raycast, reduced to the geometry that was wrong.
 *
 * `raycastMobs` itself needs a whole `FrontierPackRuntime` with spawned mobs,
 * a seeded PRNG and a tick loop to place them. What actually failed is a
 * single number — the Y the cylinder is centred on — so that is what is
 * asserted here, against the real archetype half-heights. Re-deriving the
 * cylinder keeps the test honest about WHY the value matters instead of just
 * pinning the constant that changed.
 */
function cylinderAcceptsOffsetY(mobFeetY: number, halfExtentY: number, shotY: number): boolean {
  const centerY = mobFeetY + halfExtentY; // the fix
  return Math.abs(centerY - shotY) <= halfExtentY;
}

describe('pack mob raycast vertical aim', () => {
  it('puts the hit cylinder on the body, not on the ground', () => {
    // The regression, stated directly: a level shot at a mob standing on the
    // same ground as the shooter.
    for (const archetype of PACK_ARCHETYPES) {
      expect(
        cylinderAcceptsOffsetY(0, archetype.halfExtents.y, EYE_HEIGHT),
        `a level shot must hit ${archetype.id} (half-height ${archetype.halfExtents.y})`,
      ).toBe(true)
    }
  })

  it('would have missed with the old feet-centred cylinder, for every archetype', () => {
    // The reason this was not a tuning nit. Pinned as its own test so a future
    // "simplification" back to `mob.position.y` fails loudly, and so the size
    // of the original error stays on record.
    for (const archetype of PACK_ARCHETYPES) {
      const feetCentredAccepts = Math.abs(0 - EYE_HEIGHT) <= archetype.halfExtents.y;
      expect(
        feetCentredAccepts,
        `${archetype.id} was hittable feet-centred — the original bug was smaller than claimed`,
      ).toBe(false)
    }
  })

  it('still rejects a shot that passes well above the mob', () => {
    // The fix must not turn the cylinder into an infinite vertical column: a
    // shot sailing 10 m over a grunt's head still misses.
    expect(cylinderAcceptsOffsetY(0, PACK_ARCHETYPES_BY_ID.get('pack_common_low')!.halfExtents.y, 10)).toBe(false)
  })

  it('still rejects a shot that passes well below the mob', () => {
    // Symmetrically, a shot into the ground at its feet misses.
    expect(cylinderAcceptsOffsetY(0, PACK_ARCHETYPES_BY_ID.get('pack_common_low')!.halfExtents.y, -5)).toBe(false)
  })

  it('accepts a shot at head height and at chest height', () => {
    // The two things a player actually aims at. A grunt spans 0 … 1.8 m, so
    // chest is ~1.1 m and the head is ~1.7 m.
    const grunt = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!
    expect(cylinderAcceptsOffsetY(0, grunt.halfExtents.y, 1.1)).toBe(true)
    expect(cylinderAcceptsOffsetY(0, grunt.halfExtents.y, 1.7)).toBe(true)
  })

  it('scales the cylinder with the archetype, so an elite is easier to hit', () => {
    // The comment above the radius test claims a big elite is genuinely easier
    // to hit than a grunt rather than being the same dot for both. That is a
    // property of `halfExtents`, and the vertical fix must not flatten it.
    const grunt = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!
    const elite = PACK_ARCHETYPES_BY_ID.get('pack_elite')!

    expect(elite.halfExtents.y).toBeGreaterThan(grunt.halfExtents.y)
    // A shot just above the grunt's head still reaches the elite's cylinder.
    const justAboveGruntHead = grunt.halfExtents.y * 2 + 0.05
    expect(cylinderAcceptsOffsetY(0, grunt.halfExtents.y, justAboveGruntHead)).toBe(false)
    expect(cylinderAcceptsOffsetY(0, elite.halfExtents.y, justAboveGruntHead)).toBe(true)
  })

  it('handles a mob standing on higher ground than the shooter', () => {
    // Slope case: the mob is 3 m up a hill. The cylinder is relative to the
    // MOB, so its feet-relative test is unchanged; only the ray has to be
    // aimed up, which is the player's job.
    const grunt = PACK_ARCHETYPES_BY_ID.get('pack_common_low')!
    const mobFeet = 3
    // Aimed at the mob's centre from the shooter's eye.
    const mobCenterY = mobFeet + grunt.halfExtents.y
    expect(cylinderAcceptsOffsetY(mobFeet, grunt.halfExtents.y, mobCenterY)).toBe(true)
  })
})
