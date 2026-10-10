import { describe, expect, it } from 'vitest';
import {
  ensureWalkableFloor,
  FALLBACK_FLOOR_HALF_EXTENT,
  GROUND_FLOOR_HALF_THICKNESS,
  GROUND_FLOOR_TOP_Y,
} from '../../packages/shared-contracts/src/world/map-floor';
import { getMapCollisionLayout as serverLayout } from '../../server/src/collision/MapCollisionData';
import { getMapCollisionLayout as clientLayout } from '../../client/src/3-network/network/MapCollisionData';

interface Box {
  id: string;
  position: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
}

const authoredFloor = (halfWidth: number, halfDepth: number): Box => ({
  id: 'ground_floor',
  position: { x: 0, y: -0.5, z: 0 },
  halfExtents: { x: halfWidth, y: 0.5, z: halfDepth },
});

const crate = (): Box => ({
  id: 'crate',
  position: { x: 4, y: 0.875, z: 4 },
  halfExtents: { x: 0.875, y: 0.875, z: 0.875 },
});

describe('ensureWalkableFloor', () => {
  it('leaves a map that already has a floor completely untouched', () => {
    // The no-op is the load-bearing case: all four originally authored arenas
    // ship exactly this box, so the guarantee must not add a second slab over
    // them — that would be a new object in every debug overlay and a second
    // candidate for every floor query.
    const boxes = [authoredFloor(40, 40), crate()];
    const result = ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, boxes);

    expect(result.synthesizedFloor).toBe(false);
    expect(result.boxes).toHaveLength(2);
    expect(result.boxes[0]).toEqual(authoredFloor(40, 40));
  });

  it('derives the floor from bounds, matching the authored geometry exactly', () => {
    const result = ensureWalkableFloor({ halfWidth: 58, halfDepth: 58 }, [crate()]);

    expect(result.synthesizedFloor).toBe(true);
    expect(result.usedFallbackFootprint).toBe(false);
    expect(result.boxes).toHaveLength(2);
    // Same shape as every authored arena: top at y=0, footprint 2 x bounds.
    expect(result.boxes[1]).toEqual(authoredFloor(58, 58));
    expect(result.boxes[1]!.position.y + result.boxes[1]!.halfExtents.y).toBe(GROUND_FLOOR_TOP_Y);
    expect(result.boxes[1]!.halfExtents.y).toBe(GROUND_FLOOR_HALF_THICKNESS);
  });

  it('honours a non-square footprint', () => {
    const result = ensureWalkableFloor({ halfWidth: 14, halfDepth: 30 }, []);

    expect(result.boxes[0]).toEqual(authoredFloor(14, 30));
  });

  it('still floors a map with no bounds, and says the footprint is a fallback', () => {
    // The `drift_bomb_debug_map` case. With no floor the player falls out of the
    // world, which is total and silent; a small known-good arena is strictly
    // better, PROVIDED the map id shows up as needing an authored entry.
    const result = ensureWalkableFloor(null, []);

    expect(result.synthesizedFloor).toBe(true);
    expect(result.usedFallbackFootprint).toBe(true);
    expect(result.boxes[0]).toEqual(authoredFloor(FALLBACK_FLOOR_HALF_EXTENT, FALLBACK_FLOOR_HALF_EXTENT));
  });

  it('recognises a floor that is not named ground_floor', () => {
    // Identity by geometry, not by id: an authored map may name its floor
    // anything, and an id-only rule would silently add a second slab over it.
    const boxes: Box[] = [{ ...authoredFloor(40, 40), id: 'terrain_slab' }];
    const result = ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, boxes);

    expect(result.synthesizedFloor).toBe(false);
    expect(result.boxes).toHaveLength(1);
  });

  it('accepts a raised or sunken walkable surface near the origin', () => {
    for (const top of [-0.5, 0, 0.5]) {
      const boxes: Box[] = [{
        id: 'rock_ledge',
        position: { x: 0, y: top - 1, z: 0 },
        halfExtents: { x: 20, y: 1, z: 20 },
      }];
      expect(ensureWalkableFloor({ halfWidth: 20, halfDepth: 20 }, boxes).synthesizedFloor).toBe(false);
    }
  });

  it('does not mistake a small platform or a tall wall for the ground', () => {
    const platform: Box[] = [{
      id: 'platform',
      position: { x: 0, y: -0.5, z: 0 },
      halfExtents: { x: 1.5, y: 0.5, z: 1.5 },
    }];
    expect(ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, platform).synthesizedFloor).toBe(true);

    const wall: Box[] = [{
      id: 'wall',
      position: { x: 0, y: 2, z: 0 },
      halfExtents: { x: 40, y: 0.5, z: 1 },
    }];
    expect(ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, wall).synthesizedFloor).toBe(true);
  });

  it('is idempotent — flooring twice adds nothing the second time', () => {
    const once = ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, []);
    const twice = ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, once.boxes);

    expect(twice.synthesizedFloor).toBe(false);
    expect(twice.boxes).toHaveLength(1);
  });

  it('is deterministic for the same input', () => {
    // Collision is authority. A layout that varied per call would make the same
    // shot resolve differently twice.
    const bounds = { halfWidth: 24, halfDepth: 24 };
    const boxes = [crate()];
    expect(ensureWalkableFloor(bounds, boxes)).toEqual(ensureWalkableFloor(bounds, boxes));
  });

  it('does not mutate the array it was given', () => {
    const boxes: Box[] = [crate()];
    ensureWalkableFloor({ halfWidth: 40, halfDepth: 40 }, boxes);
    expect(boxes).toHaveLength(1);
  });
});

