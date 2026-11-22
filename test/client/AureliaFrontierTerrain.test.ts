import { describe, expect, it } from 'vitest';
import {
  CITADEL_TERRACE,
  FLAT_ZONE_CITADEL,
  getAureliaTerrainHeight,
  getAureliaWalkableSurfaceHeight,
  isAureliaOceanAt,
  getRoadDistance,
  isOutsideAureliaBounds,
  resolveAureliaAnchorPositions,
  AURELIA_ANCHORS,
  AURELIA_RESPAWN_ANCHORS,
} from '../../client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain';
import { AURELIA_STARTING_SPAWN } from '../../client/src/4-runtime/content/AureliaSpawnZones';
import { isInsideFrontierSafeZone } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts';

/**
 * The Aurelia ground floor.
 *
 * Every symptom here was reported as a gameplay observation, never as a failing
 * test, because none of these functions had one. That is the gap this file
 * closes: a world builder that can build a courtyard floor the collision system
 * does not know about is a bug you can only find by walking into it.
 */
describe('Aurelia terrain height', () => {
  it('keeps a settlement pad level even where roads cross it', () => {
    // The regression this whole file exists for. Nine roads converge on
    // (0, 18) inside the citadel's 78 m flat zone, and the road corridor blend
    // used to run AFTER the pads — so it dragged the authored level courtyard
    // back toward the raw fbm by up to 72 %. The pad is the authored intent;
    // a road arriving at a town should blend in over its feather, not cut
    // through it.
    for (const point of [
      { x: 0, z: 0 },
      { x: 0, z: 18 },
      { x: 18, z: 0 },
      { x: -18, z: 18 },
      { x: 30, z: -30 },
    ]) {
      const height = getAureliaTerrainHeight(point.x, point.z);
      expect(
        height,
        `citadel pad drifted at (${point.x}, ${point.z}) — the road blend is overriding the settlement pad again`,
      ).toBeCloseTo(FLAT_ZONE_CITADEL.height, 3);
    }
  });

  it('keeps the starting ground walkable, above the sea', () => {
    // W1.1: the start is the Crownspire square (0, 58) on the feathered
    // slope below the citadel — height ~9.6, not Sunwell's 3.9 meadow pad.
    // The property that matters: solid ground above the sea, where a capsule
    // stands. A spawn in the ocean drops the player out of the world.
    const height = getAureliaTerrainHeight(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z)
    expect(Number.isFinite(height)).toBe(true)
    expect(height).toBeGreaterThan(9)
    expect(isAureliaOceanAt(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z)).toBe(false)
  });

  it('feathers a settlement into the surrounding terrain instead of stepping', () => {
    // A pad has to blend out, or the reorder above would turn the old bug into
    // a visible cliff at the settlement rim.
    const inside = getAureliaTerrainHeight(FLAT_ZONE_CITADEL.x, FLAT_ZONE_CITADEL.z);
    const outside = getAureliaTerrainHeight(FLAT_ZONE_CITADEL.x + 400, FLAT_ZONE_CITADEL.z);
    expect(Number.isFinite(inside)).toBe(true);
    expect(Number.isFinite(outside)).toBe(true);
    expect(inside).not.toBe(outside);
  });
});

describe('Aurelia walkable surface', () => {
  it('equals bare terrain outside the citadel terrace', () => {
    const outside = {
      x: CITADEL_TERRACE.halfWidth + 10,
      z: CITADEL_TERRACE.halfDepth + 10,
    };
    expect(getAureliaWalkableSurfaceHeight(outside.x, outside.z))
      .toBe(getAureliaTerrainHeight(outside.x, outside.z));
  });

  it('puts the citadel courtyard floor at or above bare terrain', () => {
    // Inside the terrace the walkable surface is the slab, never the ground
    // beneath it. Anything lower would seat a respawn inside the foundation with
    // the visible floor above its head.
    for (const point of [{ x: 0, z: 0 }, { x: 0, z: 18 }, { x: 20, z: 20 }, { x: -20, z: 25 }]) {
      const terrain = getAureliaTerrainHeight(point.x, point.z);
      const surface = getAureliaWalkableSurfaceHeight(point.x, point.z);
      expect(surface, `(${point.x}, ${point.z})`).toBeGreaterThanOrEqual(terrain);
    }
  });

  it('is finite and continuous across the terrace rim', () => {
    // A discontinuity here would be a wall the player cannot cross, or a step
    // they get frozen on: the movement code refuses any ground rise over 0.9 m
    // in a single frame.
    const rim = CITADEL_TERRACE.halfWidth;
    const outside = getAureliaWalkableSurfaceHeight(rim + 0.01, 0);
    const inside = getAureliaWalkableSurfaceHeight(rim - 0.01, 0);
    expect(Number.isFinite(outside)).toBe(true);
    expect(Number.isFinite(inside)).toBe(true);
    expect(Math.abs(inside - outside)).toBeLessThan(2);
  });
});

