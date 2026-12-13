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
  AURELIA_PLAYABLE_HALF,
  AURELIA_SPAWN_ZONES,
  AURELIA_STARTING_SPAWN,
  AURELIA_STARTING_ZONE_ID,
  getAureliaSpawnZone,
  getInitiallyDiscoveredZoneIds,
  pickZoneEnemy,
  rollZoneLevel,
} from '../../packages/shared-contracts/src/world/aurelia-zones'
import {
  getAureliaWalkableSurfaceHeightAt,
  isAureliaOceanAt,
} from '../../packages/shared-contracts/src/spatial/aurelia-terrain'
import { MAX_FRONTIER_PACK_ACTORS } from '../../packages/shared-contracts/src/gameplay/frontier-pack'
import { AureliaZoneRegistry, isInsideZoneDiscoveryRadius } from '../../packages/shared-contracts/src/world/aurelia-zone-registry'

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
    // runtime is asked to hold at once. If this exceeds
    // MAX_FRONTIER_PACK_ACTORS the TAIL zones are clamped away in table order
    // and the world is quietly less populated than authored — the cap and the
    // table have to move together, which is why this asserts against the real
    // constant rather than a literal that would go stale on the next raise.
    const total = AURELIA_SPAWN_ZONES.reduce((sum, zone) => sum + zone.populationCap, 0)
    expect(total).toBeLessThanOrEqual(MAX_FRONTIER_PACK_ACTORS)
  })

  it('places every zone centre inside the playable half', () => {
    // A centre outside the barrier is a zone that never arms a reachable mob,
    // and the symptom is an empty district rather than an error. Asserted
    // against the SHARED barrier constant rather than a literal: this table
    // was written when the map was 1024 m and the literal read 496, which
    // silently became a stale number the day the world grew to 10 km — a
    // boundary test pinning the wrong boundary passes just as greenly.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(Math.abs(zone.x), `${zone.id} x`).toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
      expect(Math.abs(zone.z), `${zone.id} z`).toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
    }
  })

  it('places every zone centre on ground that is not open ocean', () => {
    // The west corridor runs to x = -3150, 350 m short of the ocean basin at
    // x = -3500. The old assertion here (`x > -496 && x < 430`) encoded the
    // 1024 m map's two blocked regions as absolutes; on the 10 km map both
    // edges moved with the world, and a stale copy of a moved boundary is
    // worse than no check — it passes on the very placement it exists to
    // reject. Ocean is asked of the real shared predicate; the deep-forest
    // thicket's rule lives client-side and is asserted against the real
    // `isAureliaWalkable` in `test/client/AureliaZonePlacement.test.ts`,
    // so neither half is a reimplementation.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(
        isAureliaOceanAt(zone.x, zone.z),
        `${zone.id} centres on open ocean at (${zone.x}, ${zone.z})`,
      ).toBe(false)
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

  it('starts the player on the Crownspire square, not at a mob-zone centre', () => {
    // W1.1 split two decisions the table used to weld together. The starting
    // ZONE is still `sunwell-meadow` (first district discovered, waypoint on
    // the road), but the player START is the dedicated `AURELIA_STARTING_SPAWN`
    // anchor on the square in front of the citadel gate. The property that
    // matters — and the one that fails if the spawn is ever re-derived from
    // `AURELIA_SPAWN_ZONES[0]` again — is that the anchor is NOT any zone
    // centre: reordering the mob table must never move the player start.
    const zone = getAureliaSpawnZone(AURELIA_STARTING_ZONE_ID)
    expect(zone).not.toBeNull()
    expect(AURELIA_STARTING_ZONE_ID).toBe('sunwell-meadow')

    for (const candidate of AURELIA_SPAWN_ZONES) {
      expect(
        AURELIA_STARTING_SPAWN.x === candidate.x && AURELIA_STARTING_SPAWN.z === candidate.z,
        `AURELIA_STARTING_SPAWN must not sit on the ${candidate.id} mob-zone centre`,
      ).toBe(false)
    }
  })

  it('stands the starting spawn on walkable ground inside the Crownspire safe rim', () => {
    // Two properties, and both are load-bearing:
    //
    // 1. Walkable, above the sea, and outside the curtain wall (z = 44, depth
    //    2.6, outer face ≈ 45.3) — a spawn inside the wall would be inside the
    //    keep's sealed courtyard, the soft-lock the anchors docblock records.
    // 2. Inside the `crownspire` safe-zone rim (radius 92 around the keep,
    //    `FRONTIER_SAFE_ZONES` in FrontierContracts). The square sits inside
    //    it, which is what keeps the hub mob-free even though the doubled
    //    `crownspire-approach` and `greenford-fields` zone DISCS cover it —
    //    the pack spawner refuses slots inside a safe-zone rim. The existing
    //    `crownspire-gate` respawn anchor (0, 66) already relies on the same
    //    rim; the spawn is no different.
    const { x, z } = AURELIA_STARTING_SPAWN
    expect(z).toBeGreaterThan(45.3)
    expect(Math.abs(x)).toBeLessThanOrEqual(4)
    expect(isAureliaOceanAt(x, z)).toBe(false)
    expect(getAureliaWalkableSurfaceHeightAt(x, z)).toBeGreaterThan(5)
    expect(Math.hypot(x, z)).toBeLessThanOrEqual(92)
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

describe('isInsideZoneDiscoveryRadius (the quest_reach_zone adjudication test)', () => {
  it('is true at the zone centre and false a kilometre away', () => {
    const zone = AURELIA_SPAWN_ZONES.find((candidate) => candidate.locked) ?? AURELIA_SPAWN_ZONES[0]
    expect(isInsideZoneDiscoveryRadius(zone, zone.x, zone.z)).toBe(true)
    expect(isInsideZoneDiscoveryRadius(zone, zone.x + 5000, zone.z + 5000)).toBe(false)
  })

  it('falls back to the spawn radius when discoveryRadius is 0', () => {
    const zone = AURELIA_SPAWN_ZONES.find((candidate) => candidate.discoveryRadius === 0)
    if (!zone) return
    expect(isInsideZoneDiscoveryRadius(zone, zone.x + zone.radius - 1, zone.z)).toBe(true)
    expect(isInsideZoneDiscoveryRadius(zone, zone.x + zone.radius + 1, zone.z)).toBe(false)
  })

  it('agrees with the stateful registry discovery it was extracted from', () => {
    // A locked zone, a fresh registry, a player at its centre: discoverNear
    // must newly-discover exactly the zones the pure predicate admits.
    const zone = AURELIA_SPAWN_ZONES.find((candidate) => candidate.locked) ?? AURELIA_SPAWN_ZONES[0]
    const registry = new AureliaZoneRegistry()
    const discovered = registry.discoverNear(zone.x, zone.z)
    expect(discovered).toContain(zone.id)
    for (const id of discovered) {
      const found = AURELIA_SPAWN_ZONES.find((candidate) => candidate.id === id)
      expect(found).toBeDefined()
      expect(isInsideZoneDiscoveryRadius(found!, zone.x, zone.z)).toBe(true)
    }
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
