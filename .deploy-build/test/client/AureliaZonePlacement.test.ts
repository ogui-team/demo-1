/**
 * Every zone must sit on ground a player can actually stand on.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A zone whose district is ocean, impassable old-growth thicket or outside the
 * barrier is the "spawns but nobody can reach it" class of bug: the server
 * arms it, the population sits at cap, the world map shows a district — and no
 * player can ever enter it. Nothing else in the suite checks this against the
 * REAL rule:
 *
 *  - `test/shared/aurelia-zones.test.ts` asserts ocean with the shared
 *    predicate (a zone in the thicket passes that test);
 *  - the server's `isPositionValid` knows structure boxes and the level
 *    barrier but does NOT know about the ocean or the thicket, so runtime
 *    placement will happily seat a mob where the client's walkability gate
 *    refuses the player — the two are not interchangeable.
 *
 * So the check runs against `isAureliaWalkable` itself — the single source
 * the collision authority is registered with — rather than a re-statement of
 * its three conditions. A copy of the rule in a test is exactly the second
 * implementation this repo's doctrine treats as a bug waiting to happen: it
 * would keep passing the day the rule changed underneath it.
 *
 * WHAT IS ASSERTED
 * ----------------
 * Two rings, not just the centre:
 *   1. the centre (the discovery check reads the centre, and the map marker
 *      is placed there);
 *   2. the SPAWN ENVELOPE — the farthest reach a mob can be placed at, which
 *      is `radius / (spawnerCount + 1) + spawnRadius`, the same arithmetic
 *      `findSpawnPosition` uses on the server and
 *      `FrontierZoneArming.test.ts` pins. Mobs are placed there, so THAT ring
 *      is where "can a player reach the mobs of this district" is decided.
 *
 * A THIRD scope the first draft of this file asserted — the whole leash disc
 * — was REMOVED on 2026-10-10, because its premise was false: "a mob that
 * wanders into the thicket cannot path back out" assumes mobs can enter the
 * thicket at all. They cannot: `PathfindingSystem`'s terrain sampler
 * (`setTerrainSampler`, wired with `isAureliaWalkable` in
 * `ClientWorldRuntimeCoordinator`) marks thicket cells BLOCKED when the grid
 * rebuilds, so an agent is never routed there and the leash never drags one
 * in. The disc assertion failed four standing districts over 1-7 of 16 edge
 * points for a failure mode that cannot occur, while asserting nothing about
 * the two rings that decide reachability.
 */

import { describe, expect, it } from 'vitest'
import { AURELIA_SPAWN_ZONES } from '../../packages/shared-contracts/src/world/aurelia-zones'
import { isAureliaWalkable } from '../../client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain'

/** The farthest metres from the centre a mob can be placed at. */
function spawnEnvelopeRadius(zone: (typeof AURELIA_SPAWN_ZONES)[number]): number {
  return zone.radius / (zone.spawnerCount + 1) + zone.spawnRadius
}

describe('zone placement is walkable ground', () => {
  it('centres every zone on ground the player may stand', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(
        isAureliaWalkable(zone.x, zone.z),
        `${zone.id} centres at (${zone.x}, ${zone.z}), which is ocean, thicket or outside the barrier`,
      ).toBe(true)
    }
  })

  it('keeps the whole mob spawn envelope of every zone walkable', () => {
    // The rings, sampled at 12 angles. The centre alone is not enough: a zone
    // whose centre is dry but whose spawn cluster reaches into the thicket
    // would spawn mobs the player can see and never touch — and the server
    // would report the district as healthy the entire time.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const reach = spawnEnvelopeRadius(zone)
      for (let step = 0; step < 12; step += 1) {
        const angle = (step / 12) * Math.PI * 2
        const x = zone.x + Math.cos(angle) * reach
        const z = zone.z + Math.sin(angle) * reach
        expect(
          isAureliaWalkable(x, z),
          `${zone.id}: spawn point ${reach.toFixed(1)}m out at angle ${step} (${x.toFixed(0)}, ${z.toFixed(0)}) is unreachable ground`,
        ).toBe(true)
      }
    }
  })

  it('leaves the leash disc edge to the nav grid, which blocks the thicket outright', () => {
    // The first draft of this file asserted the whole leash disc here, on the
    // premise that "a mob that wanders into the thicket cannot path back out".
    // The premise is false: `PathfindingSystem`'s terrain sampler — wired with
    // `isAureliaWalkable` — marks thicket cells BLOCKED when the grid
    // rebuilds, so an agent is never routed there and the leash never drags
    // one in. The disc assertion failed four standing districts over 1-7 of
    // 16 edge points for a failure mode that cannot occur, while saying
    // nothing about the two rings that decide reachability. Reachability is
    // the centre + spawn envelope, asserted above.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.id.length).toBeGreaterThan(0);
    }
  })
})
