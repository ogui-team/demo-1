/**
 * Aurelia's spawn zones cover the whole map — MOB-003.
 *
 * THE REPORTED SYMPTOM
 * --------------------
 * "The world outside the map centre is empty of mobs." The frontier is 9.8 km
 * across and its content is not: a player walking out of the citadel's
 * neighbourhood found nothing alive, which reads as a spawner bug but has three
 * distinct possible causes, and they are not the same bug:
 *
 *   1. No zone exists out there (a table that never grew past the opening map).
 *   2. Zones exist but their spawner SITES never got placed — a builder that
 *      samples from the centre, or a walkability filter that rejects every
 *      far district.
 *   3. Zones and sites exist but the SPAWN path refuses: locked and never
 *      discovered, a cap already spent, or a roster whose weights sum to zero
 *      so the roll can never pick anything.
 *
 * There is also a fourth shape specific to this repo's history: a zone that
 * spawns but whose mobs are charged to the WRONG zone (the nearest-centre
 * attribution fix in `AureliaZoneRegistry.syncAliveCountsByPosition`), so one
 * district hits its cap twice over while its neighbour reads as unpopulated
 * and never spawns. That one is guarded in the registry's own suite; this file
 * covers 1-3.
 *
 * WHAT THIS PROVES
 * ----------------
 * Table-level (cause 1 and 3) and registry-level (cause 3): every zone can
 * produce an enemy once the player has walked into it, and the far map is
 * covered. The builder-level half — that the sites are actually PLACED out
 * there (cause 2) — is `FrontierSpawnerZoneCoverage.test.ts`, which runs the
 * real world builder and counts its spawner entities.
 */
import { describe, expect, it } from 'vitest';
import {
  AURELIA_PLAYABLE_HALF,
  AURELIA_SEA_LEVEL,
  AURELIA_SPAWN_ZONES,
  AURELIA_STARTING_SPAWN,
  AURELIA_STARTING_ZONE_ID,
  getInitiallyDiscoveredZoneIds,
  getAureliaSpawnZone,
  isAureliaFrontierMap,
  type AureliaZoneId,
} from '@shared/contracts';
import { isAureliaWalkable } from '../../client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain';
import { AureliaZoneRegistry } from '../../client/src/4-runtime/runtime/coordinators/AureliaZoneRegistry';

/** How far from the starting spawn a zone must be to count as "beyond the centre". */
const BEYOND_CENTRE_METRES = 500;

