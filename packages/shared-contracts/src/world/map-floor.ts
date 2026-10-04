/**
 * THE WALKABLE-FLOOR RULE
 * =======================
 * One guarantee, one implementation, both consumers.
 *
 * WHY THIS IS HERE
 * ----------------
 * The player's position is resolved against collision boxes. A box counts as a
 * floor when its TOP sits at or just below the player's feet. With no such box
 * there is nothing to stand on, and the failure is total and silent: the player
 * falls through the world forever. It throws nothing, reports nothing, and looks
 * exactly like a map that simply has no ground — which is what every generated
 * map looked like until this rule existed.
 *
 * `drift_bomb_debug_map` is the worked example. It is drift bomb's own map id
 * (`GameLaunchCoordinator`), absent from `mapColliders.json`, so the layout came
 * back `{ bounds: null, boxes: [] }`. Its builder draws a 160x160 displaced
 * terrain mesh — visual only, no collider — so the player could see ground and
 * fall through it.
 *
 * WHY IT LIVES HERE AND NOT IN EITHER `MapCollisionData`
 * -----------------------------------------------------
 * There are two of those: `client/src/3-network/network/MapCollisionData.ts` and
 * `server/src/collision/MapCollisionData.ts`, and they already disagree — the
 * server's serves the frontier's authored buildings and a `blocksMovement` flag
 * the client's does not have. A floor rule written into both would be a third
 * thing to keep in sync, and the two sides disagreeing about the floor is the
 * worst possible outcome: a client that stands on ground the server does not know
 * about is players falling through walls on the server's authority, which is
 * precisely the class of bug the collider handshake exists to prevent.
 *
 * So: one rule, called by both, in the package both already depend on.
 *
 * WHY THE SYNTHESIS IS SAFE
 * -------------------------
 * The generated floor is not a new convention. All four authored arenas already
 * ship exactly this box: centre `y = -0.5`, `size.y = 1`, so the TOP is at
 * `y = 0`, and a footprint of exactly `2 x bounds`. Verified against
 * `mapColliders.json`:
 *
 *   freeplay_test  bounds 14x14  ->  floor 28x28
 *   map_default    bounds 40x40  ->  floor 80x80
 *   horde_arena    bounds 24x24  ->  floor 48x48
 *   forest_arena   bounds 58x58  ->  floor 116x116
 *
 * So on every map that ships today this function is a NO-OP — it detects the
 * existing `ground_floor` and returns the layout untouched. It exists to make
 * the invariant explicit and to stop the next map from having to remember it.
 *
 * THE MAPS THAT HAD TO BE AUTHORED, not just floored
 * --------------------------------------------------
 * `drift_bomb_debug_map` and `rts_test_arena` are the two ids the launcher
 * defaults to (`GameLaunchCoordinator`) that were absent from
 * `mapColliders.json`. Both now carry real entries, because the fallback
 * footprint is a claim about neither of them:
 *
 *   drift_bomb_debug_map  built by `buildFlatTestMap`; `EDITOR_TERRAIN_SIZE` is
 *                         160, so the authored floor is 160x160 (half 80).
 *   rts_test_arena        `buildRTSTestMap` draws a 110x110 ground with a 116 m
 *                         perimeter centred on +/-58, so the floor is 116x116
 *                         (half 58) and the walls sit exactly on its edge — the
 *                         relationship `freeplay_test` already has.
 *
 * That prose lives HERE rather than in `mapColliders.json` on purpose. The
 * config's `checksum` goes onto the wire in the collision-authority handshake
 * and a mismatch refuses the session (`MultiplayerClient`, "Collision authority
 * checksum mismatch"), so that file is a fingerprint: a comment in it would
 * change the hash without changing a single collider, and would lock a
 * matching client out of a matching server over a doc edit.
 */

export interface WalkableFloorBounds {
  halfWidth: number;
  halfDepth: number;
}

export interface WalkableFloorBox {
  id: string;
  position: { x: number; y: number; z: number };
  halfExtents: { x: number; y: number; z: number };
}

/** The walkable surface sits at `y = 0`; the slab hangs below it. */
export const GROUND_FLOOR_TOP_Y = 0;

/** Half the slab's thickness. 1 m thick in total, matching every authored arena. */
export const GROUND_FLOOR_HALF_THICKNESS = 0.5;