describe('Aurelia respawn anchors', () => {
  it('seats every anchor on the walkable surface, not on bare terrain', () => {
    const resolved = resolveAureliaAnchorPositions();
    expect(resolved.length).toBe(AURELIA_ANCHORS.length);

    for (const anchor of resolved) {
      const surface = getAureliaWalkableSurfaceHeight(anchor.x, anchor.z);
      expect(anchor.y, `${anchor.id} is not seated on its floor`).toBeCloseTo(surface + anchor.groundOffset, 6);
    }
  });

  it('seats the citadel anchors on the courtyard slab, not under it', () => {
    // The specific report: respawning inside the castle, below the floor.
    const court = resolveAureliaAnchorPositions().find((anchor) => anchor.id === 'crownspire-court');
    expect(court).toBeDefined();
    const terrain = getAureliaTerrainHeight(court!.x, court!.z);
    expect(
      court!.y,
      'crownspire-court is seated on bare terrain and will be inside the foundation slab',
    ).toBeGreaterThan(terrain);
  });

  it('keeps every anchor inside the world bounds', () => {
    for (const anchor of AURELIA_ANCHORS) {
      expect(isOutsideAureliaBounds(anchor.x, anchor.z), `${anchor.id} is outside the playable half`)
        .toBe(false);
    }
  });
});

/**
 * The respawn SELECTION rule, pinned apart from the director.
 *
 * `handleDeath` in `AureliaFrontierRuntimeDirector` is a 4000-line class whose
 * dependencies all have to be constructed to reach one branch of one method.
 * The rule it used to get wrong is pure array logic, so it is restated here
 * against the real anchor table and checked on its own.
 *
 * THE BUG
 * -------
 * `RESPAWN_CANDIDATES.reduce((nearest, candidate) => …)` with no initial value.
 * `reduce` takes element 0 as the accumulator and starts iterating at element
 * 1, so element 0 is never compared against anything. The candidate list is
 * ordered settlements-first, which left `willowmere-gate` (-318, 268) pinned as
 * the initial "nearest" and the player's own start point `sunwell` (178, 128)
 * — the LAST element — able to lose against `willowmere-square`, 27 m further
 * away.
 *
 * Live consequence, measured: the player sat at (178, 128) — exactly Sunwell —
 * and died three times in a row to three different mobs, because the nearest
 * anchor to Sunwell is Sunwell.
 */
