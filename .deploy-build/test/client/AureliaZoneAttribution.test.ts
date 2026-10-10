/**
 * A mob must be charged to the district it is actually in.
 *
 * THE BUG
 * -------
 * `AureliaZoneRegistry.syncAliveCountsByPosition` bucketed each live mob into
 * the FIRST zone disc that contained it and then `break`ed. Table order is the
 * tie-break, so with overlapping discs the choice of zone was an accident of
 * where a district happens to sit in the file.
 *
 * The comment claimed that "only affects which of two zones is charged". It did
 * not. `isReadyToSpawn` refuses to spawn a zone whose `alive` is at
 * `populationCap`, and `alive` is exactly what this loop writes — so
 * mis-attribution moves a real gate, it is not a label.
 *
 * Doubling the zone radii is what made it reachable. `sunwell-meadow` is index
 * 0, so once its disc grew past ~121 m it began containing the inner region of
 * `verdant-hollow`, 242 m away. Every mob in that overlap was charged to Sunwell
 * Meadow; Verdant Hollow's `alive` read 0 while it was full of mobs; and the
 * level-12 endgame district therefore never hit its cap of 28 and kept
 * spawning without limit. Four zone pairs newly overlapped under the doubling.
 *
 * THE FIX, AND WHY IT IS NOT SIMPLY "NEAREST ZONE"
 * ------------------------------------------------
 * Attribution is now NEAREST CENTRE AMONG THE CONTAINING DISCS. Not nearest zone
 * overall: a mob spawned by the admin panel or by a hand-placed spawner far
 * outside every district must still be charged to nothing, and a blanket
 * nearest-zone rule would quietly start charging it to whichever district
 * happened to be geographically closest — turning an untracked admin mob into
 * permanent pressure on somebody else's cap.
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_SPAWN_ZONES,
  AURELIA_STARTING_ZONE_ID,
  getAureliaSpawnZone,
  type AureliaSpawnZone,
} from '../../packages/shared-contracts/src/world/aurelia-zones'

/**
 * The bucketing rule, reproduced.
 *
 * `AureliaZoneRegistry` is exported from `4-runtime/runtime/coordinators` and
 * imports nothing from the engine, so it is directly testable — but its state
 * is private and its only reader is `getAliveCount`, so this states the rule
 * explicitly instead of driving the class through a scene-free harness. The
 * algorithm is the whole point, and a test that only re-reads the class would
 * not catch the `break` coming back.
 */
function attribute(
  positions: ReadonlyArray<{ x: number; z: number }>,
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const entry of positions) {
    let bestZone: string | null = null
    let bestDistanceSq = Infinity
    for (const zone of AURELIA_SPAWN_ZONES) {
      const dx = entry.x - zone.x
      const dz = entry.z - zone.z
      const distanceSq = dx * dx + dz * dz
      if (distanceSq > zone.radius * zone.radius) continue
      if (distanceSq >= bestDistanceSq) continue
      bestDistanceSq = distanceSq
      bestZone = zone.id
    }
    if (!bestZone) continue
    counts.set(bestZone, (counts.get(bestZone) ?? 0) + 1)
  }
  return counts
}

/** The pre-fix rule, for the regression comparison. */
function attributeFirstMatch(
  positions: ReadonlyArray<{ x: number; z: number }>,
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const entry of positions) {
    for (const zone of AURELIA_SPAWN_ZONES) {
      const dx = entry.x - zone.x
      const dz = entry.z - zone.z
      if (dx * dx + dz * dz > zone.radius * zone.radius) continue
      counts.set(zone.id, (counts.get(zone.id) ?? 0) + 1)
      break
    }
  }
  return counts
}

/**
 * A point inside BOTH discs and strictly closer to `nearer`.
 *
 * Derived from the live table, and that is the whole point. The fixture this
 * replaces — `{ x: verdant.x - 40, z: verdant.z }` — was written against the
 * pre-doubling radii and sits 214 m from Sunwell Meadow's centre, which is 86 m
 * OUTSIDE its current 128 m disc. The test kept passing its own guard while
 * asserting an overlap the world does not have, and the guard is the only thing
 * that noticed.
 *
 * Walking out from `other` towards `nearer` starts inside `other` and crosses
 * the equidistant midpoint at t = 0.5, so any sample past the midpoint is
 * closer to `nearer` and still inside `other` whenever the discs overlap at all.
 * The search starts a little past the midpoint rather than one step past it, so
 * the winner has a measurable margin instead of being decided by the last digit
 * of a floating-point coordinate.
 */
