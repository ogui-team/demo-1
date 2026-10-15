/**
 * Collision at distance — POS-001, the second half of the report.
 *
 * The symptom as reported: "walking far from the map centre makes the weapon
 * model vanish and the player 'stands in the city hitbox'". The weapon half is
 * `ViewModelLayer.originSpace.test.ts` (a viewmodel root posed in WORLD space
 * drawn against a RENDER-space camera). This file is the collision half.
 *
 * WHAT "STANDS IN THE CITY HITBOX" WOULD MEAN, MECHANICALLY
 * ---------------------------------------------------------
 * The citadel terrace is a slab at the map centre, so "in the city hitbox" is a
 * capsule overlapping a collider at the ORIGIN. A player who has walked 2 km out
 * experiences that only if the collision query resolves against the origin's
 * colliders instead of their own position — which is precisely the
 * world-space/render-space mix this repo's §4b is about: `CollisionAuthoritySystem`
 * is numeric world-space data (boxes, cells, the analytic terrain sampler are all
 * plain world coordinates, unaffected by the floating origin per §4b), so a
 * RENDER-space position entering any query here would land the player in the
 * city's cell from anywhere on the map.
 *
 * This is a PINNING probe as much as a bug guard: the current code is
 * space-clean — the authority reads no camera, no scene and no shift — and these
 * cases exist so it stays that way. Each hop asserts the three properties that
 * would break first if a shift ever leaked into a query: the walk is not blocked
 * by the city, the walk actually MOVES (`resolveMovement` refuses the horizontal
 * component when a capsule is stuck inside a box — the soft-lock documented in
 * `ClientWorldRuntimeCoordinator.findNearestWalkablePosition`), and boxes
 * registered AT the distance are indexed rather than dropped (`outOfGrid`).
 */
import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem'

const STANDING_HEIGHT = 1.6
const PLAYER_RADIUS = 0.4