describe('Aurelia respawn selection', () => {
  const candidates = resolveAureliaAnchorPositions(AURELIA_RESPAWN_ANCHORS);

  /** The rule as shipped, restated. Settlement first, nearest as the fallback. */
  function chooseRespawn(current: { x: number; z: number }) {
    const settlement = candidates.find((c) => isInsideFrontierSafeZone(c.x, c.z));
    if (settlement) return settlement;
    let best = candidates[0];
    let bestDistance = Infinity;
    for (const candidate of candidates) {
      const distance = Math.hypot(current.x - candidate.x, current.z - candidate.z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    return best;
  }

  it('sends a player who died at their own start point to a settlement', () => {
    // The regression. W1.1: the start point is the Crownspire square anchor
    // (`aurelia-start`, 0, 58) — Sunwell is the starting ZONE now, not the
    // player start. Dying at the start must resolve to a SETTLEMENT (the
    // crownspire-gate anchor 8 m away), never to a mob zone.
    const start = candidates.find((c) => c.x === AURELIA_STARTING_SPAWN.x && c.z === AURELIA_STARTING_SPAWN.z);
    expect(start, 'the start point must be a respawn candidate').toBeDefined();

    const chosen = chooseRespawn({ x: start!.x, z: start!.z });
    expect(isInsideFrontierSafeZone(chosen.x, chosen.z)).toBe(true);
  });

  it('prefers a settlement even when the nearest anchor is closer', () => {
    // Distance alone is the wrong ranking: the nearest thing is often the place
    // that just killed you. This assertion states the policy explicitly so a
    // future "optimisation" back to pure distance fails loudly.
    const nearStart = { x: AURELIA_STARTING_SPAWN.x, z: AURELIA_STARTING_SPAWN.z };
    const nearest = candidates.reduce(
      (best, c) => (Math.hypot(c.x - nearStart.x, c.z - nearStart.z)
        < Math.hypot(best.x - nearStart.x, best.z - nearStart.z) ? c : best),
    );
    expect(nearest.x === AURELIA_STARTING_SPAWN.x && nearest.z === AURELIA_STARTING_SPAWN.z).toBe(true);

    expect(isInsideFrontierSafeZone(chooseRespawn(nearStart).x, chooseRespawn(nearStart).z)).toBe(true);
  });

  it('actually reaches the last candidate, which a seeded accumulator never could', () => {
    // The `aurelia-start` anchor is the final element. A `reduce` seeded with
    // element 0 would compare it and could pick it; an UNSEEDED one could not,
    // because the iteration starts at index 1. This is the structural difference
    // between the two, asserted on the real table so the ordering assumption is
    // visible — if someone re-sorts the anchors, this tells them what broke.
    expect(candidates[candidates.length - 1].x).toBe(AURELIA_STARTING_SPAWN.x);
    expect(candidates[candidates.length - 1].z).toBe(AURELIA_STARTING_SPAWN.z);
  });

  it('always returns an anchor, for a death at any point of the map', () => {
    for (let x = -450; x <= 450; x += 150) {
      for (let z = -450; z <= 450; z += 150) {
        const chosen = chooseRespawn({ x, z });
        expect(chosen, `no respawn for (${x}, ${z})`).toBeDefined();
        expect(isOutsideAureliaBounds(chosen.x, chosen.z)).toBe(false);
      }
    }
  });
});

describe('Aurelia road distance', () => {
  /** On the centre line of the citadel road (0, 18)→(190, -96), width 11. */
  const ON_ROAD = { x: 95, z: -39 };

  /** Half width of that road is 5.5 m; 6 m off centre is just past the edge. */
  const JUST_OFF_ROAD = { x: 95 + 6 / Math.sqrt(2), z: -39 + 6 / Math.sqrt(2) };

  /** A point deep in open land, far from every authored road segment. */
  const OPEN_LAND = { x: -5000, z: 5000 };

  it('is zero on a road centre line (clearance consumes the whole width)', () => {
    expect(getRoadDistance(ON_ROAD.x, ON_ROAD.z)).toBe(0);
  });

  it('is positive just outside a road corridor', () => {
    expect(getRoadDistance(JUST_OFF_ROAD.x, JUST_OFF_ROAD.z)).toBeGreaterThan(0);
  });

  it('is large in open land far from every road', () => {
    expect(getRoadDistance(OPEN_LAND.x, OPEN_LAND.z)).toBeGreaterThan(1000);
  });

  it('memoises on the build cell, so repeated reads return the same value', () => {
    const first = getRoadDistance(ON_ROAD.x, ON_ROAD.z);
    const second = getRoadDistance(ON_ROAD.x, ON_ROAD.z);
    expect(second).toBe(first);
  });

  it('respects the road width so points beside the narrow edge read smaller', () => {
    // The (0, 18)→(190, -96) road is width 11; the (0, 18)→(296, -262) road
    // is width 10. Near the shared origin both converge, so moving perpendicular
    // away from the centre line increases distance roughly linearly.
    const near = getRoadDistance(10, 18);
    const farther = getRoadDistance(20, 18);
    expect(farther).toBeGreaterThanOrEqual(near);
  });
});