describe('every launchable map has a walkable floor', () => {
  // The map ids the launcher actually defaults to, plus the authored arenas.
  // This is the regression: `drift_bomb_debug_map` and `rts_test_arena` were both
  // absent from `mapColliders.json`, so their layouts came back empty and the
  // player fell through a world they could see the floor of.
  const MAP_IDS = [
    'freeplay_test',
    'map_default',
    'forest_arena',
    'horde_arena',
    'rts_test_arena',
    'drift_bomb_debug_map',
  ];

  it.each(MAP_IDS)('%s serves a floor whose top is the walking plane', mapId => {
    for (const layout of [clientLayout(mapId, 'floor-test'), serverLayout(mapId, 'floor-test')]) {
      const floors = layout.boxes.filter(box => Math.abs(
        box.position.y + box.halfExtents.y - GROUND_FLOOR_TOP_Y,
      ) <= 1e-6 && box.halfExtents.x >= 2 && box.halfExtents.z >= 2);

      expect(floors.length, `${mapId} has no walkable floor`).toBeGreaterThan(0);
    }
  });

  it.each(MAP_IDS)('%s gives client and server the same floor', mapId => {
    const client = clientLayout(mapId, 'parity-test').boxes;
    const server = serverLayout(mapId, 'parity-test').boxes;

    // The two sides disagreeing about the floor is the worst outcome available:
    // a client standing on ground the server's authority does not know about is a
    // player falling through a wall, which is exactly what the collider
    // handshake exists to prevent.
    const clientFloors = client.filter(box => box.id === 'ground_floor');
    const serverFloors = server.filter(box => box.id === 'ground_floor');

    expect(clientFloors.length).toBe(serverFloors.length);
    expect(clientFloors[0]).toEqual(serverFloors[0]);
  });

  it.each(MAP_IDS)('%s floors at the map bounds the launcher declared', mapId => {
    const layout = clientLayout(mapId, 'bounds-test');

    // Every authored arena relates floor to bounds as exactly 2x, and the two
    // new entries follow it. If this drifts, the floor either does not reach the
    // walls or overhangs them.
    expect(layout.bounds).not.toBeNull();
    const floor = layout.boxes.find(box => box.id === 'ground_floor');
    expect(floor?.halfExtents.x).toBe(layout.bounds?.halfWidth);
    expect(floor?.halfExtents.z).toBe(layout.bounds?.halfDepth);
  });

  it('floors an unknown map id instead of serving an empty world', () => {
    // Reachable with any string the lobby relays. Previously `{ boxes: [] }`.
    for (const layout of [clientLayout('no_such_map', 'x'), serverLayout('no_such_map', 'x')]) {
      expect(layout.boxes.length).toBeGreaterThan(0);
      expect(layout.boxes.some(box => box.id === 'ground_floor')).toBe(true);
    }
  });

  it('still serves the frontier its authored buildings and no invented slab', () => {
    // The frontier is 1024 m of analytic terrain with `blocksMovement: false`. A
    // flat floor synthesized into it would be a 992 m slab lying across hills,
    // so it must be exempt — and it must still describe itself.
    const layout = serverLayout('aurelia_frontier', 'frontier-test');

    expect(layout.boxes.length).toBeGreaterThan(0);
    expect(layout.boxes.some(box => box.id === 'ground_floor')).toBe(false);
    expect(layout.blocksMovement).toBe(false);
  });

  it('leaves the frontier exempt on every spelling of its id', () => {
    for (const mapId of ['aurelia_frontier', 'aurelia', 'aurelia_frontier_debug']) {
      expect(serverLayout(mapId, 'frontier-test').boxes.some(box => box.id === 'ground_floor')).toBe(false);
    }
  });
});