describe('CollisionAuthoritySystem at distance (POS-001, "the city hitbox")', () => {
  let system: CollisionAuthoritySystem

  beforeEach(() => {
    system = new CollisionAuthoritySystem()
    // A CLEAN slate, deliberately: with a map layout adopted the grid would hold
    // that map's authored boxes and the probe's positions would have to dodge
    // them — the question here is not "where are the buildings" but "does the
    // answer follow the QUERIED position". `clearStaticLayout` also nulls the
    // bounds gate, so nothing but the boxes answers.
    system.clearStaticLayout('distance-probe')
  })

  /** The citadel terrace: a wide slab at the map centre — "the city hitbox". */
  function registerCityAtOrigin(): void {
    system.batchRegisterStaticColliders([
      { id: 'citadel_terrace', position: { x: 0, y: 0.5, z: 0 }, halfExtents: { x: 30, y: 0.5, z: 24 } },
    ])
  }

  /** A district's raised platform, `metresEast` of the centre. */
  function registerDistrictAt(metresEast: number): void {
    system.batchRegisterStaticColliders([
      {
        id: `district_${metresEast}`,
        position: { x: metresEast, y: 2, z: 0 },
        halfExtents: { x: 8, y: 2, z: 8 },
      },
    ])
  }

  /** A capsule resting on the terrace slab's top surface (feet at 1.05, above the 1.0 top). */
  function standingOnTerrace(x: number, z: number) {
    return { x, y: 1.85, z }
  }

  /** A capsule embedded INSIDE the terrace slab — the reported symptom. */
  function insideTerrace() {
    return { x: 0, y: 0.8, z: 0 }
  }

  it('puts a capsule inside the city hitbox INVALID at the centre', () => {
    // The symptom itself, established at the centre so the walk-out cases below
    // have something to contrast with: this is what "stands in the city hitbox"
    // feels like from inside the game — `resolveMovement` would refuse every
    // horizontal step.
    registerCityAtOrigin();
    expect(system.isPositionValid(insideTerrace(), PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(false);
    // Standing ON the terrace is fine — the slab is a floor, not a cage.
    expect(system.isPositionValid(standingOnTerrace(0, 0), PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(true);
  })

  it('keeps the city out of the collision answer as the player walks 2 km out', () => {
    // THE WALK-OUT PROBE. Every hop asserts the three properties that break if a
    // render-space position ever enters a query here: the player is not blocked
    // by the city, they can actually move, and the city slab is still solid where
    // it belongs (so "not blocked out there" is not a world with no collision).
    //
    // The city is the ONLY box registered: the district-at-distance case is the
    // next test's job, and a platform at the walk's end would only test its own
    // collision, not the city's absence from the answer. Queries past the grid's
    // extent find no candidates at all — which is the correct answer, not a
    // dropped box: the boxes themselves are all indexed (outOfGrid 0).
    registerCityAtOrigin();
    expect(system.getBroadphaseDebugState().outOfGrid).toBe(0);

    for (let hop = 1; hop <= 8; hop += 1) {
      const x = hop * 250;
      const here = standingOnTerrace(x, 0);

      // Not in the city hitbox: the query followed the player, not the origin.
      expect(system.isPositionValid(here, PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(true);

      // The walk moves. A capsule the authority believes is inside a box gets its
      // horizontal component refused — the soft-lock that reads as "I cannot walk".
      const move = system.resolveMovement(here, { x: 2, y: 0, z: 0 }, PLAYER_RADIUS, { height: STANDING_HEIGHT });
      expect(move.x).toBeCloseTo(2, 5);

      // The city is still solid where it is, so this is not a collision-less world.
      expect(system.isPositionValid(insideTerrace(), PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(false);
    }
  })

  it('indexes and resolves the district 2 km out — boxes at distance are not dropped', () => {
    // The paired half: if the world out there is solid but the broadphase dropped
    // its boxes, the player would walk through everything silently. Boxes at the
    // distance must be indexed (outOfGrid 0), block a capsule inside them, and
    // carry a floor the player stands on.
    registerCityAtOrigin();
    registerDistrictAt(2000);
    expect(system.getBroadphaseDebugState().outOfGrid).toBe(0);

    // Feet inside the district platform → invalid.
    const embedded = { x: 2000, y: 2.0, z: 0 };
    expect(system.isPositionValid(embedded, PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(false);

    // Standing on its top (4.0): valid, and the floor query finds ITS top, not
    // the city's — the answer is per position, the whole point of the probe.
    const onTop = { x: 2000, y: 4.85, z: 0 };
    expect(system.isPositionValid(onTop, PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(true);
    expect(system.findFloorY(onTop, PLAYER_RADIUS, STANDING_HEIGHT / 2)).toBeCloseTo(4, 5);

    // A capsule 0.3 m off the platform's west face is refused: the XZ reach test
    // uses the query position, so this only blocks when the cell lookup found
    // THIS box rather than the city's.
    const intoWall = { x: 1991.7, y: 2.0, z: 0 };
    expect(system.isPositionValid(intoWall, PLAYER_RADIUS, { height: STANDING_HEIGHT })).toBe(false);
  })

  it('answers the terrain sampler at distance from the analytic heightfield', () => {
    // The floor away from buildings is the analytic heightfield, registered as a
    // sampler. It is a pure function of world (x, z) — §4b: numeric world-space
    // data is NOT affected by the shift — so a 2 km query must read the 2 km
    // surface. A sampler keyed to anything else would either miss (fall through)
    // or answer with the spawn height.
    system.setTerrainHeightSampler({
      sample: (x, z) => (x === 2000 && z === 0 ? 42 : 0),
    });
    expect(system.getTerrainHeightAt(2000, 0)).toBe(42);
    expect(system.findFloorY({ x: 2000, y: 43, z: 0 }, PLAYER_RADIUS, STANDING_HEIGHT / 2)).toBeCloseTo(42, 5);
  })
})
