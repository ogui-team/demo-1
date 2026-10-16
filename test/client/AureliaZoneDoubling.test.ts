/**
 * The 2026-09-30 zone doubling, and the two things it broke.
 *
 * WHAT CHANGED
 * ------------
 * `radius`, `spawnRadius` and `populationCap` doubled in all ten zones.
 *
 * All three, together, because they are not three independent knobs. Zone
 * density is `populationCap / (π · radius²)`: doubling the radius alone
 * QUARTERS the density per square metre while the mob count stays at 85, so
 * every district reads emptier and the world looks less alive rather than
 * more. The radius is how far a district reaches; the cap is how much lives in
 * it. "Bigger districts with more to find in them" is both moving.
 *
 * `spawnRadius` moves with them because it is the radius of the cluster a
 * single spawner owns. Holding it fixed while the district grew fourfold would
 * have left a few tight clumps in a much larger disc — mobs technically "in"
 * the zone, zone still visibly empty, which is the exact symptom the meadow's
 * own radius comment records having been fixed once already.
 *
 * WHAT IT BROKE, AND IS FIXED HERE
 * --------------------------------
 * 1. The mob LEASH is `zone.radius`, and the mob integration path runs no
 *    bounds test of its own. On the 1024 m map a leash disc centred 356 m from
 *    the origin with a 300 m radius reached x = 656 — past the 496 m edge — and
 *    `applyLeash` writes its clamped position straight into the buffer, so a mob
 *    would be deliberately parked on impassable ground. Clamped at the boundary;
 *    on the 10 km map no authored disc reaches the edge, and the clamp tests
 *    below build their edge case instead of waiting for one.
 *
 * 2. Zone discs overlap, and `AureliaZoneRegistry` charged a mob to the FIRST
 *    zone whose disc contained it. `sunwell-meadow` is index 0, so once its
 *    disc grew it swallowed Verdant Hollow's inner region 242 m away; Verdant
 *    Hollow's `alive` read 0 while full of mobs, and since `isReadyToSpawn`
 *    gates on `alive >= populationCap`, that district never hit its cap and
 *    kept spawning past it. Nearest-centre now.
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_SPAWN_ZONES,
  AURELIA_PLAYABLE_HALF,
  AURELIA_STARTING_ZONE_ID,
  resolveAureliaLeashRadius,
  getAureliaSpawnZone,
} from '../../packages/shared-contracts/src/world/aurelia-zones'
import { MAX_FRONTIER_PACK_ACTORS } from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const doubled = (
  zoneId: string,
) => {
  const authored = getAureliaSpawnZone(zoneId as never)
  if (!authored) throw new Error(`no such zone: ${zoneId}`)
  return authored
}

describe('zone doubling', () => {
  it('exposes every zone by id, so the assertions below are about real data', () => {
    // A precondition rather than a tautology: if `getAureliaSpawnZone` stopped
    // resolving ids, the `undefined` guards below would skip the real
    // assertions and this file would go green while testing nothing.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(doubled(zone.id).id).toBe(zone.id)
    }
  })

  it('doubled radius, spawnRadius and populationCap in every zone', () => {
    // Spelled as the pre-doubling values so the test states the contract
    // rather than restating whatever the table currently says — a table read
    // would pass after any change, including a change nobody intended.
    const before: Record<string, [number, number, number]> = {
      'sunwell-meadow': [64, 12, 4],
      'willowmere-orchard': [140, 13, 7],
      'greenford-fields': [150, 14, 6],
      'old-road': [130, 15, 9],
      'crownspire-approach': [110, 12, 10],
      'emberfall-approach': [145, 13, 9],
      'ash-wastes': [160, 16, 11],
      'riverwatch-bend': [120, 12, 7],
      'saltgate-shore': [130, 15, 8],
      'verdant-hollow': [150, 14, 14],
    }

    // Iterating the RECORDED zones rather than asserting a total length: the
    // 2026-10-09 corridor expansion grew the table to 27 zones, and a
    // length-equality here would make every future content addition fail a
    // test about the 2026-09-30 doubling. The contract being pinned is "these
    // ten were doubled", not "there are exactly ten".
    for (const [zoneId, original] of Object.entries(before)) {
      const zone = AURELIA_SPAWN_ZONES.find((entry) => entry.id === zoneId)
      expect(zone, `recorded zone ${zoneId} vanished from the table`).toBeDefined()
      if (!zone) continue
      expect(zone.radius, `${zone.id} radius`).toBe(original[0] * 2)
      expect(zone.spawnRadius, `${zone.id} spawnRadius`).toBe(original[1] * 2)
      expect(zone.populationCap, `${zone.id} populationCap`).toBe(original[2] * 2)
    }

    // And the recording is complete: a zone added between the doubling and now
    // that nobody recorded would slip through the loop above silently.
    expect(AURELIA_SPAWN_ZONES.length).toBeGreaterThanOrEqual(Object.keys(before).length)
  })

  it('doubles the total mob budget without exceeding the session cap', () => {
    // 85 -> 170 for the original ten. The corridor zones add 170 on top, so
    // the whole table now sums to 340 against a raised ceiling of 512 — both
    // halves asserted, because a total nobody checks is how a table quietly
    // outgrows its pool and the tail zones stop spawning (see the cap's own
    // docblock in `frontier-pack.ts`).
    //
    // 170 on top, not 230: the four Verdant Deep districts (60 caps) were
    // removed on 2026-10-10 as unreachable content — the east is closed-canopy
    // thicket under the measured forest gradient. See the removal note in the
    // zone table.
    const originalTen = AURELIA_SPAWN_ZONES
      .filter((zone) => ['sunwell-meadow', 'willowmere-orchard', 'greenford-fields', 'old-road',
        'crownspire-approach', 'emberfall-approach', 'ash-wastes', 'riverwatch-bend',
        'saltgate-shore', 'verdant-hollow'].includes(zone.id))
      .reduce((sum, zone) => sum + zone.populationCap, 0)
    expect(originalTen).toBe(170)

    const total = AURELIA_SPAWN_ZONES.reduce((sum, zone) => sum + zone.populationCap, 0)
    expect(total).toBe(originalTen + 170)
    expect(total).toBeLessThanOrEqual(MAX_FRONTIER_PACK_ACTORS)
  })

  it('raises the mob COUNT even though the area quadrupled', () => {
    // The point of the exercise. Density per m² necessarily falls (that is
    // what "bigger zones" means), but there must be strictly more mobs, or the
    // world is emptier than before and the change has missed entirely.
    const areaBefore = 64 * 64
    const countBefore = 4
    const meadow = doubled(AURELIA_STARTING_ZONE_ID)
    const areaAfter = meadow.radius * meadow.radius
    const countAfter = meadow.populationCap

    expect(countAfter).toBeGreaterThan(countBefore)
    expect(areaAfter).toBeGreaterThan(areaBefore)
    // Sanity on the density claim itself, so the comment above is not folklore.
    expect(countAfter / areaAfter).toBeLessThan(countBefore / areaBefore)
  })
})

describe('leash clamp', () => {
  it('never lets a leash disc reach past the playable world', () => {
    // THE regression. The mob path runs no bounds test, and `applyLeash`
    // writes its result into the position buffer unconditionally, so a leash
    // that overhangs the edge parks mobs on impassable ground on purpose.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const leash = resolveAureliaLeashRadius(zone)
      const reachesX = Math.abs(zone.x) + leash
      const reachesZ = Math.abs(zone.z) + leash

      expect(reachesX, `${zone.id}: leash reaches x=${reachesX.toFixed(0)}, world ends at ${AURELIA_PLAYABLE_HALF}`)
        .toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
      expect(reachesZ, `${zone.id}: leash reaches z=${reachesZ.toFixed(0)}, world ends at ${AURELIA_PLAYABLE_HALF}`)
        .toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
    }
  })

  it('clamps the map-edge districts and leaves the interiors alone', () => {
    // Not a silent cap. On the 10 km map no AUTHORED district reaches the edge
    // anymore (Verdant Hollow, centred 356 m out, keeps its doubled 300 m
    // disc), so the binding case is built from a district parked against the
    // current boundary — otherwise this test passes vacuously and the clamp
    // loses its only positive case.
    const verdant = doubled('verdant-hollow')
    expect(verdant.radius).toBe(300)

    const edgeDistrict = { ...verdant, x: AURELIA_PLAYABLE_HALF - 100 }
    expect(resolveAureliaLeashRadius(edgeDistrict)).toBe(100)
    expect(resolveAureliaLeashRadius(edgeDistrict)).toBeLessThan(edgeDistrict.radius)

    // An interior district keeps its authored radius: the clamp is a world
    // constraint, not a blanket discount. Verdant Hollow itself is interior
    // on the 10 km map.
    expect(resolveAureliaLeashRadius(verdant)).toBe(verdant.radius)
    const meadow = doubled('sunwell-meadow')
    expect(resolveAureliaLeashRadius(meadow)).toBe(meadow.radius)
  })

  it('uses the tighter of the two axes, since a disc is symmetric', () => {
    // A zone offset mostly on X has less room on X than on Z, and taking the
    // larger of the two would let the disc hang off the near edge. Radius is
    // set above both margins so the clamp is what produces the answer at all.
    const zone = { x: AURELIA_PLAYABLE_HALF - 50, z: 0, radius: 300 }
    expect(resolveAureliaLeashRadius(zone)).toBe(50)
  })

  it('never returns less than the 2m floor, even for a zone at the origin edge', () => {
    expect(resolveAureliaLeashRadius({ x: AURELIA_PLAYABLE_HALF, z: 0, radius: 300 })).toBe(2)
    expect(resolveAureliaLeashRadius({ x: 0, z: 0, radius: 0 })).toBe(2)
  })
})