/**
 * Footprint served to a map that declares neither bounds nor a floor.
 *
 * A map in this state is a map id nobody authored — a lobby-relayed string, a
 * `scripted:` id, a typo. It previously got `{ bounds: null, boxes: [] }`, i.e.
 * no floor and no boundary, and the player fell out of the world. This is the
 * bootstrap arena's footprint (`freeplay_test`, the layout
 * `CollisionAuthoritySystem` loads in its constructor), so an unrecognised map
 * degrades to "a small known-good arena" rather than to "no world".
 *
 * It is a floor, not a claim that the map IS this arena: `onSynthesizedFloor`
 * reports every map it fires for, so the set of ids relying on it is observable
 * rather than a silent fallback nobody knows to go and author.
 */
export const FALLBACK_FLOOR_HALF_EXTENT = 14;

/**
 * Does this box already provide a walkable surface near the origin?
 *
 * GEOMETRY, not the box id. An authored map may legitimately call its floor
 * something else, and a rule that only recognised the literal id
 * `ground_floor` would quietly add a SECOND slab over a map that already had
 * one — which is a z-fight on the collision side and a new object to reason
 * about in every debug overlay.
 *
 * The test is deliberately loose on width (a quarter of the span it would need
 * to cover is still "the ground", e.g. a bridge or a platform) and tight on
 * height (the top must be within `GROUND_TOP_TOLERANCE_Y` of the walking
 * plane), because the expensive mistake is missing a real floor, not admitting
 * one twice.
 */
const GROUND_TOP_TOLERANCE_Y = 0.6;

/** Half-extent below which a near-origin slab is a platform, not the ground. */
const GROUND_MIN_FOOTPRINT = 2;

function providesWalkableSurface(box: WalkableFloorBox): boolean {
  const top = box.position.y + box.halfExtents.y;
  if (Math.abs(top - GROUND_FLOOR_TOP_Y) > GROUND_TOP_TOLERANCE_Y) {
    return false;
  }
  return box.halfExtents.x >= GROUND_MIN_FOOTPRINT && box.halfExtents.z >= GROUND_MIN_FOOTPRINT;
}

export interface EnsureWalkableFloorResult<TBox extends WalkableFloorBox> {
  bounds: WalkableFloorBounds | null;
  boxes: TBox[];
  /**
   * True when a floor had to be invented.
   *
   * Reported rather than logged from here: this module is shared and pure, and a
   * library that writes to the host's console is a library nobody can test. Both
   * callers announce it against their own logger, which is also how the server
   * ends up with the same evidence the client has.
   */
  synthesizedFloor: boolean;
  /** True when the footprint came from `FALLBACK_FLOOR_HALF_EXTENT`, not from the map. */
  usedFallbackFootprint: boolean;
}

/**
 * Guarantee the layout has something to stand on.
 *
 * Idempotent: a layout that already has a floor comes back with
 * `synthesizedFloor: false` and its box list untouched (same array contents, new
 * array). Deterministic and side-effect free — no clock, no randomness — because
 * collision is authority, and a layout that varied per call would make the same
 * shot resolve differently twice.
 */
export function ensureWalkableFloor<TBox extends WalkableFloorBox>(
  bounds: WalkableFloorBounds | null,
  boxes: readonly TBox[],
): EnsureWalkableFloorResult<TBox> {
  if (boxes.some(providesWalkableSurface)) {
    return { bounds, boxes: [...boxes], synthesizedFloor: false, usedFallbackFootprint: false };
  }

  const halfWidth = bounds?.halfWidth ?? FALLBACK_FLOOR_HALF_EXTENT;
  const halfDepth = bounds?.halfDepth ?? FALLBACK_FLOOR_HALF_EXTENT;
  const floor = {
    id: 'ground_floor',
    position: { x: 0, y: GROUND_FLOOR_TOP_Y - GROUND_FLOOR_HALF_THICKNESS, z: 0 },
    halfExtents: {
      x: halfWidth,
      y: GROUND_FLOOR_HALF_THICKNESS,
      z: halfDepth,
    },
  } as TBox;

  return {
    bounds,
    boxes: [...boxes, floor],
    synthesizedFloor: true,
    usedFallbackFootprint: bounds === null,
  };
}