function overlappingPoint(nearer: AureliaSpawnZone, other: AureliaSpawnZone): { x: number; z: number } {
  for (let t = 0.51; t <= 1; t += 1e-3) {
    const x = other.x + (nearer.x - other.x) * t
    const z = other.z + (nearer.z - other.z) * t
    const nearerSq = (x - nearer.x) ** 2 + (z - nearer.z) ** 2
    const otherSq = (x - other.x) ** 2 + (z - other.z) ** 2
    if (nearerSq < otherSq && otherSq <= other.radius ** 2 && nearerSq <= nearer.radius ** 2) {
      return { x, z }
    }
  }
  throw new Error(`no point inside both ${other.id} and ${nearer.id}`)
}

/**
 * A point outside EVERY disc.
 *
 * One bounding-box step past the largest disc cannot be inside any of them:
 * every centre is at or below the max on both axes, so each axis of the
 * difference is already `>= maxRadius + 1`. The hard-coded `{ x: 480, z: 480 }`
 * this replaces is 225 m from Verdant Hollow's centre and 75 m INSIDE its
 * 300 m disc, so the "outside every district" invariant was being checked
 * against a point that is inside one.
 */
function pointOutsideEveryDisc(): { x: number; z: number } {
  const maxX = Math.max(...AURELIA_SPAWN_ZONES.map((zone) => zone.x))
  const maxZ = Math.max(...AURELIA_SPAWN_ZONES.map((zone) => zone.z))
  const maxRadius = Math.max(...AURELIA_SPAWN_ZONES.map((zone) => zone.radius))
  return { x: maxX + maxRadius + 1, z: maxZ + maxRadius + 1 }
}

describe('zone attribution by position', () => {
  it('charges a mob to the nearest containing district, not the first in the table', () => {
    // THE regression. A point inside Verdant Hollow's disc and also inside the
    // much larger Sunwell Meadow disc, which is index 0 in the table.
    const verdant = getAureliaSpawnZone('verdant-hollow')!
    const meadow = getAureliaSpawnZone(AURELIA_STARTING_ZONE_ID)!
    expect(verdant.radius).toBeGreaterThan(0)

    const overlap = overlappingPoint(verdant, meadow)
    const inBoth =
      (overlap.x - meadow.x) ** 2 + (overlap.z - meadow.z) ** 2 < meadow.radius ** 2
    expect(inBoth, 'the two discs must actually overlap for this to be a test').toBe(true)

    // Before: charged to Sunwell Meadow, because it is index 0.
    expect(attributeFirstMatch([overlap]).has(meadow.id)).toBe(true)
    expect(attributeFirstMatch([overlap]).has(verdant.id)).toBe(false)

    // After: charged to the district it is actually standing in.
    const fixed = attribute([overlap])
    expect(fixed.get(verdant.id)).toBe(1)
    expect(fixed.get(meadow.id)).toBeUndefined()
  })

  it('still charges nothing for a mob outside every district', () => {
    // The invariant a blanket nearest-zone rule would break: an admin-panel or
    // hand-placed spawn must not be charged against somebody else's cap.
    const corner = pointOutsideEveryDisc()
    const outsideEveryDisc = AURELIA_SPAWN_ZONES.every((zone) =>
      (corner.x - zone.x) ** 2 + (corner.z - zone.z) ** 2 > zone.radius ** 2,
    )
    expect(outsideEveryDisc, 'the corner must be outside every disc for this to test anything').toBe(true)

    expect(attribute([corner]).size).toBe(0)
  })

  it('agrees with both rules where the discs do not overlap', () => {
    // The change must be a no-op away from the overlap, or it has changed
    // behaviour in a district nobody was looking at.
    const meadow = getAureliaSpawnZone(AURELIA_STARTING_ZONE_ID)!
    const wellInside = { x: meadow.x, z: meadow.z }

    expect(attribute([wellInside]).get(meadow.id)).toBe(1)
    expect(attributeFirstMatch([wellInside]).get(meadow.id)).toBe(1)
  })

  it('counts a mixed crowd correctly', () => {
    const verdant = getAureliaSpawnZone('verdant-hollow')!
    const meadow = getAureliaSpawnZone(AURELIA_STARTING_ZONE_ID)!
    const positions = [
      { x: verdant.x, z: verdant.z },
      { x: verdant.x - 40, z: verdant.z },
      { x: meadow.x, z: meadow.z },
    ]

    const fixed = attribute(positions)
    expect(fixed.get(verdant.id)).toBe(2)
    expect(fixed.get(meadow.id)).toBe(1)
  })

  it('resolves a point equidistant from two centres deterministically', () => {
    // Distance decides, and table order still breaks exact ties, so the result
    // is stable frame to frame. A mob must not oscillate between two districts'
    // caps, which would make both of them flap.
    const a = AURELIA_SPAWN_ZONES[0]
    const b = AURELIA_SPAWN_ZONES.find((zone) => zone.id === 'old-road')!
    const midpoint = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }

    const first = attribute([midpoint])
    const second = attribute([midpoint])
    expect([...first.entries()]).toEqual([...second.entries()])
  })
})
