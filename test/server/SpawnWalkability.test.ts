/**
 * A PLAYER MUST BE ABLE TO LEAVE THEIR OWN SPAWN POINT.
 *
 * THE INVARIANT
 * ----------------
 * For every map the server can host, and every default spawn point on it,
 * a player standing there must be able to take one movement step. This is
 * the precondition for every other movement claim — a player who cannot
 * leave spawn cannot walk, cannot chase, cannot escape, and cannot be
 * corrected by reconciliation, and nothing anywhere reports an error.
 *
 * WHY THIS IS A TEST AND NOT A COMMENT
 * ---------------------------------------
 * It was measured, not inferred. Over two real sockets against the real
 * server, holding forward for 40 inputs produced an authoritative velocity
 * of exactly `0,0,0` and zero displacement on `map_default` and
 * `forest_arena`, while `aurelia_frontier` moved 0.1 m per step. The
 * difference was not the input path — the acks advanced per player on both
 * maps — it was the collision capsule.
 *
 * THE DEFECT
 * --------------
 * `MovementRuntime` handed `resolveMovement` the standing capsule
 * half-height, and that half-height was `PLAYER_EYE_HEIGHT` (1.65) — a
 * CAMERA offset standing in for a collision dimension. The arena maps
 * author their ground floor as a slab spanning y −1 … 0 and place every
 * spawn at y = 1, which is the CENTRE convention: a capsule of
 * half-height 1 rests exactly on the slab's top face. At 1.65 the
 * capsule's underside reaches y = −0.65, the slab counts as an obstacle
 * the player is standing inside, `isPositionValid` returns false for
 * every candidate, and `resolveMovement` returns the current position.
 *
 * The frontier escaped by accident: `aurelia_frontier` sets
 * `blocksMovement: false`, so its static boxes never reach the movement
 * test at all. That is why the frontier played and the arenas did not,
 * and why this looked like a multiplayer bug rather than a collision one.
 *
 * WHAT THIS ASSERTS, AND WHAT IT DELIBERATELY DOES NOT
 * --------------------------------------------------------
 * It asserts the walkability of the AUTHORED spawn points through the real
 * `CollisionAuthoritySystem` and the real `CollisionHelpers.resolveMovement`
 * — the same two functions the server tick calls. It does not assert that a
 * player walks a particular distance, and it does not build a fake
 * collision world: a fake would agree with itself about where the floor is.
 *
 * WHAT THIS FILE ALSO CATCHES
 * -----------------------------
 * A spawn point authored INSIDE a collision box is the same defect from the
 * other end, and this file caught one on its first run. `horde_arena`'s
 * generic ring handed its first point to the origin, which is the centre of
 * the authored `hazard_center` disc (4.5 m radius). The server re-seats
 * outward through `findNearbyValidSpawn`, so nobody is soft-locked — but the
 * data was wrong and the fallback pass was doing work it should not have to.
 * The fix was to the spawn table, not to the test: the ring now omits the
 * origin. The case below asserts that no authored spawn sits inside a box.
 *
 * MUTATION CHECK
 * ----------------
 * Reintroducing the eye-height-as-half-height (pass
 * `PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT` as the standing half-height) fails
 * every arena-map case below, because every spawn on those maps sits inside
 * the ground slab under that reading.
 */

import { describe, expect, it } from 'vitest';
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem';
import { CollisionHelpers } from '../../server/src/session/CollisionHelpers';
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts';
import { PHYSICS_CONSTANTS } from '../../server/src/PhysicsConstants';

/**
 * Every map the server will host. The six are the authored entries in
 * `client/src/assets/mapColliders.json`; `aurelia_frontier` is served by
 * the `isAureliaFrontierMap` predicate and has no JSON entry of its own.
 */
const HOSTABLE_MAPS = [
  'freeplay_test',
  'map_default',
  'forest_arena',
  'horde_arena',
  'rts_test_arena',
  'drift_bomb_debug_map',
  'aurelia_frontier',
] as const;

const RADIUS = PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS;
const STANDING_HALF_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
const CROUCH_HALF_HEIGHT = PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT;

/** One forward step at yaw 0 — the smallest possible "I can walk". */
const FORWARD_STEP = { x: 0, y: 0, z: -0.1 };

describe('every default spawn point is a position a player can walk away from', () => {
  it('uses a standing capsule that is taller than the crouched one', () => {
    // The invariant the fix rests on. If these two cross, the standing
    // capsule is no longer the standing capsule and every case below is
    // measuring a different body than the one the maps were authored for.
    expect(STANDING_HALF_HEIGHT).toBeGreaterThan(CROUCH_HALF_HEIGHT);
    // And it is a collision dimension, not a camera offset: the eye height
    // is strictly taller, and that gap is what used to sink the capsule
    // below the ground it stood on.
    expect(STANDING_HALF_HEIGHT).toBeLessThan(PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT);
  });

  for (const mapId of HOSTABLE_MAPS) {
    it(`${mapId}: every spawn point admits a movement step`, () => {
      const authority = new CollisionAuthoritySystem(mapId, 'spawn-walkability');
      const spawns = getDefaultSpawnPointsForMap(mapId);

      // The precondition every other movement claim leans on: the map has
      // spawn points at all. An empty list here would make the loop below
      // vacuously green, which is the "a test that cannot fail" shape.
      expect(spawns.length, `${mapId} has no default spawn points`).toBeGreaterThan(0);

      for (const spawn of spawns) {
        const label = `spawn (${spawn.x.toFixed(2)}, ${spawn.y.toFixed(2)}, ${spawn.z.toFixed(2)})`;

        // Standing still must be legal. A spawn point the server itself
        // refuses is a spawn point the player is pinned at.
        expect(
          authority.isPositionValid(spawn, RADIUS, undefined, STANDING_HALF_HEIGHT),
          `${mapId} ${label} is not a valid standing position`,
        ).toBe(true);

        // And moving must be possible. `resolveMovement` returns the
        // CURRENT position when it has no legal candidate, so "did not move"
        // is the exact signature of the defect — not a wall, not a block,
        // a total absence of candidates.
        const stepped = CollisionHelpers.resolveMovement(
          'spawn-walkability',
          spawn,
          FORWARD_STEP,
          RADIUS,
          authority,
          STANDING_HALF_HEIGHT,
        );
        const moved = Math.hypot(stepped.x - spawn.x, stepped.z - spawn.z);
        expect(
          moved,
          `${mapId} ${label} cannot take a forward step (moved ${moved.toFixed(4)} m)`,
        ).toBeGreaterThan(0);
      }
    });
  }

  it('still refuses a position inside a wall, so walkability is not a blanket relaxation', () => {
    // The reason this test is worth having: if the fix had been "make
    // isPositionValid always return true", every case above would be green
    // and the collision system would be gone. A wall must still veto.
    const authority = new CollisionAuthoritySystem('map_default', 'wall-check');
    const wall = authority.getStaticLayout().boxes.find((box) => box.id === 'north_wall');

    // A wall's own centre is maximally inside it.
    if (wall) {
      expect(
        authority.isPositionValid(wall.position, RADIUS, undefined, STANDING_HALF_HEIGHT),
        'the centre of a wall must be invalid',
      ).toBe(false);
    }

    // And far outside the world boundary is invalid regardless of boxes.
    const bounds = authority.getStaticLayout().bounds;
    if (bounds) {
      expect(
        authority.isPositionValid(
          { x: bounds.halfWidth + 1, y: 1, z: 0 },
          RADIUS,
          undefined,
          STANDING_HALF_HEIGHT,
        ),
        'outside the world boundary must be invalid',
      ).toBe(false);
    }
  });
});
