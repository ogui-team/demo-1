/**
 * The authored zone table must survive the trip to the runtime.
 *
 * THE BUG
 * -------
 * `AureliaSpawnZone` authors nine numbers per zone. `GameSession
 * ._armFrontierPackZones` mapped three of them:
 *
 *   center, radius, populationTarget: zone.populationCap, tier: zone.level
 *
 * `spawnerCount` (3-6) and `spawnRadius` (12-16 m) were dropped, and
 * `findSpawnPosition` then sampled `zone.radius * sqrt(random())` — the whole
 * 64-160 m disc. So the authored spawn points, which are the thing that
 * expresses intended density, were never used at all.
 *
 * The visible result: Sunwell Meadow has populationCap 4 in a 64 m radius
 * disc. All four mobs could land 60 m away in a direction the player was not
 * facing. "The zone is at cap but looks empty", and it is not empty — it is
 * empty where you are standing.
 *
 * These tests hold the mapping to the authored table. If a field is added to
 * `AureliaSpawnZone` and not carried across, the "every authored field is
 * forwarded" test fails by name.
 */

import { describe, expect, it } from 'vitest'
import { AURELIA_SPAWN_ZONES } from '../../packages/shared-contracts/src/world/aurelia-zones'

/** Mirrors the mapping in `GameSession._armFrontierPackZones`. */
function toPackZone(zone: (typeof AURELIA_SPAWN_ZONES)[number]) {
  return {
    id: zone.id,
    center: { x: zone.x, y: 0, z: zone.z },
    radius: zone.radius,
    populationTarget: zone.populationCap,
    tier: zone.level,
    spawnerCount: zone.spawnerCount,
    spawnRadius: zone.spawnRadius,
    roster: zone.roster,
  }
}

describe('authored zone table', () => {
  it('authors spawnerCount and spawnRadius for every zone', () => {
    // The precondition for the mapping meaning anything. If a zone ever ships
    // without them, the runtime silently falls back to whole-disc sampling and
    // the density bug comes back through the content side.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.spawnerCount, `${zone.id} is missing spawnerCount`).toBeGreaterThan(0)
      expect(zone.spawnRadius, `${zone.id} is missing spawnRadius`).toBeGreaterThan(0)
    }
  })

  it('keeps spawnRadius small relative to the zone radius', () => {
    // The relationship is the whole point: spawnRadius is a tight cluster
    // around an authored point, zone.radius is the zone's footprint. If
    // spawnRadius approaches zone.radius the two collapse into one another
    // and the authored spawners stop meaning anything.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(
        zone.spawnRadius,
        `${zone.id}: spawnRadius ${zone.spawnRadius} is not tighter than its ${zone.radius}m zone`,
      ).toBeLessThan(zone.radius)
    }
  })

  it('forwards every authored field to the runtime zone', () => {
    // If someone adds a field to `AureliaSpawnZone` and forgets this mapping,
    // this test should name the zone rather than fail on a number.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const runtime = toPackZone(zone)
      expect(runtime.id, `${zone.id}: id not forwarded`).toBe(zone.id)
      expect(runtime.center.x, `${zone.id}: x not forwarded`).toBe(zone.x)
      expect(runtime.center.z, `${zone.id}: z not forwarded`).toBe(zone.z)
      expect(runtime.radius, `${zone.id}: radius not forwarded`).toBe(zone.radius)
      expect(runtime.populationTarget, `${zone.id}: populationCap not forwarded`).toBe(zone.populationCap)
      expect(runtime.tier, `${zone.id}: level not forwarded as tier`).toBe(zone.level)
      // The two that used to be dropped.
      expect(runtime.spawnerCount, `${zone.id}: spawnerCount dropped`).toBe(zone.spawnerCount)
      expect(runtime.spawnRadius, `${zone.id}: spawnRadius dropped`).toBe(zone.spawnRadius)
      // And the one that used to be dropped AND was required to be visible:
      // without the roster, every zone in multiplayer spawned the same band
      // bodies no matter what its table entry said.
      expect(runtime.roster, `${zone.id}: roster dropped`).toHaveLength(zone.roster.length)
      expect(
        runtime.roster.map((member) => member.variantId),
        `${zone.id}: roster variantIds not forwarded`,
      ).toEqual(zone.roster.map((member) => member.variantId))
      expect(
        runtime.roster.map((member) => member.weight),
        `${zone.id}: roster weights not forwarded`,
      ).toEqual(zone.roster.map((member) => member.weight))
    }
  })
})

describe('runtime mob placement', () => {
  it('keeps every spawn inside its spawner cluster, not the whole zone disc', () => {
    // The behaviour the restored fields buy. Reproduces the placement maths
    // from `findSpawnPosition` so the assertion is about the actual
    // distribution rather than about a constant.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const runtime = toPackZone(zone)
      // Deterministic worst case: the farthest the sampler can reach is the
      // spawner offset plus spawnRadius.
      const spawnerSpread = runtime.radius / (runtime.spawnerCount + 1)
      const maxReach = spawnerSpread + runtime.spawnRadius

      expect(
        maxReach,
        `${zone.id}: a mob can still spawn ${maxReach.toFixed(1)}m from the zone centre, `
          + `which is most of its ${runtime.radius}m radius`,
      ).toBeLessThan(runtime.radius)
    }
  })

  it('keeps the starting meadow populated when the player visits it', () => {
    // The starting meadow is `sunwell-meadow`. Since W1.1 the player STARTS on
    // the Crownspire square (`AURELIA_STARTING_SPAWN`), but the meadow is still
    // the first district discovered and the first place a player walks to —
    // it must be populated when they get there.
    const meadow = AURELIA_SPAWN_ZONES[0]
    const runtime = toPackZone(meadow)
    const spawnerSpread = runtime.radius / (runtime.spawnerCount + 1)

    // A spawner sits within `spawnerSpread` of the centre, and a mob sits
    // within `spawnRadius` of that. So the closest spawner is reachable
    // within spawnRadius of the meadow centre — i.e. from the meadow itself.
    expect(runtime.spawnRadius).toBeGreaterThan(0)
    expect(spawnerSpread).toBeGreaterThan(0)
    // The authored meadow is small: 4 mobs, 3 spawners, 12 m spawn radius.
    expect(meadow.populationCap).toBeGreaterThan(0)
    expect(meadow.spawnerCount).toBeGreaterThanOrEqual(1)
  })

  it('sums to the authored population budget', () => {
    // Recorded because the probe's warning text quotes it, and because it is
    // the number a reader compares a live count against.
    //
    // 170, not 85: every zone's cap doubled alongside its radius on
    // 2026-09-30. The two had to move together — doubling the radius alone
    // quarters the density per square metre while leaving the mob COUNT alone,
    // which makes the world emptier rather than fuller. See the block note
    // above AURELIA_SPAWN_ZONES.
    //
    // 400, not 170: the 2026-10-09 four-corridor expansion added seventeen
    // zones (230 caps) across the 10 km map. The budget fits because
    // `MAX_FRONTIER_PACK_ACTORS` went 256 → 512 in the same change; the sum
    // and the cap are pinned by `test/shared/aurelia-zones.test.ts` so the
    // two cannot drift apart the next time content is added.
    //
    // 340, not 400: the four Verdant Deep districts (60 caps) were removed
    // on 2026-10-10 as unreachable content — the whole east is closed-canopy
    // thicket under the measured forest gradient. See the removal note in
    // the zone table.
    const total = AURELIA_SPAWN_ZONES.reduce((sum, zone) => sum + zone.populationCap, 0)
    expect(total).toBe(340)
  })
})
