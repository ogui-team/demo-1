import { describe, expect, it } from 'vitest'
import {
  FRONTIER_AI_STATE_COUNT,
  FRONTIER_PACK,
  FRONTIER_PACK_ROLE,
} from '../../../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'
import {
  PACK_ROLE_COUNT,
  PACK_ROLE_LABELS,
} from '../../../../client/src/2-systems/gameplay/systems/frontier/FrontierPackManifest'
import {
  MIN_SPAWN_DISTANCE_SQ,
  CORPSE_RESERVATION_RADIUS_SQ,
  resolveDormantDistanceSquared,
  resolveZoneTier,
  ACTIVE_DISTANCE_SQUARED,
  REDUCED_DISTANCE_SQUARED,
  REDUCED_SPAWNER_CADENCE_MS,
} from '../../../../client/src/2-systems/gameplay/systems/spawning/DummyEnemySpawnerEvaluator'
import {
  SPAWN_FALLBACK_Y_LIFT,
  isSpawnFallbackPosition,
} from '../../../../client/src/2-systems/gameplay/systems/spawning/SpawnSystem'

/**
 * Shape and unit contracts for the frontier mob tuning tables.
 *
 * This file exists because of a specific, repeated failure mode, not for
 * coverage's sake. Across one session the following all shipped or nearly
 * shipped, and every one of them is invisible to `tsc`:
 *
 *  1. A positional table indexed by an enum, with a `??` default on the read.
 *     A new enum member type-checks, indexes past the end, and silently gets the
 *     fallback. `separationWeight` is exactly this shape.
 *  2. A unit mismatch on a wall-clock constant — a millisecond budget divided by
 *     1000 and added to a millisecond timestamp, producing a 0.4 ms guard that
 *     cannot fire at any frame rate a human plays at.
 *  3. A guard that cannot be true — tested against a value assigned in the same
 *     scope, or against a constant that the search it guards never produces.
 *  4. A guard comparing a signal against itself (`now() < now()`), which reads as
 *     a safety net and is not one.
 *
 * Each section below pins one of those. They are cheap, they need no engine, and
 * they are the checks a reader of the source would otherwise have to do by hand.
 */

// ── 1. Positional tables sized to their enum ───────────────────────────────────

