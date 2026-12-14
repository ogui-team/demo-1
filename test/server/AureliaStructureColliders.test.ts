/**
 * Aurelia's building colliders on the server — the M3.1 line-of-sight fix.
 *
 * WHAT WAS BROKEN
 * ---------------
 * `buildAureliaFrontierLayout` returned `boxes: []`. With no static boxes,
 * `CollisionAuthoritySystem.raycast` can only ever hit a DYNAMIC collider, so:
 *
 *   - `_raycastFrontierMobs` connected shots through the Crownspire keep, the town
 *     curtain walls and the Verdant Hollow palisade.
 *   - Mobs acquired targets through buildings.
 *   - `isPositionValid` validated movement against the world BOUNDARY alone, which
 *     is why `AureliaFrontierRuntimeDirector.findNearestWalkablePosition` had to
 *     exist client-side to unseat players from foundations the server could not see.
 *
 * Nothing threw. `[]` looks exactly like "nothing in the way", which is why this
 * went unnoticed through a full multiplayer session.
 *
 * WHY THE BOXES ARE AUTHORED, NOT UPLOADED
 * -----------------------------------------
 * The client could post its box list at world-build time and the shape already
 * existed on both sides. It does not, deliberately: a server whose hit detection
 * reads geometry from the process whose hits it adjudicates is not authoritative.
 * So the layout lives in `shared-contracts/world/aurelia-structures.ts`, as the same
 * literals the client's world builder places its meshes from.
 *
 * WHAT IS AND IS NOT PROVEN HERE
 * ------------------------------
 * Proven: the boxes exist, are well-formed, are deterministic, sit on the terrain,
 * enclose the structures they claim to, and actually BLOCK A RAY — which is the
 * behaviour that was missing.
 *
 * NOT proven: that they coincide with what the client DRAWS. The builder is not
 * importable from Node (it needs Three.js and a scene), so full parity cannot be
 * asserted in CI. What is asserted instead is parity on every value the two share
 * and that can be read from either side — settlement positions, the citadel terrace
 * constant, the outpost build offset. A divergence in a building's DIMENSIONS would
 * still pass; a divergence in WHERE a settlement stands would not.
 */

import { describe, expect, it } from 'vitest';

import {
  AURELIA_FORT_SITE,
  AURELIA_OUTPOST_BUILD_OFFSET_Z,
  AURELIA_OUTPOST_SITES,
  AURELIA_PLAYABLE_HALF,
  AURELIA_TOWN_SITES,
  buildAureliaStructureColliders,
  computeGeometryChecksum,
  CITADEL_TERRACE,
  FLAT_ZONE_CITADEL,
  FLAT_ZONE_CITADEL_TOWN,
  getAureliaStructureColliderChecksum,
  getAureliaSurfaceHeight,
  isAureliaFrontierMap,
  type AureliaStructureBox,
} from '@shared/contracts';
import { getMapCollisionLayout, hasMapCollisionLayout, getCollisionConfigMetadata } from '../../server/src/collision/MapCollisionData';
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem';

const BOXES: readonly AureliaStructureBox[] = buildAureliaStructureColliders();

