/**
 * The Aurelia zone table, as the SERVER sees it.
 *
 * Phase 3 moved this table from the client to `shared-contracts` so the server
 * could stop hard-coding `tier: 1`. These tests pin the properties that move
 * depended on, because a drift here is invisible until someone plays: the
 * server would be spawning level-1 grunts in a level-12 district and nothing
 * would look broken, it would just be wrong.
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_SPAWN_ZONES,
  AURELIA_STARTING_SPAWN,
  AURELIA_STARTING_ZONE_ID,
  getAureliaSpawnZone,
  getInitiallyDiscoveredZoneIds,
  pickZoneEnemy,
  rollZoneLevel,
} from '../../packages/shared-contracts/src/world/aurelia-zones'

describe('AURELIA_SPAWN_ZONES', () => {
  it('has unique zone ids', () => {
    const ids = AURELIA_SPAWN_ZONES.map((zone) => zone.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('starts exactly one zone unlocked', () => {
    // "One spawn point in the middle, the rest unlock by walking" is the whole
    // opening design. Two unlocked zones means the player is mobbed in two
    // districts before they have moved, which is the bug this count guards.
    const unlocked = AURELIA_SPAWN_ZONES.filter((zone) => !zone.locked)
    expect(unlocked).toHaveLength(1)
    expect(unlocked[0].id).toBe(AURELIA_STARTING_ZONE_ID)
  })

  it('gives every zone a level the pack runtime can act on', () => {
    // `rollArchetype` branches on tier: <= 2 is low, <= 4 is low/mid, above is
    // mid/high, and elite chance is zero at tier 1. A zone with level 0 would
    // spawn the easiest archetype and read as a difficulty, not a bug.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.level).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(zone.level)).toBe(true)
    }
  })

  it('has a population cap the pack runtime can honour', () => {
    // `populationTarget` comes straight from this. A cap of 0 would arm a zone
    // that never spawns, and a cap above the mob budget would be clamped in
    // silence.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.populationCap).toBeGreaterThan(0)
    }
  })

  it('sums its caps under the simulation ceiling', () => {
    // The session arms one zone per authored zone, so the sum is what the pack
    // runtime is asked to hold at once. If this ever exceeds 256 the tail zones
    // are clamped away and the world is quietly less populated than authored.
    const total = AURELIA_SPAWN_ZONES.reduce((sum, zone) => sum + zone.populationCap, 0)
    expect(total).toBeLessThanOrEqual(256)
  })

  it('places every zone centre inside the playable half', () => {
    // A centre outside the barrier is a zone that never arms a reachable mob,
    // and the symptom is an empty district rather than an error.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(Math.abs(zone.x)).toBeLessThanOrEqual(496)
      expect(Math.abs(zone.z)).toBeLessThanOrEqual(496)
    }
  })

  it('places every zone centre on walkable ground', () => {
    // Aurelia's blocked regions: ocean west, old-growth east past x=430, and
    // the level barrier. A centre in one of them means mobs spawn in a spot the
    // player can never stand, which is the "spawns but nobody can reach it"
    // class of bug.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.x).toBeGreaterThan(-496)
      expect(zone.x).toBeLessThan(430)
    }
  })

  it('gives every zone a non-empty roster', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.roster.length).toBeGreaterThan(0)
      for (const entry of zone.roster) {
        expect(entry.weight).toBeGreaterThan(0)
      }
    }
  })

  it('starts the player at the starting zone centre', () => {
    // Derived on purpose, so the two cannot disagree. A start point that
    // drifts from its zone is a player who spawns outside the one district
    // that is unlocked.
    const zone = getAureliaSpawnZone(AURELIA_STARTING_ZONE_ID)
    expect(zone).not.toBeNull()
    expect(AURELIA_STARTING_SPAWN.x).toBe(zone!.x)
    expect(AURELIA_STARTING_SPAWN.z).toBe(zone!.z)
  })
})

describe('rollZoneLevel', () => {
  it('stays inside the zone band', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      for (const random01 of [0, 0.25, 0.5, 0.75, 0.999]) {
        const level = rollZoneLevel(zone, random01)
        expect(level).toBeGreaterThanOrEqual(1)
        expect(level).toBeLessThanOrEqual(zone.level + zone.levelVariance)
      }
    }
  })

  it('is deterministic', () => {
    const zone = AURELIA_SPAWN_ZONES[0]
    expect(rollZoneLevel(zone, 0.42)).toBe(rollZoneLevel(zone, 0.42))
  })

  it('clamps a low zone with high variance to at least 1', () => {
    // A meadow at level 1 with variance 1 can roll 0.5-1.5; rounding must not
    // produce level 0, which the pack runtime has no archetype for.
    const meadow = getAureliaSpawnZone('sunwell-meadow')!
    expect(rollZoneLevel(meadow, 0)).toBeGreaterThanOrEqual(1)
  })
})

describe('pickZoneEnemy', () => {
  it('returns an entry from the zone roster', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      for (const random01 of [0, 0.5, 0.999]) {
        const picked = pickZoneEnemy(zone, random01)
        expect(zone.roster).toContain(picked)
      }
    }
  })

  it('is deterministic', () => {
    const zone = AURELIA_SPAWN_ZONES[0]
    expect(pickZoneEnemy(zone, 0.31)).toEqual(pickZoneEnemy(zone, 0.31))
  })
})

describe('getInitiallyDiscoveredZoneIds', () => {
  it('returns the unlocked zones and nothing else', () => {
    const ids = getInitiallyDiscoveredZoneIds()
    expect(ids).toEqual(
      AURELIA_SPAWN_ZONES.filter((zone) => !zone.locked).map((zone) => zone.id),
    )
  })
})