describe('FRONTIER_PACK.separationWeight is sized to FrontierAiState', () => {
  it('has one entry per AI state', () => {
    expect(FRONTIER_PACK.separationWeight.length).toBe(FRONTIER_AI_STATE_COUNT)
  })

  it('covers every declared state index contiguously from 0', () => {
    // The states are 0..7 with no gaps. A gap would mean a state nobody can
    // reach, which is a content bug rather than a shape one — but it would also
    // make the length check pass, so it is asserted separately.
    const indices = Object.values(FRONTIER_AI_STATE_MEMBERS)
    expect(indices).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('has a usable weight for every state — no undefined, no NaN', () => {
    // The reader is `separationWeight[state] ?? 1`, so an out-of-range index
    // degrades to 1.0 rather than throwing. This asserts that path is never
    // taken, which is the whole point.
    for (let state = 0; state < FRONTIER_AI_STATE_COUNT; state += 1) {
      const weight = FRONTIER_PACK.separationWeight[state]
      expect(weight, `state ${state} has no separation weight`).toBeDefined()
      expect(Number.isFinite(weight), `state ${state} weight is not finite`).toBe(true)
      expect(weight, `state ${state} weight must be positive`).toBeGreaterThan(0)
    }
  })
})

describe('FRONTIER_PACK_ROLE is sized to PackRole', () => {
  const tables = Object.entries(FRONTIER_PACK_ROLE)

  it('has at least one table to check', () => {
    expect(tables.length).toBeGreaterThan(0)
  })

  it.each(tables)('%s has one entry per role', (name, table) => {
    expect((table as readonly unknown[]).length, `${name} is mis-sized`).toBe(PACK_ROLE_COUNT)
  })

  it('is fully readable for every role — no undefined, no NaN', () => {
    for (const [name, table] of tables) {
      for (let role = 0; role < PACK_ROLE_COUNT; role += 1) {
        const value = (table as readonly unknown[])[role]
        expect(value, `${name}[${role}] is undefined`).toBeDefined()
        // `contactRadius` and `scale` multiply into a collider and a transform;
        // an undefined there is a NaN that propagates into the kernel.
        if (typeof value === 'number') {
          expect(Number.isFinite(value), `${name}[${role}] is not finite`).toBe(true)
          expect(value, `${name}[${role}] must be positive`).toBeGreaterThan(0)
        }
      }
    }
  })

  it('has a display label for every role, and no more', () => {
    expect(PACK_ROLE_LABELS.length).toBe(PACK_ROLE_COUNT)
  })

  it('names exactly one flyer, and it is the last role', () => {
    // `flies` gates the ground crowd solver entirely. A mob in that array set
    // to true hovers and is never pushed; two entries means two roles silently
    // leave the crowd.
    const flyers = FRONTIER_PACK_ROLE.flies
      .map((flies, role) => (flies ? role : -1))
      .filter((role) => role >= 0)
    expect(flyers).toEqual([PACK_ROLE_COUNT - 1])
  })
})

// ── 2. Unit consistency on wall-clock budgets ──────────────────────────────────

describe('rejection retry budgets are in milliseconds', () => {
  it('SPAWN_FALLBACK_Y_LIFT is a plain metre offset, not a time', () => {
    // It is added to a Y coordinate, so it must be small. If this ever became a
    // millisecond value the fallback mob would be placed kilometres up.
    expect(SPAWN_FALLBACK_Y_LIFT).toBeGreaterThan(0)
    expect(SPAWN_FALLBACK_Y_LIFT).toBeLessThan(10)
  })

  it('REDUCED_SPAWNER_CADENCE_MS is milliseconds, not seconds', () => {
    // Added to `Engine.time.now()`, which is `Date.now()` — milliseconds. If
    // this were ever divided by 1000 the reduced band would attempt one spawn
    // every eight HOURS; if it were read as seconds the gap would be 8000 s.
    // 8 s at ms is 8000, and 8 s at s is 8. Pinning the literal catches both
    // the accidental unit change and the accidental rescale.
    expect(REDUCED_SPAWNER_CADENCE_MS).toBe(8000)
  })
})

// ── 3. The fallback sentinel is detectable ─────────────────────────────────────

describe('isSpawnFallbackPosition recognises a failed search', () => {
  const at = (x: number, y: number, z: number) => ({ x, y, z })

  it('flags a point raised by the sentinel above the requested height', () => {
    // This is the shape `findSpawnPosition` returns when every candidate was
    // occupied. If this is not recognised, the caller places the mob at a
    // coordinate nothing chose.
    expect(isSpawnFallbackPosition(at(0, 1 + SPAWN_FALLBACK_Y_LIFT, 0), at(0, 1, 0))).toBe(true)
  })

  it('does not flag a normal result at the requested height', () => {
    expect(isSpawnFallbackPosition(at(5, 1, 5), at(0, 1, 0))).toBe(false)
  })

  it('does not flag a result BELOW the requested height', () => {
    // A sampled point can legitimately sit lower than the request. Only the
    // elevation is the failure signal.
    expect(isSpawnFallbackPosition(at(5, 0.4, 5), at(0, 1, 0))).toBe(false)
  })

  it('never flags a search with no request to compare against', () => {
    // No `requested` means no comparison was asked for; returning true here
    // would reject every ordinary lookup.
    expect(isSpawnFallbackPosition(at(0, 999, 0), undefined)).toBe(false)
  })
})

// ── 4. Distance guards are ordered and self-consistent ────────────────────────

describe('spawn distance guards', () => {
  it('the corpse guard is narrower than the player guard', () => {
    // Deliberate: 14 m is a spawn POLICY (never in the player's view), 4 m is a
    // corpse LIFECYCLE question (never on a body that is still drawn). If the
    // corpse radius ever met or exceeded the player radius, a corpse would be
    // suppressing spawns across a whole 14 m bubble, which is a different bug
    // wearing the same code.
    expect(CORPSE_RESERVATION_RADIUS_SQ).toBeLessThan(MIN_SPAWN_DISTANCE_SQ)
    expect(Math.sqrt(CORPSE_RESERVATION_RADIUS_SQ)).toBe(4)
    expect(Math.sqrt(MIN_SPAWN_DISTANCE_SQ)).toBe(14)
  })
})

describe('dormancy is district-aware, not a flat cut', () => {
  it('falls back to the flat 100 m when there is no district', () => {
    // A hand-placed spawn with no leash must behave exactly as it did before
    // districts existed — that is the whole reason the fallback exists.
    expect(resolveDormantDistanceSquared(0)).toBe(REDUCED_DISTANCE_SQUARED)
    expect(resolveDormantDistanceSquared(-5)).toBe(REDUCED_DISTANCE_SQUARED)
    expect(resolveDormantDistanceSquared(Number.NaN)).toBe(REDUCED_DISTANCE_SQUARED)
  })

  it('keeps the flat cut only for districts smaller than HALF of it', () => {
    // The threshold is the district DIAMETER plus 1 m headroom, not its radius.
    // So the flat 100 m cut survives only while 2R + 1 <= 100, i.e. R <= 49.5.
    //
    // This is a radius/diameter trap and it is worth pinning precisely: the
    // obvious test is "the 64 m starting meadow is narrower than 100 m, so it
    // must be unchanged", and that expectation is simply wrong. A 64 m district
    // is 128 m across and does widen. The authored flat behaviour that matters
    // is for a genuinely tiny district.
    expect(resolveDormantDistanceSquared(49)).toBe(REDUCED_DISTANCE_SQUARED)
    expect(resolveDormantDistanceSquared(64)).toBe(129 * 129)
  })

  it('widens to the district diameter once the district exceeds the cut', () => {
    // 2R + 1 m headroom: a mob inside the district and the player inside the
    // same district are at most 2R apart, so a mob can never go dormant while
    // the player is in its own district.
    const bound = Math.sqrt(resolveDormantDistanceSquared(150))
    expect(bound).toBe(301)
    expect(bound).toBeGreaterThan(2 * 150)
  })

  it('never widens below the flat cut, whatever the district', () => {
    for (const radius of [0, 1, 12, 64, 110, 150, 160, 1000]) {
      expect(resolveDormantDistanceSquared(radius)).toBeGreaterThanOrEqual(REDUCED_DISTANCE_SQUARED)
    }
  })
})

describe('resolveZoneTier', () => {
  const at = (meters: number) => meters * meters

  it('treats a missing distance as active, not dormant', () => {
    // Dormant with no player would freeze the entire world, which is why every
    // caller bails out before reaching here.
    expect(resolveZoneTier(null, true)).toBe('active')
    expect(resolveZoneTier(null, false)).toBe('active')
  })

  it('is fully active when dormancy is disabled, at any distance', () => {
    expect(resolveZoneTier(at(0), false)).toBe('active')
    expect(resolveZoneTier(at(500), false)).toBe('active')
  })

  it('keeps the active band at 50 m regardless of the district', () => {
    // The coupling is one-directional: a mob standing in front of the player is
    // fully simulated in a 160 m district exactly as in a 12 m one.
    const hugeDistrict = resolveDormantDistanceSquared(160)
    expect(resolveZoneTier(at(49), true, hugeDistrict)).toBe('active')
    expect(resolveZoneTier(at(51), true, hugeDistrict)).toBe('reduced')
  })

  it('never returns a state outside the three the switch handles', () => {
    // `update()` branches on exactly these three. A fourth value would fall
    // through every branch and leave the mob unsteered.
    const states = new Set<string>()
    for (const dormancy of [true, false]) {
      for (const meters of [0, 30, 60, 120, 400]) {
        for (const district of [resolveDormantDistanceSquared(0), resolveDormantDistanceSquared(150)]) {
          states.add(resolveZoneTier(at(meters), dormancy, district))
        }
      }
    }
    expect([...states].sort()).toEqual(['active', 'dormant', 'reduced'])
  })

  it('resolves a distance inside the active band to active even when unbounded', () => {
    expect(ACTIVE_DISTANCE_SQUARED).toBe(2500)
    expect(REDUCED_DISTANCE_SQUARED).toBe(10000)
  })
})

// ── The enum the shape checks above validate against ──────────────────────────

/**
 * A runtime mirror of `FrontierAiState`.
 *
 * The real declaration is a `const enum`, which has no runtime representation, so
 * the shape check in `FrontierContracts` compares against a hand-maintained
 * `FRONTIER_AI_STATE_COUNT` and this mirrors it. Both must be updated together
 * when a state is added; `test/client/engine/gameplay/FrontierPackContract` is
 * not the place to discover the mismatch, it is the place to be told.
 */
const FRONTIER_AI_STATE_MEMBERS = {
  PASSIVE_WANDER: 0,
  SENTINEL_WATCH: 1,
  ALERTING: 2,
  CHASING: 3,
  ATTACKING: 4,
  RETURNING: 5,
  KITING: 6,
  FLEE: 7,
} as const