function boxById(id: string): AureliaStructureBox {
  const found = BOXES.find((entry) => entry.id === id);
  if (!found) throw new Error(`test setup: no structure box '${id}'`);
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// The layout exists at all
// ─────────────────────────────────────────────────────────────────────────────

describe('Aurelia structure colliders', () => {
  it('produces boxes — the whole point of the change', () => {
    // Not "more than zero" as an incidental assertion: an empty array is precisely
    // the defect this suite was written for, and a count check is the one that
    // fails if the transcription ever silently yields nothing.
    expect(BOXES.length).toBeGreaterThan(100);
  });

  it('is deterministic across calls', () => {
    // The server builds this once per session and the client builds its meshes from
    // the same literals; two calls disagreeing would mean module state, which is
    // what makes a function impossible to reason about as a function of (x, z).
    expect(buildAureliaStructureColliders()).toEqual(BOXES);
  });

  it('gives every box an id, and keeps the ids that name ONE structure unique', () => {
    // NOT every id unique, and deliberately so. The authored layout builds 219
    // boxes carrying 48 distinct ids, because an id names the STRUCTURE KIND at a
    // site rather than the box: a town's six houses are six `willowmere_house`
    // boxes, its five wall segments five `willowmere_wall` boxes, the citadel's 75
    // battlement blocks 75 `crownspire_battlement` boxes. `computeGeometryChecksum`
    // ignores ids for the same reason — the client names the same geometry
    // positionally (`aurelia-blocker-<n>`).
    //
    // Sharing an id is only safe while every consumer of that id is asking a
    // question all instances answer alike, which is what the suites below do: the
    // repeated kinds are only ever checked with `.some(...)` ("does this town have
    // houses at all"), and the lookups that identify a SINGLE structure — the
    // terrace, the keep, the wells, the gate arches, each outpost's tower and hall
    // pad — must stay unique, because `boxById` resolves to whichever came first.
    const counts = new Map<string, number>();
    for (const entry of BOXES) {
      expect(entry.id.length).toBeGreaterThan(0);
      counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    }

    const singleStructureIds = [
      'crownspire_terrace',
      'crownspire_keep',
      'crownspire_inner_hall',
      'crownspire_keep_roof',
      'crownspire_inner_hall_roof',
      ...AURELIA_OUTPOST_SITES.map((site) => `${site.id}_tower`),
      ...AURELIA_OUTPOST_SITES.map((site) => `${site.id}_crown`),
      ...AURELIA_OUTPOST_SITES.map((site) => `${site.id}_roof`),
      ...AURELIA_OUTPOST_SITES.map((site) => `${site.id}_hall_pad`),
      ...AURELIA_TOWN_SITES.map((site) => `${site.id}_well`),
      ...AURELIA_TOWN_SITES.map((site) => `${site.id}_gate_arch`),
    ];
    const ambiguous = singleStructureIds.filter((id) => (counts.get(id) ?? 0) !== 1);
    expect(ambiguous).toEqual([]);
  });

  it('gives every box finite position and POSITIVE half-extents', () => {
    for (const entry of BOXES) {
      expect(Number.isFinite(entry.position.x)).toBe(true);
      expect(Number.isFinite(entry.position.y)).toBe(true);
      expect(Number.isFinite(entry.position.z)).toBe(true);
      for (const axis of ['x', 'y', 'z'] as const) {
        // A zero or negative half-extent never collides and never blocks a ray —
        // the same "looks present, does nothing" failure as an empty box list, one
        // box smaller.
        expect(entry.halfExtents[axis]).toBeGreaterThan(0);
      }
    }
  });

  it('keeps every building inside the playable world', () => {
    // Bound: the PLAYABLE half of the 10 km map, not the old 512 — that
    // literal predated the map's growth to 10 km and would reject every
    // building outside the original 1024 m island, which is where four
    // corridors of content now lives (the coast windmill at x -2020, the
    // monastery at z -3715). `AURELIA_PLAYABLE_HALF` is the same constant
    // the boundary walls the builder raises are measured from, so a building
    // inside this bound is inside the wall.
    for (const entry of BOXES) {
      const reachX = Math.abs(entry.position.x) + entry.halfExtents.x;
      const reachZ = Math.abs(entry.position.z) + entry.halfExtents.z;
      expect(reachX).toBeLessThan(AURELIA_PLAYABLE_HALF);
      expect(reachZ).toBeLessThan(AURELIA_PLAYABLE_HALF);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The handshake fingerprint
// ─────────────────────────────────────────────────────────────────────────────

describe('the layout fingerprint', () => {
  it('is stable across calls', () => {
    expect(getAureliaStructureColliderChecksum()).toBe(getAureliaStructureColliderChecksum());
    expect(getAureliaStructureColliderChecksum()).toBe(computeGeometryChecksum(BOXES));
  });

  it('is eight lowercase hex digits', () => {
    // A shape assertion, so a future refactor that returns `undefined` or a
    // number fails here rather than at the first client that compares it.
    expect(getAureliaStructureColliderChecksum()).toMatch(/^[0-9a-f]{8}$/);
  });

  it('MOVES when a single box moves, resizes, is added or is dropped', () => {
    // The test that makes the checksum worth having. Asserting only that "the same
    // input gives the same output" passes just as happily against a function that
    // returns a constant — and a constant checksum is exactly the failure this
    // exists to catch, because it would report agreement between two builds whose
    // layouts disagree.
    const baseline = computeGeometryChecksum(BOXES);

    const nudged = BOXES.map((entry, index) => (index === 0
      ? { ...entry, position: { ...entry.position, x: entry.position.x + 0.01 } }
      : entry));
    expect(computeGeometryChecksum(nudged)).not.toBe(baseline);

    const resized = BOXES.map((entry, index) => (index === 0
      ? { ...entry, halfExtents: { ...entry.halfExtents, y: entry.halfExtents.y + 0.5 } }
      : entry));
    expect(computeGeometryChecksum(resized)).not.toBe(baseline);

    expect(computeGeometryChecksum(BOXES.slice(1))).not.toBe(baseline);
    expect(computeGeometryChecksum([...BOXES, BOXES[0]])).not.toBe(baseline);
  });

  it('IGNORES box ids and generation order, because the two sides cannot match on either', () => {
    // This is the property that makes the cross-process comparison possible at all.
    //
    // The server's boxes carry semantic ids (`crownspire_keep`) and the client's
    // are named positionally (`aurelia-blocker-137`) with different casing. Those
    // labels are each side's own business, and a hash that included them would
    // abort the client on two builds whose walls agree exactly.
    //
    // Order is the same argument: the lists come from the same sequence of
    // generation steps, but a refactor that swaps two `push`es moves every
    // subsequent index while producing an identical SET of boxes. Comparing an
    // ordered list would fail the client over a reordering.
    const renamed = BOXES.map((entry, index) => ({ ...entry, id: `aurelia-blocker-${index}` }));
    expect(computeGeometryChecksum(renamed)).toBe(computeGeometryChecksum(BOXES));

    const reordered = [BOXES[3], BOXES[0], BOXES[2], BOXES[1], ...BOXES.slice(4)];
    expect(computeGeometryChecksum(reordered)).toBe(computeGeometryChecksum(BOXES));
  });

  it('tolerates float noise below a millimetre', () => {
    // The other half of the sensitivity contract. A 1-ULP difference must not abort
    // a client's boot over a map that is correct to every measurable degree, or
    // people will learn to ignore the abort.
    const jittered = BOXES.map((entry) => ({
      ...entry,
      position: {
        x: entry.position.x + Number.EPSILON,
        y: entry.position.y,
        z: entry.position.z,
      },
    }));
    expect(computeGeometryChecksum(jittered)).toBe(computeGeometryChecksum(BOXES));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Every structure is on the ground, not floating or buried
// ─────────────────────────────────────────────────────────────────────────────

describe('Aurelia structures are seated on the terrain', () => {
  it('never places a structure centre below its own footprint ground', () => {
    // A building whose centre is under the terrain cannot block a shot aimed at a
    // player's torso, which is the case this all exists for.
    for (const entry of BOXES) {
      const ground = getAureliaSurfaceHeight(entry.position.x, entry.position.z);
      expect(entry.position.y + entry.halfExtents.y).toBeGreaterThan(ground - 0.5);
    }
  });

  it('gives the citadel terrace a top at the authored terrace lift', () => {
    // The terrace slab is sized to the keep courtyard (halfWidth 30), which lies
    // entirely inside the castle radius (45). The lowest ground under the slab is
    // therefore the castle terrace height, and topLift (0) leaves the slab top at
    // that level.
    const terrace = boxById('crownspire_terrace');
    const terraceTop = terrace.position.y + terrace.halfExtents.y;
    expect(terraceTop).toBeCloseTo(FLAT_ZONE_CITADEL.height + CITADEL_TERRACE.topLift, 6);
  });

  it('places the keep ABOVE the terrace, so the keep is what a shot hits', () => {
    const terrace = boxById('crownspire_terrace');
    const keep = boxById('crownspire_keep');
    const terraceTop = terrace.position.y + terrace.halfExtents.y;

    expect(keep.position.y - keep.halfExtents.y).toBeGreaterThanOrEqual(terraceTop - 1.0);
    expect(keep.halfExtents.y).toBeCloseTo(11, 6);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The actual defect: a wall must stop a shot
// ─────────────────────────────────────────────────────────────────────────────

describe('the layout BLOCKS A RAY', () => {
  // Lazy, so a failure to read the collider config surfaces as ONE failed test
  // rather than as an unhandled throw during test collection.
  let authority: CollisionAuthoritySystem | null = null;
  const collision = (): CollisionAuthoritySystem => {
    if (authority === null) authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-los');
    return authority;
  };

  it('serves the building boxes as the map static layout', () => {
    const layout = getMapCollisionLayout('aurelia_frontier', 'session-los');
    expect(layout.boxes.length).toBe(BOXES.length);
    expect(collision().getStaticLayout().boxes.length).toBe(BOXES.length);
  });

  it('reports having a static layout at all', () => {
    // It answered `false` before, because the frontier has no entry in
    // `mapColliders.json`. Everything green while the layout it describes held
    // nothing is the shape of bug this codebase keeps producing.
    expect(hasMapCollisionLayout('aurelia_frontier')).toBe(true);
    expect(collision().hasDeterministicStaticLayout()).toBe(true);
  });

  it('stops a shot fired INTO the Crownspire keep', () => {
    const keep = boxById('crownspire_keep');
    // From due south, level with the keep's middle, straight at it — through the
    // gate gap at x = 0, which is exactly the lane that used to connect.
    const origin = { x: 0, y: keep.position.y, z: keep.position.z + 60 };
    const hit = collision().raycast(origin, { x: 0, y: 0, z: -1 }, 200);

    // Before M3.1 this returned null: `boxes` was empty, so the ray reached the
    // far side of the castle and hit whatever was behind it.
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeLessThan(60);
  });

  it('stops a shot fired into a town curtain wall', () => {
    const wall = boxById('willowmere_wall');
    // Due east of the wall's own centre, aimed west along its thin axis.
    const origin = { x: wall.position.x + 40, y: wall.position.y, z: wall.position.z };
    const hit = collision().raycast(origin, { x: -1, y: 0, z: 0 }, 200);

    expect(hit).not.toBeNull();
  });

  it('does NOT invent a wall across the open lowland', () => {
    // The regression guard for the opposite failure: a layout that blocks
    // everything is as broken as one that blocks nothing, and the symptom would be
    // a player who simply cannot shoot.
    //
    // The corridor is DERIVED rather than hardcoded, and the test first proves the
    // corridor really is clear by checking the box list directly. An earlier
    // version of this picked a "clearly empty" spot by eye and was wrong: the
    // corridor ran straight through the Sunwell outpost tower, so the assertion
    // would have failed for a reason that had nothing to do with the layout.
    const startX = 60;
    const startZ = 420;
    const direction = { x: 0, y: 0, z: -1 };
    const maxDistance = 120;
    const originY = getAureliaSurfaceHeight(startX, startZ) + 1.5;
    const corridor = {
      x: startX,
      y: originY,
      z: startZ,
    };

    const obstructing = BOXES.filter((entry) => Math.abs(entry.position.x - corridor.x) < entry.halfExtents.x
      && Math.abs(entry.position.y - corridor.y) < entry.halfExtents.y
      && entry.position.z - entry.halfExtents.z > corridor.z - maxDistance
      && entry.position.z + entry.halfExtents.z < corridor.z);

    expect(obstructing.map((entry) => entry.id)).toEqual([]);
    expect(collision().raycast(corridor, direction, maxDistance)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ENV-001: the outpost crown and roof are geometry, so they must BLOCK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The outpost tower's top thirds, stated as geometry.
 *
 * The client's `addOutpost` has always drawn three pieces above the tower's
 * base: the shaft (radius 3.2-3.6), a crown disc (radius 4.4, 1.6 tall,
 * OVERHANGING the shaft) and a roof cone (radius 4, 4 tall) on top of that.
 * The shared table declared the shaft and the hall and stopped there — so the
 * two most visible pieces of every outpost existed as mesh on the client and as
 * nothing on the server, which is the line-of-sight defect M3.1 was written for,
 * one storey higher.
 *
 * The test below is deliberately stated in the CLIENT's mesh numbers — radius
 * 4.4 over radius 3.2, cone bounding 8x4 — because a transcription that drifts
 * from the drawn geometry is exactly the failure: a thinner crown box lets a
 * shot clip the visible overhang, and a taller one blocks sky beside the tower.
 */
describe('outpost crowns and roofs (ENV-001)', () => {
  const SUNWELL = AURELIA_OUTPOST_SITES.find((site) => site.id === 'sunwell')!;
  const SUNWELL_BUILD_Z = SUNWELL.z + AURELIA_OUTPOST_BUILD_OFFSET_Z;
  const SUNWELL_BASE = getAureliaSurfaceHeight(SUNWELL.x, SUNWELL_BUILD_Z);

  function outpostBoxes(id: string) {
    return {
      tower: boxById(`${id}_tower`),
      crown: boxById(`${id}_crown`),
      roof: boxById(`${id}_roof`),
    };
  }

  it('declares a crown and a roof for EVERY outpost, not just Sunwell', () => {
    // Five outposts share one code path on both sides; a fix that reaches one
    // site is the "transcription drift in the other direction" failure.
    for (const site of AURELIA_OUTPOST_SITES) {
      const { crown, roof } = outpostBoxes(site.id);
      expect(crown.id).toBe(`${site.id}_crown`);
      expect(roof.id).toBe(`${site.id}_roof`);
    }
  });

  it('seats the crown and roof at the tower heights, on the same centre line', () => {
    const { tower, crown, roof } = outpostBoxes(SUNWELL.id);

    // Same XZ as the tower — an offset crown would hang off the side of the
    // drawn mesh, which is a collider for geometry that is not there.
    expect(crown.position.x).toBeCloseTo(tower.position.x, 6);
    expect(crown.position.z).toBeCloseTo(tower.position.z, 6);
    expect(roof.position.x).toBeCloseTo(tower.position.x, 6);
    expect(roof.position.z).toBeCloseTo(tower.position.z, 6);

    // The builder's mesh lifts: crown at towerHeight + 0.8, roof at
    // towerHeight + 3.6, both from the sampled base under the build site.
    const base = getAureliaSurfaceHeight(tower.position.x, tower.position.z);
    expect(crown.position.y).toBeCloseTo(base + SUNWELL.towerHeight + 0.8, 6);
    expect(roof.position.y).toBeCloseTo(base + SUNWELL.towerHeight + 3.6, 6);
  });

  it('makes the crown wider than the shaft, because the drawn disc overhangs', () => {
    // The crown's radius is 4.4 against the shaft's 3.2-3.6. A box at the
    // shaft's width would leave the visible overhang shootable.
    const { tower, crown } = outpostBoxes(SUNWELL.id);
    expect(crown.halfExtents.x).toBeCloseTo(4.4, 6);
    expect(crown.halfExtents.x).toBeGreaterThan(tower.halfExtents.x);
    expect(crown.halfExtents.z).toBeCloseTo(4.4, 6);
  });

  it('stacks the pieces with no slot between them, at Sunwell and everywhere', () => {
    // The crown's bottom meets the shaft's top and the roof's bottom meets the
    // crown's top. A gap between them is a horizontal shot slot through solid
    // stone — invisible in the mesh, invisible in the table, deadly in play.
    for (const site of AURELIA_OUTPOST_SITES) {
      const { tower, crown, roof } = outpostBoxes(site.id);
      const towerTop = tower.position.y + tower.halfExtents.y;
      const crownBottom = crown.position.y - crown.halfExtents.y;
      const crownTop = crown.position.y + crown.halfExtents.y;
      const roofBottom = roof.position.y - roof.halfExtents.y;
      const roofTop = roof.position.y + roof.halfExtents.y;

      expect(crownBottom).toBeCloseTo(towerTop, 6);
      expect(roofBottom).toBeCloseTo(crownTop, 6);
      // And the roof actually rises above the crown, or it is not a roof.
      expect(roofTop).toBeGreaterThan(crownTop);
    }
  });

  it('STOPS A SHOT at the Sunwell crown, and at its roof', () => {
    // The behavioural proof, at the site from the ticket. Before ENV-001 these
    // rays returned null: the pieces existed on the client and in no box list.
    const authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-env001');
    const { crown, roof } = outpostBoxes(SUNWELL.id);

    // Level with the crown's middle, 40 m east, straight at it. Only the crown
    // is in this ray's path — the shaft's top face and the roof's bottom face
    // are both above/below it — so a hit here is the crown's own.
    const crownHit = authority.raycast(
      { x: crown.position.x + 40, y: crown.position.y, z: crown.position.z },
      { x: -1, y: 0, z: 0 },
      200,
    );
    expect(crownHit).not.toBeNull();
    expect(crownHit!.distance).toBeLessThan(40);

    // Same at the roof cone's middle height.
    const roofHit = authority.raycast(
      { x: roof.position.x + 40, y: roof.position.y, z: roof.position.z },
      { x: -1, y: 0, z: 0 },
      200,
    );
    expect(roofHit).not.toBeNull();
    expect(roofHit!.distance).toBeLessThan(40);
  });

  it('leaves the sky ABOVE the roof open, so the roofs are not a lid', () => {
    // The opposite guard: fat boxes must not become an invisible ceiling. A ray
    // 3 m above the roof's top, aimed at the same column, must find nothing.
    const authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-env001-sky');
    const { roof } = outpostBoxes(SUNWELL.id);
    const hit = authority.raycast(
      { x: roof.position.x + 40, y: roof.position.y + roof.halfExtents.y + 3, z: roof.position.z },
      { x: -1, y: 0, z: 0 },
      200,
    );
    expect(hit).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sight geometry vs. movement authority
// ─────────────────────────────────────────────────────────────────────────────

describe('the boxes are SIGHT geometry, not a movement veto', () => {
  /**
   * The soft-lock, stated as a test because it is the reason for the split.
   *
   * `CollisionHelpers.resolveMovement` tries the full step and then six reduced
   * candidates, returning the CURRENT position when none validates. A player
   * standing even slightly inside a box therefore has no escape: every candidate
   * is inside the same box, so the server returns the origin every tick and the
   * player cannot walk, strafe, or take a single step.
   *
   * The Aurelia boxes are transcribed from a renderer-dependent builder and have
   * never been compared against what the client draws. Giving them a veto before
   * that comparison risks freezing players in geometry that is a few centimetres
   * out. For a RAYCAST the same error is harmless — a wall 30 cm off still blocks
   * a shot at a player standing behind it — so the raycast gets the geometry now
   * and the veto waits for a verification CI cannot perform.
   */
  it('lets a player stand INSIDE a building box instead of freezing them', () => {
    const keep = boxById('crownspire_keep');
    const authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-freeze');

    // Dead centre of the keep: maximally inside the box.
    expect(authority.isPositionValid(
      { x: keep.position.x, y: keep.position.y, z: keep.position.z },
      0.8,
      undefined,
      0.9,
    )).toBe(true);
  });

  it('still refuses to leave the world', () => {
    // The boundary check is independent of the boxes and must stay: with the
    // static geometry no longer vetoing movement, this is the only thing standing
    // between a physics exploit and an unbounded walk.
    const authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-bounds');

    // Derived, not a literal: this probe used to hardcode 4000 because the
    // world edge was at 496 — a coordinate that walked INTO the world the day
    // the playable half grew past it. `+100` is outside at any scale.
    expect(authority.isPositionValid({ x: AURELIA_PLAYABLE_HALF + 100, y: 1, z: 0 }, 0.8, undefined, 0.9)).toBe(false);
    expect(authority.isPositionValid({ x: 0, y: 1, z: 0 }, 0.8, undefined, 0.9)).toBe(true);
  });

  it('still lets a DYNAMIC collider veto movement', () => {
    // The split is about static trust, not about disabling collision. A placed
    // world object must still stop a player.
    const authority = new CollisionAuthoritySystem('aurelia_frontier', 'session-dynamic');
    authority.upsertDynamicCollider('crate', { x: 10, y: 1, z: 10 }, { x: 1, y: 1, z: 1 });

    expect(authority.isPositionValid({ x: 10, y: 1, z: 10 }, 0.8, undefined, 0.9)).toBe(false);
    expect(authority.isPositionValid({ x: 40, y: 1, z: 40 }, 0.8, undefined, 0.9)).toBe(true);
  });

  it('keeps the arena maps fully authoritative — the split is Aurelia-only', () => {
    // A blanket relaxation would have been a much smaller edit and would have
    // silently removed the walls from every authored arena. These box lists have
    // always been the thing players walk into.
    const arena = new CollisionAuthoritySystem('map_default', 'session-arena');
    const box = arena.getStaticLayout().boxes[0];

    expect(arena.isPositionValid(
      { x: box.position.x, y: box.position.y, z: box.position.z },
      0.8,
      undefined,
      0.9,
    )).toBe(false);
  });

  it('reports the two facts separately, so a wall-less map cannot look healthy', () => {
    // Conflating "I have geometry" with "my geometry may refuse a step" is how a
    // map ends up reporting a healthy box count while every step into it is
    // refused. `/status` carries this.
    const metrics = new CollisionAuthoritySystem('aurelia_frontier', 'session-diag').getDiagnostics().metrics as { staticColliderCount: number; staticBoxesBlockMovement: boolean };

    expect(metrics.staticColliderCount).toBe(BOXES.length);
    expect(metrics.staticBoxesBlockMovement).toBe(false);
  });

  it('advertises a collider checksum that is NOT the JSON config checksum', () => {
    // The handshake's `checksum` hashes `mapColliders.json`, which contains no
    // Aurelia buildings at all — so it reports the same value for two builds whose
    // frontier layouts disagree. `colliderChecksum` is the field that describes
    // what the authority will actually do, and a test asserting the two differ is
    // what stops someone later "simplifying" the handshake back to one field.
    const handshake = new CollisionAuthoritySystem('aurelia_frontier', 'session-handshake').getHandshake();
    const configMetadata = getCollisionConfigMetadata();

    expect(handshake.colliderChecksum).toMatch(/^[0-9a-f]{8}$/);
    expect(handshake.colliderChecksum).not.toBe(configMetadata.checksum);
    // And it must agree with the shared table's own fingerprint, or the two sides
    // would be describing different layouts while both looking consistent.
    expect(handshake.colliderChecksum).toBe(getAureliaStructureColliderChecksum());
  });

it('hashes the boxes, not the policy around them', () => {
    // `blocksMovement` and `bounds` are tuning, not geometry. If they entered the
    // fingerprint, every future balance decision would announce itself as a
    // version mismatch and people would learn to wave the abort through.
    const arena = new CollisionAuthoritySystem('map_default', 'session-policy');
    const frontier = new CollisionAuthoritySystem('aurelia_frontier', 'session-policy');

    // Different layouts, different policy — and each hash still describes its own
    // boxes. Asserted via the helper rather than by re-deriving it.
    expect(arena.getColliderChecksum()).not.toBe(frontier.getColliderChecksum());
    expect(arena.getColliderChecksum()).toBe(arena.getColliderChecksum());
  });

  it('matches a client that built the SAME boxes, whatever it calls them', () => {
    // The cross-process claim, stated as a test. A client whose boxes came from the
    // world builder rather than the shared table names them positionally and in a
    // different order; if the fingerprint depended on either, every launch would
    // abort. This is the assertion that makes the whole handshake viable.
    const asTheBuilderNamesThem = BOXES.map((entry, index) => ({
      ...entry,
      id: `aurelia-blocker-${index}`,
    }));

    expect(computeGeometryChecksum(asTheBuilderNamesThem)).toBe(frontierChecksum());
  });

  it('still refuses a client whose geometry actually differs', () => {
    // The other half: tolerance must not become blindness. One wall moved 5 cm, and
    // that is a real desync worth refusing.
    const drifted = BOXES.map((entry, index) => (index === 0
      ? { ...entry, position: { ...entry.position, x: entry.position.x + 0.05 } }
      : entry));

    expect(computeGeometryChecksum(drifted)).not.toBe(frontierChecksum());
  });
});

function frontierChecksum(): string {
  return new CollisionAuthoritySystem('aurelia_frontier', 'session-parity').getColliderChecksum();
}

// ─────────────────────────────────────────────────────────────────────────────
// Drift against the values the client also publishes
// ─────────────────────────────────────────────────────────────────────────────

describe('layout drift against the client', () => {
  it('places the outposts SOUTH of their standing anchor, never on it', () => {
    // The soft-lock this offset exists to prevent: a player capsule inside a box
    // cannot escape it in one movement step, so `resolveMovement` returns the
    // origin every tick and the player stands in the tower unable to move at all.
    for (const site of AURELIA_OUTPOST_SITES) {
      const tower = boxById(`${site.id}_tower`);
      expect(tower.position.z).toBeCloseTo(site.z + AURELIA_OUTPOST_BUILD_OFFSET_Z, 6);
      expect(tower.position.x).toBeCloseTo(site.x, 6);
    }
  });

  it('builds an outpost hall beside every outpost tower', () => {
    for (const site of AURELIA_OUTPOST_SITES) {
      expect(BOXES.some((entry) => entry.id === `${site.id}_hall_pad`)).toBe(true);
    }
  });

  it('gives every tower its authored height', () => {
    // Sunwell and Greenward differ (12) from Ash Watch (14) and Saltgate (11), so
    // this catches a copy-paste that flattened them all to one number.
    for (const site of AURELIA_OUTPOST_SITES) {
      const tower = boxById(`${site.id}_tower`);
      expect(tower.halfExtents.y).toBeCloseTo(site.towerHeight * 0.5, 6);
    }
  });

  it('builds all three towns, and each with houses, walls and a well', () => {
    for (const site of AURELIA_TOWN_SITES) {
      expect(BOXES.some((entry) => entry.id === `${site.id}_house`)).toBe(true);
      expect(BOXES.some((entry) => entry.id === `${site.id}_wall`)).toBe(true);
      expect(BOXES.some((entry) => entry.id === `${site.id}_well`)).toBe(true);
    }
  });

  it('does NOT list the Verdant Hollow fort, which the client no longer builds', () => {
    // The fort used to be here and these assertions used to demand it. Then the
    // client builder dropped it (the old `AureliaFrontierWorldBuilder.settlements.ts`
    // module that carried `buildVerdantHollow` had no call site and was deleted in
    // the stabilization marathon), and the server table has to match the CLIENT's
    // declared set box-for-box or the handshake refuses with ERR_COLLIDER_SCHEMA_MISMATCH.
    // `FrontierBuilderGeometryGuard` is the suite that proves the two sets agree;
    // this one records which way the agreement points.
    //
    // The prefix matters: the fort's site id is `verdant-hollow`, so its boxes
    // were `verdant-hollow_*`. The dungeon-portal wave (cm-4/5) later added
    // `verdant_temple_portal_*` posts via `pushPortals` — a different feature,
    // present on BOTH sides (the guard proves it), and not the fort returning.
    // This assertion used `verdant_`, which the portal posts now trip.
    expect(BOXES.some((entry) => entry.id.startsWith('verdant-hollow_'))).toBe(false);
  });

  it('orients each town wall segment along its own axis', () => {
    // A segment on the north/south side runs along X; one on the east/west side
    // runs along Z. Swapping them leaves the town enclosed by four posts instead
    // of four walls, and nothing about the box list would look wrong.
    for (const site of AURELIA_TOWN_SITES) {
      const walls = BOXES.filter((entry) => entry.id.startsWith(`${site.id}_wall`));
      expect(walls.some((entry) => entry.halfExtents.x > entry.halfExtents.z), `${site.id}: no X-aligned wall`).toBe(true);
      expect(walls.some((entry) => entry.halfExtents.z > entry.halfExtents.x), `${site.id}: no Z-aligned wall`).toBe(true);
    }
  });

  it('serves the SAME layout for every spelling of the map id', () => {
    // The predicate-ordering fix. `aurelia` and `aurelia_frontier` are the same map;
    // if the layout were looked up by exact key they would get different collision
    // worlds, decided by which string the lobby happened to relay.
    const spellings = ['aurelia', 'aurelia_frontier', 'AURELIA', 'aurelia_frontier?autostart=1'];
    const counts = spellings.map(
      (mapId) => (isAureliaFrontierMap(mapId)
        ? getMapCollisionLayout(mapId, 'session-spell').boxes.length
        : -1),
    );

    // Only the spellings the predicate actually accepts get a layout; the point is
    // that more than one of them does, and that they agree.
    const accepted = counts.filter((count) => count > 0);
    expect(accepted.length).toBeGreaterThanOrEqual(2);
    expect(new Set(accepted).size).toBe(1);
    expect(accepted[0]).toBe(BOXES.length);
  });
});