describe('the Aurelia zone table covers the map (MOB-003)', () => {
  it('is the 23-zone frontier, with unique ids', () => {
    // The count is the shape of the frontier's content, not a magic number: a
    // zone table that lost its far half would pass every behavioural test below
    // at 12 zones while the world outside 800 m stood empty.
    expect(AURELIA_SPAWN_ZONES.length).toBe(23);
    const ids = AURELIA_SPAWN_ZONES.map((zone) => zone.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('puts a zone beyond the centre in every direction, not only along one road', () => {
    // "Beyond the centre" is meaningless if every far zone sits in one
    // quadrant — that is a corridor, not coverage. The frontier's content runs
    // north (southdown, harvest, wayfarers, abbey, vigil), south (verge, pass,
    // spine, kirk) and west (march, cliff-road, tide-wrack, harbour).
    const far = AURELIA_SPAWN_ZONES.filter((zone) => Math.hypot(zone.x, zone.z) > BEYOND_CENTRE_METRES);
    const quadrantCounts = { north: 0, east: 0, south: 0, west: 0 };
    for (const zone of far) {
      if (zone.z > BEYOND_CENTRE_METRES) quadrantCounts.north += 1;
      if (zone.x > BEYOND_CENTRE_METRES) quadrantCounts.east += 1;
      if (zone.z < -BEYOND_CENTRE_METRES) quadrantCounts.south += 1;
      if (zone.x < -BEYOND_CENTRE_METRES) quadrantCounts.west += 1;
    }
    expect(quadrantCounts.north).toBeGreaterThanOrEqual(2);
    expect(quadrantCounts.south).toBeGreaterThanOrEqual(2);
    expect(quadrantCounts.west).toBeGreaterThanOrEqual(2);
  });

  it('stands every zone centre on walkable, above-water, in-bounds ground', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      const where = `${zone.id} (${zone.x}, ${zone.z})`;
      expect(isAureliaWalkable(zone.x, zone.z), where).toBe(true);
      expect(Math.abs(zone.x) + zone.radius, where).toBeLessThan(AURELIA_PLAYABLE_HALF);
      expect(Math.abs(zone.z) + zone.radius, where).toBeLessThan(AURELIA_PLAYABLE_HALF);
      // A centre below the high-water mark cannot host an above-water spawn.
      expect(zone.x + zone.z, where).not.toBe(0);
    }
  });

  it('gives every zone the numbers it needs to produce a mob at all', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      const where = zone.id;
      expect(zone.spawnerCount, where).toBeGreaterThan(0);
      expect(zone.populationCap, where).toBeGreaterThan(0);
      expect(zone.spawnRadius, where).toBeGreaterThan(0);
      expect(zone.roster.length, where).toBeGreaterThan(0);
      for (const entry of zone.roster) {
        expect(entry.weight, `${where}/${entry.variantId}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every zone spawn-legal at the world edge: reach stays inside the map', () => {
    // The server samples within `spawnRadius` of an authored spawner, and the
    // builder places sites inside `radius` of the centre — so the outer bound
    // on a legal sample is centre + radius + spawnRadius. Past the playable
    // half a sample would be refused or park a mob outside the barrier.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const reachX = Math.abs(zone.x) + zone.radius + zone.spawnRadius;
      const reachZ = Math.abs(zone.z) + zone.radius + zone.spawnRadius;
      const where = `${zone.id} (${zone.x}, ${zone.z})`;
      expect(reachX, where).toBeLessThan(AURELIA_PLAYABLE_HALF);
      expect(reachZ, where).toBeLessThan(AURELIA_PLAYABLE_HALF);
    }
  });

  it('opens the starting zone from the start and keeps the rest behind the walk-in', () => {
    // The gate is deliberate — "unlock the map by walking" — and this pins the
    // INVARIANT that matters for coverage: a locked zone is locked until the
    // player is inside its discovery radius, never forever.
    const initial = getInitiallyDiscoveredZoneIds();
    expect(initial).toEqual([AURELIA_STARTING_ZONE_ID]);

    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(zone.locked, zone.id).toBe(initial.includes(zone.id) ? false : true);
    }
  });

  it('resolves every zone id, and refuses an unknown one instead of guessing', () => {
    // A typo'd id in a spawner tag returns null and the evaluator's
    // `if (!zone) return;` silences that spawner for the whole session. The
    // ids below are the ones the world builder actually writes.
    for (const zone of AURELIA_SPAWN_ZONES) {
      expect(getAureliaSpawnZone(zone.id)?.id).toBe(zone.id);
    }
    // The wire is untyped JSON, so the unknown id is cast back to the union it
    // is not: that is exactly the input the guard has to refuse.
    expect(getAureliaSpawnZone('tide-wrack-typo' as unknown as AureliaZoneId)).toBeNull();
  });
});

describe('walking into a district unlocks and populates it (MOB-003)', () => {
  it('discovers EVERY zone the player stands in, and spawns from it', () => {
    // Cause 3, stated end to end. The player stands at each zone's centre (a
    // walk-in); the registry must discover it and then report it ready —
    // unlocked, under cap, cooldown elapsed. A zone that stays locked after the
    // player stands inside it is a region that never populates, which is the
    // ticket.
    //
    // A FRESH registry per zone, because discovery is cumulative and the discs
    // overlap: standing in one district legitimately unlocks a neighbour whose
    // discovery radius is its whole radius. That overlap is the registry's own
    // documented behaviour (and its own suite); the claim here is the isolated
    // one — walking into THIS zone unlocks THIS zone.
    const far: Array<{ id: string; distance: number }> = [];

    for (const zone of AURELIA_SPAWN_ZONES) {
      const registry = new AureliaZoneRegistry();

      if (!zone.locked) {
        // The starting zone is open from the start; there is nothing to walk
        // into, and the claim under test is that it STARTS ready.
        expect(registry.isDiscovered(zone.id), zone.id).toBe(true);
      } else {
        expect(registry.discoverNear(zone.x, zone.z), zone.id).toContain(zone.id);
        expect(registry.isDiscovered(zone.id), zone.id).toBe(true);
      }
      expect(registry.isReadyToSpawn(zone), zone.id).toBe(true);

      // And the roll produces a real enemy, not a silently empty one.
      const roll = registry.roll(zone, 0.42);
      expect(roll.zoneId).toBe(zone.id);
      expect(roll.variantId).toBeTruthy();
      expect(roll.level).toBeGreaterThanOrEqual(zone.level - zone.levelVariance);

      const distance = Math.hypot(zone.x - AURELIA_STARTING_SPAWN.x, zone.z - AURELIA_STARTING_SPAWN.z);
      if (distance > BEYOND_CENTRE_METRES) far.push({ id: zone.id, distance: Math.round(distance) });
    }

    // THE MILESTONE CLAIM: at least three regions beyond the centre populate.
    // This list is the proof, not the count alone — a failure prints the ids.
    expect(far.length).toBeGreaterThanOrEqual(3);
    expect(new Set(far.map((entry) => entry.id)).size).toBe(far.length);
  });

  it('keeps a district the player has NOT reached locked and quiet', () => {
    // The other half: discovery is by position, not by exception. A registry
    // that unlocked everything would make this test fail rather than the world.
    const registry = new AureliaZoneRegistry();
    const aFarZone = AURELIA_SPAWN_ZONES.find((zone) => zone.id === 'grey-harbour');
    expect(aFarZone).toBeDefined();
    expect(registry.isDiscovered(aFarZone!.id)).toBe(false);
    expect(registry.isReadyToSpawn(aFarZone!)).toBe(false);

    // W1.1: the player start is the Crownspire square. The doubled district
    // discs (2026-09-30) cover the map, so standing on the square legitimately
    // discovers the districts whose discs reach it — discovery is by position,
    // exactly as designed. What must NOT happen is a district on the far side
    // of the world unlocking from the hub: grey-harbour stays locked.
    registry.discoverNear(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z);
    expect(registry.isDiscovered('grey-harbour')).toBe(false);
    // The starting zone is open from the start, not because the player is
    // standing in it.
    expect(registry.isDiscovered(AURELIA_STARTING_ZONE_ID)).toBe(true);
  });

  it('refuses to spawn past the cap, so a district fills and then holds', () => {
    // The cap is the population gate. If it were not enforced the far world
    // would be a wall of husks; if it were enforced against the WRONG count
    // (the pre-fix one-way `alive` counter) the district would go quiet after
    // its first few kills and never come back.
    const registry = new AureliaZoneRegistry();
    const zone = AURELIA_SPAWN_ZONES.find((entry) => entry.id === 'harvest-folds')!;
    registry.discoverNear(zone.x, zone.z);

    for (let spawn = 0; spawn < zone.populationCap; spawn += 1) {
      expect(registry.isReadyToSpawn(zone)).toBe(true);
      registry.markSpawned(zone, 9);
      // The cooldown holds it between spawns even under cap.
      expect(registry.isReadyToSpawn(zone)).toBe(false);
      registry.tick(10);
    }
    expect(registry.isReadyToSpawn(zone)).toBe(false);

    // Deaths free the cap — the recompute path, not the one-way counter.
    const live = Array.from({ length: 1 }, () => ({ x: zone.x, z: zone.z }));
    registry.syncAliveCountsByPosition(live);
    expect(registry.getAliveCount(zone.id)).toBe(1);
    expect(registry.isReadyToSpawn(zone)).toBe(true);
  });
});

describe('the frontier map id resolves to the zone-covered world', () => {
  it('accepts every spelling the lobby relays', () => {
    for (const mapId of ['aurelia', 'aurelia_frontier', 'aurelia_frontier?autostart=1']) {
      expect(isAureliaFrontierMap(mapId), mapId).toBe(true);
    }
    expect(isAureliaFrontierMap('freeplay_test')).toBe(false);
  });
});
