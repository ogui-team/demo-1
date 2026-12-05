/**
 * Aurelia's BUILDING layout, as authored data the server can read.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `MapCollisionData.buildAureliaFrontierLayout` returned `boxes: []`, and the
 * consequence was not cosmetic: with no static boxes, `CollisionAuthoritySystem.raycast`
 * can only ever hit a DYNAMIC collider, so `_raycastFrontierMobs` shot straight
 * through the Crownspire keep, the town curtain walls and the Verdant Hollow
 * palisade. Mobs saw players through buildings, and a shot at a mob on the far
 * side of a wall connected. Server authority over the frontier is worth nothing
 * while the server does not know the geometry the client is rendering.
 *
 * WHY AUTHORED DATA AND NOT A CLIENT UPLOAD
 * -----------------------------------------
 * The obvious cheap fix is to have the client send its box list up, since
 * `getStaticBoxesForNavigation()` already returns exactly the right shape. That
 * was rejected: a client that may declare the world's walls may also decline to
 * declare them, and a check only the client performs is not a rule at all. The
 * server would be trusting, for its hit detection, the same process whose hits it
 * is adjudicating.
 *
 * So the layout is DATA, and the data is here. Every number below was transcribed
 * from `AureliaFrontierWorldBuilder`, which remains the authority for what is
 * DRAWN; this file is the authority for what BLOCKS. `test/server/AureliaStructureColliders.test.ts`
 * pins the two together on the values they share (settlement positions, the
 * citadel terrace constant, the outpost build offset), because a silent divergence
 * here is invisible from both sides: the client renders its wall, the server blocks
 * at a different one, and no test in either codebase fails.
 *
 * WHY IT IS IN SHARED-CONTRACTS
 * -----------------------------
 * Same reason as `aurelia-terrain.ts` and `aurelia-npcs.ts`: the server cannot
 * import `client/src/4-runtime`, so anything it must agree with the client about
 * has to live somewhere both can read.
 *
 * BARE TERRAIN, NOT THE WALKWABLE SURFACE â€” and this is load-bearing
 * ------------------------------------------------------------------
 * Placement uses `getAureliaSurfaceHeight`, because that is what the client's
 * `groundAt` resolves to (`getAureliaTerrainHeight` â†’ `getAureliaSurfaceHeight`).
 * It is tempting to use `getAureliaWalkableSurfaceHeightAt` here instead, since
 * that is the slab-aware variant and "walkable" sounds more correct. It is the
 * wrong function for this job: inside the Crownspire terrace rectangle it returns
 * the RAISED SLAB, so a building placed from it would be lifted by `topLift` on
 * the client and not on the server.
 *
 * Spawns use the walkable variant (`sessionContracts.createAureliaFrontierSpawnPoints`)
 * and buildings use the bare one. Those are different jobs reading different
 * surfaces â€” a spawn must not land inside a foundation, a wall must not float â€”
 * and "unifying" them would break one of the two. This paragraph is the only
 * thing stopping that.
 *
 * NO VEGETATION
 * -------------
 * Trees and rocks are deliberately absent. The client's builder emits several
 * thousand of them from one seeded LCG stream, and a server raycasting every box
 * on every bullet would pay for line-of-sight it does not need: a tree trunk does
 * not plausibly hide a player. Walls do. If sight-blocking foliage is ever wanted,
 * it belongs in a separate, budgeted pass â€” not smuggled in here.
 */

import { CITADEL_TERRACE, getAureliaSurfaceHeight } from '../spatial/aurelia-terrain';
import { LANDMARK_SITES, type LandmarkSite } from './aurelia-landmarks';
import { AURELIA_DUNGEON_PORTALS } from './dungeon-portals';

/** One axis-aligned box, in the shape BOTH collision authorities already speak. */
export interface AureliaStructureBox {
  readonly id: string;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly halfExtents: { readonly x: number; readonly y: number; readonly z: number };
}

/** Bare terrain height â€” the client's `groundAt`. See the file header. */
function groundAt(x: number, z: number): number {
  return getAureliaSurfaceHeight(x, z);
}

/**
 * Highest ground sample under a footprint â€” the mirror of `lowestGroundUnder`,
 * and the right datum for something meant to RISE OUT of its ground.
 *
 * A building wants the lowest: resting on the lowest sample means no daylight
 * under a wall on a slope. A ROCK wants the highest: seated on the highest
 * sample it stands clear of the terrain everywhere in its footprint instead of
 * being embedded in the uphill side. The monastery was using the lowest, and
 * the Stonecrag Spine varies about 70 m across a 150 m base â€” so three of its
 * four tiers were entirely underground and the "colossal four-tier rock" read
 * as a small tower standing on a summit.
 */
function highestGroundUnder(
  x: number,
  z: number,
  halfWidth: number,
  halfDepth: number,
  samples = 3,
): number {
  let highest = Number.NEGATIVE_INFINITY;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      const px = x + (ix / samples) * halfWidth;
      const pz = z + (iz / samples) * halfDepth;
      highest = Math.max(highest, groundAt(px, pz));
    }
  }
  return highest;
}

/**
 * Lowest ground sample under a footprint.
 *
 * Foundation slabs are sunk to this so a building rests on solid ground on a slope
 * instead of hovering over the low corner or burying itself in the high one. The
 * 7Ã—7 sample grid is the client's, unchanged â€” a different sample count would move
 * every foundation on the map.
 */
function lowestGroundUnder(
  x: number,
  z: number,
  halfWidth: number,
  halfDepth: number,
  samples = 3,
): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      const px = x + (ix / samples) * halfWidth;
      const pz = z + (iz / samples) * halfDepth;
      lowest = Math.min(lowest, groundAt(px, pz));
    }
  }
  return lowest;
}

// â”€â”€ Towns â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** `[localX, localZ, width, depth, height]` â€” the client's house table. */
const TOWN_HOUSES: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [-16, -14, 12, 9, 7],
  [15, -15, 14, 10, 8],
  [-18, 13, 11, 11, 6],
  [16, 14, 12, 10, 7],
  [0, 19, 8, 7, 5],
  [-4, -4, 7, 6, 5],
];

const TOWN_WALL_HEIGHT = 5;
const TOWN_HALF_SPAN = 27;
/** `[localX, localZ, width, depth]` â€” five segments leaving a gate gap north. */
const TOWN_WALLS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-TOWN_HALF_SPAN, 0, 1.4, 54],
  [TOWN_HALF_SPAN, 0, 1.4, 54],
  [0, -TOWN_HALF_SPAN, 34, 1.4],
  [-20, TOWN_HALF_SPAN, 14, 1.4],
  [20, TOWN_HALF_SPAN, 14, 1.4],
];
const TOWN_GATE_POST_X: readonly number[] = [-11, 11];
const TOWN_GATE_ARCH_LIFT = 7;
const TOWN_WELL_SIZE = 4.4;
const TOWN_WELL_HEIGHT = 1.2;

export interface AureliaTownSite {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  /** Radians. The town's local frame is rotated by this about its centre. */
  readonly rotation: number;
}

/** The three towns. Positions must match `AURELIA_REGIONS` on the client. */
export const AURELIA_TOWN_SITES: readonly AureliaTownSite[] = [
  { id: 'willowmere', label: 'Willowmere', x: -318, z: 268, rotation: 0.18 },
  { id: 'emberfall', label: 'Emberfall', x: 296, z: -262, rotation: -0.28 },
  { id: 'greenford', label: 'Greenford', x: -58, z: 316, rotation: 0.06 },
];

// â”€â”€ Crownspire Citadel â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** `[x, z, width, depth]` â€” five curtain segments with two gate gaps. */
const CITADEL_CURTAIN_WALLS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, -46, 96, 2.6],
  [-48, 2, 2.6, 76],
  [48, 2, 2.6, 76],
  [-26, 44, 44, 2.6],
  [26, 44, 44, 2.6],
];
const CITADEL_TOWERS: ReadonlyArray<readonly [number, number]> = [
  [-42, -26], [42, -26], [-42, 30], [42, 30],
];
const CITADEL_GATE_X: readonly number[] = [-9, 9];
const CITADEL_GATE_Z = 44;
const CITADEL_CURTAIN_HEIGHT = 11;
/** Battlement spacing along the long axis of a curtain segment. */
const CITADEL_BATTLEMENT_STEP = 5;
const CITADEL_BATTLEMENT_WIDTH = 2.4;
const CITADEL_BATTLEMENT_HEIGHT = 1.6;

// â”€â”€ Verdant Hollow fort â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface AureliaFortSite {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  /** Height of the timber platform the fort stands on. */
  readonly platformHeight: number;
}

export const AURELIA_FORT_SITE: AureliaFortSite = {
  id: 'verdant-hollow',
  label: 'Verdant Hollow',
  x: 356,
  z: 292,
  platformHeight: 8,
};

const FORT_PLATFORM_SIZE = 48;
const FORT_PLATFORM_THICKNESS = 1.6;
const FORT_STILTS: ReadonlyArray<readonly [number, number]> = [
  [-20, -20], [20, -20], [-20, 20], [20, 20], [0, 0], [0, -20], [0, 20], [-20, 0], [20, 0],
];
const FORT_STILT_SIZE = 3.2;
const FORT_LONGHOUSES: ReadonlyArray<readonly [number, number]> = [
  [-14, -14], [14, -14], [-14, 14], [14, 14],
];
const FORT_LONGHOUSE_SIZE = 12;
const FORT_LONGHOUSE_DEPTH = 10;
const FORT_LONGHOUSE_HEIGHT = 7;
const FORT_THATCH_SIZE = 14.4;
const FORT_THATCH_DEPTH = 12.4;
const FORT_THATCH_HEIGHT = 3.4;
/** `[localX, localZ]` â€” the palisade ring; width runs along X, depth along Z. */
const FORT_PALISADE: ReadonlyArray<readonly [number, number]> = [
  [-23, 0], [23, 0], [0, -23], [0, 23],
];
const FORT_PALISADE_SPAN = 46;
const FORT_PALISADE_THICKNESS = 2.2;
const FORT_PALISADE_HEIGHT = 6;
const FORT_BUILD_LIFT = 0.8;

// â”€â”€ Outposts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * How far SOUTH of the authored anchor a building is placed.
 *
 * NOT ZERO, and the reason is a soft-lock rather than an aesthetic one: a player
 * capsule standing inside a box has `dx === 0 && dz === 0` for every candidate
 * until it is `halfExtent + radius` metres clear. No single movement step is ever
 * that long, so `resolveMovement` returns the origin every tick and the player
 * stands in the tower unable to walk, jump, or take a step. The anchor stays the
 * open ground you arrive on; the geometry moves.
 */
export const AURELIA_OUTPOST_BUILD_OFFSET_Z = 15;

export interface AureliaOutpostSite {
  readonly id: string;
  readonly label: string;
  /** The STANDING SPOT â€” what the spawn table and respawn anchors publish. */
  readonly x: number;
  readonly z: number;
  readonly towerHeight: number;
}

export const AURELIA_OUTPOST_SITES: readonly AureliaOutpostSite[] = [
  { id: 'greenward', label: 'Greenward', x: -196, z: 92, towerHeight: 12 },
  { id: 'sunwell', label: 'Sunwell', x: 178, z: 128, towerHeight: 12 },
  { id: 'ash-watch', label: 'Ash Watch', x: -142, z: -236, towerHeight: 14 },
  { id: 'riverwatch', label: 'Riverwatch', x: 196, z: -104, towerHeight: 12 },
  { id: 'saltgate', label: 'Saltgate', x: 22, z: -128, towerHeight: 11 },
];

const OUTPOST_TOWER_SIZE = 7;
const OUTPOST_HALL_WIDTH = 11;
const OUTPOST_HALL_DEPTH = 8;
const OUTPOST_HALL_BUILD_HEIGHT = 6;
/** Foundation padding either side, matching the client's `placeOnTerrain`. */
const OUTPOST_PAD_MARGIN = 1.6;
/**
 * The crown disc that caps every outpost tower, and the roof cone above it.
 *
 * Both were DRAWN by the client's `addOutpost` for the whole life of the map and
 * collided on NEITHER side: the builder drew `crown` (a radius-4.4 cylinder,
 * 1.6 tall, overhanging the 3.2-3.6-radius shaft) and `roof` (a radius-4 cone, 4
 * tall) straight onto the tower, and the server's table stopped at the shaft and
 * the hall pad. The two meshes are the tower's whole silhouette — a shot at the
 * conical roof passed through it, and a raycast that should have stopped at the
 * overhanging disc found nothing above the shaft's top face.
 *
 * The convention is the town roofs' one: a BOX standing in for the cone, at the
 * cone's bounding size, because the collision authorities speak axis-aligned
 * boxes and a cone approximated fat is safer than one approximated thin (a thin
 * approximation lets a graze through the visible roof). The lifts (0.8, 3.6) are
 * the builder's mesh lifts, transcribed like every other number here — the
 * geometry guard (`FrontierBuilderGeometryGuard`) is what keeps the two
 * transcriptions together.
 */
const OUTPOST_CROWN_WIDTH = 8.8;
const OUTPOST_CROWN_HEIGHT = 1.6;
const OUTPOST_CROWN_LIFT = 0.8;
const OUTPOST_ROOF_WIDTH = 8;
const OUTPOST_ROOF_HEIGHT = 4;
const OUTPOST_ROOF_LIFT = 3.6;

// â”€â”€ The builder â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function box(
  id: string,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  depth: number,
): AureliaStructureBox {
  return {
    id,
    position: { x, y, z },
    halfExtents: { x: width * 0.5, y: height * 0.5, z: depth * 0.5 },
  };
}

/**
 * A sunk foundation pad plus the body that stands on it.
 *
 * Mirrors `placeOnTerrain` in the builder. Returns ONE collider â€” the padded pad,
 * which fully contains the body â€” rather than two, because the client's pad is the
 * larger box and two nested boxes make a raycast that stops on the inner one look
 * like it passed through the outer.
 */
function placeOnTerrain(
  idPrefix: string,
  x: number,
  z: number,
  width: number,
  depth: number,
  buildHeight: number,
  out: AureliaStructureBox[],
): void {
  const padHalfWidth = width * 0.5 + OUTPOST_PAD_MARGIN;
  const padHalfDepth = depth * 0.5 + OUTPOST_PAD_MARGIN;
  const padLowest = lowestGroundUnder(x, z, padHalfWidth, padHalfDepth);
  const platform = padLowest + buildHeight;
  const bodyHeight = Math.max(0.6, platform - padLowest);

  out.push(box(
    `${idPrefix}_pad`,
    x,
    padLowest + bodyHeight * 0.5,
    z,
    padHalfWidth * 2,
    Math.max(1.5, bodyHeight),
    padHalfDepth * 2,
  ));
}

function pushTown(site: AureliaTownSite, out: AureliaStructureBox[]): void {
  const cos = Math.cos(site.rotation);
  const sin = Math.sin(site.rotation);
  const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
    x: site.x + lx * cos + lz * sin,
    z: site.z - lx * sin + lz * cos,
  });

  /** The client's `localMesh`: world XZ from the rotated local frame, world Y from the ground. */
  const local = (
    name: string,
    lx: number,
    lz: number,
    width: number,
    height: number,
    depth: number,
    lift = 0,
  ): void => {
    const world = toWorld(lx, lz);
    const worldGround = groundAt(world.x, world.z);
    out.push(box(
      `${site.id}_${name}`,
      world.x,
      worldGround + lift + height * 0.5,
      world.z,
      width,
      height,
      depth,
    ));
  };

  for (const [lx, lz, width, depth, height] of TOWN_HOUSES) {
    // THREE boxes per house on the client: foundation, body, roof. The roof is a
    // real blocker â€” a shot at the gable of a two-storey house must not pass â€” so
    // all three are reproduced rather than reduced to the body.
    local('foundation', lx, lz, width + 2, Math.max(0.6, height + 0.4), depth + 2, -height);
    local('house', lx, lz, width, height, depth, 0);
    local('roof', lx, lz, width + 1.8, 2.8, depth + 1.8, height);
  }

  for (const [lx, lz, width, depth] of TOWN_WALLS) {
    local('wall', lx, lz, width, TOWN_WALL_HEIGHT, depth, 0);
    local('battlement', lx, lz, width + 0.6, 1.2, depth + 0.6, TOWN_WALL_HEIGHT);
  }

  for (const lx of TOWN_GATE_POST_X) {
    local('gate_post', lx, TOWN_HALF_SPAN, 2.4, 7, 2.4, 0);
  }
  local('gate_arch', 0, TOWN_HALF_SPAN, 24, 2, 2.4, TOWN_GATE_ARCH_LIFT);

  const well = toWorld(0, 0);
  out.push(box(
    `${site.id}_well`,
    well.x,
    groundAt(well.x, well.z) + TOWN_WELL_HEIGHT * 0.5,
    well.z,
    TOWN_WELL_SIZE,
    TOWN_WELL_HEIGHT,
    TOWN_WELL_SIZE,
  ));
}

function pushCitadel(out: AureliaStructureBox[]): void {
  const citadelBase = groundAt(0, 0);

  // The terrace slab. Its collider is derived so the TOP lands on the mesh's top,
  // which is what keeps a player from standing inside the foundation with the
  // visible floor above their head.
  const terraceLowest = lowestGroundUnder(0, 0, CITADEL_TERRACE.halfWidth, CITADEL_TERRACE.halfDepth);
  const terraceHeight = Math.max(0.8, citadelBase - terraceLowest + 0.6);
  const terraceTop = terraceLowest + CITADEL_TERRACE.topLift;
  out.push(box(
    'crownspire_terrace',
    0,
    terraceTop - terraceHeight * 0.5,
    0,
    CITADEL_TERRACE.width,
    terraceHeight,
    CITADEL_TERRACE.depth,
  ));

  const citadel = (
    name: string,
    x: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    lift = 0,
  ): void => {
    out.push(box(
      `crownspire_${name}`,
      x,
      groundAt(x, z) + lift + height * 0.5,
      z,
      width,
      height,
      depth,
    ));
  };

  citadel('keep', 0, 0, 30, 22, 24, 0);
  citadel('keep_roof', 0, 0, 33, 4, 27, 22);
  citadel('inner_hall', 0, -32, 24, 13, 15, 0);
  citadel('inner_hall_roof', 0, -32, 27, 3, 18, 13);

  for (const [x, z] of CITADEL_TOWERS) {
    out.push(box('crownspire_tower', x, groundAt(x, z) + 10, z, 9, 20, 9));
  }

  for (const [x, z, width, depth] of CITADEL_CURTAIN_WALLS) {
    citadel('curtain', x, z, width, CITADEL_CURTAIN_HEIGHT, depth, 0);
    // The reach comes from the LONG axis, not from `width`.
    //
    // `width` is the wall's THICKNESS on three of the five segments â€” `[-48, 2, 2.6, 76]`
    // is a 76 m wall 2.6 m thick â€” so dividing by it produced exactly the
    // symptom reported from the live map: the two side walls each got ONE
    // battlement in the middle of 76 m, while the three X-running walls got
    // battlements stepped out to `x Â± width/2`. The north wall's 96 m meant
    // crenellations standing 47 m out in open ground, past the wall's own ends,
    // each one a collider the server and client both drew.
    //
    // Both sides of the wire run this loop â€” the collider handshake compares
    // them â€” so a fix in only one of the two files aborts the client's boot.
    // The old comment here said reproducing the quirk was the point; a quirk
    // that scatters 40 colliders across the courtyard is not worth reproducing.
    const reach = Math.floor(Math.max(width, depth) * 0.5 / CITADEL_BATTLEMENT_STEP);
    for (let offset = -reach; offset <= reach; offset += 1) {
      if (width > depth) {
        citadel(
          'battlement',
          x + offset * CITADEL_BATTLEMENT_STEP,
          z,
          CITADEL_BATTLEMENT_WIDTH,
          CITADEL_BATTLEMENT_HEIGHT,
          depth + 1,
          CITADEL_CURTAIN_HEIGHT,
        );
      } else {
        citadel(
          'battlement',
          x,
          z + offset * CITADEL_BATTLEMENT_STEP,
          width + 1,
          CITADEL_BATTLEMENT_HEIGHT,
          CITADEL_BATTLEMENT_WIDTH,
          CITADEL_CURTAIN_HEIGHT,
        );
      }
    }
  }

  for (const x of CITADEL_GATE_X) {
    citadel('gate', x, CITADEL_GATE_Z, 4, 12, 3, 0);
  }
}

function pushFort(out: AureliaStructureBox[]): void {
  const site = AURELIA_FORT_SITE;
  const fortBase = groundAt(site.x, site.z);

  const fort = (
    name: string,
    lx: number,
    lz: number,
    width: number,
    height: number,
    depth: number,
    lift = 0,
  ): void => {
    const worldX = site.x + lx;
    const worldZ = site.z + lz;
    out.push(box(
      `verdant_${name}`,
      worldX,
      groundAt(worldX, worldZ) + lift + height * 0.5,
      worldZ,
      width,
      height,
      depth,
    ));
  };

  fort('platform', 0, 0, FORT_PLATFORM_SIZE, FORT_PLATFORM_THICKNESS, FORT_PLATFORM_SIZE, site.platformHeight);

  for (const [lx, lz] of FORT_STILTS) {
    // The stilts are the only boxes in the whole layout whose HEIGHT is derived
    // from the terrain: each reaches from the forest floor up to the platform, so
    // a stilt on a slope is taller than one on flat ground.
    const worldX = site.x + lx;
    const worldZ = site.z + lz;
    const height = Math.max(2, site.platformHeight - (groundAt(worldX, worldZ) - fortBase));
    fort('stilts', lx, lz, FORT_STILT_SIZE, height, FORT_STILT_SIZE, 0);
  }

  for (const [lx, lz] of FORT_LONGHOUSES) {
    fort('longhouse', lx, lz, FORT_LONGHOUSE_SIZE, FORT_LONGHOUSE_HEIGHT, FORT_LONGHOUSE_DEPTH, site.platformHeight + FORT_BUILD_LIFT);
    fort('thatch', lx, lz, FORT_THATCH_SIZE, FORT_THATCH_HEIGHT, FORT_THATCH_DEPTH, site.platformHeight + FORT_BUILD_LIFT + FORT_LONGHOUSE_HEIGHT);
  }

  for (const [lx, lz] of FORT_PALISADE) {
    // Width follows the ring's orientation: a segment at lx = 0 runs along X, a
    // segment at lz = 0 runs along Z. Swapping them turns the fort's walls into
    // four short posts and leaves the palisade open on all four sides.
    fort(
      'palisade',
      lx,
      lz,
      lx === 0 ? FORT_PALISADE_SPAN : FORT_PALISADE_THICKNESS,
      FORT_PALISADE_HEIGHT,
      lz === 0 ? FORT_PALISADE_SPAN : FORT_PALISADE_THICKNESS,
      site.platformHeight + FORT_BUILD_LIFT,
    );
  }
}

function pushOutposts(out: AureliaStructureBox[]): void {
  for (const site of AURELIA_OUTPOST_SITES) {
    const buildX = site.x;
    const buildZ = site.z + AURELIA_OUTPOST_BUILD_OFFSET_Z;
    const base = groundAt(buildX, buildZ);

    out.push(box(
      `${site.id}_tower`,
      buildX,
      base + site.towerHeight * 0.5,
      buildZ,
      OUTPOST_TOWER_SIZE,
      site.towerHeight,
      OUTPOST_TOWER_SIZE,
    ));

    // The crown and the roof the client draws above it. These sat uncollided on
    // both sides while being the tower's most visible geometry — see the
    // constants' docblock. ENV-001.
    out.push(box(
      `${site.id}_crown`,
      buildX,
      base + site.towerHeight + OUTPOST_CROWN_LIFT,
      buildZ,
      OUTPOST_CROWN_WIDTH,
      OUTPOST_CROWN_HEIGHT,
      OUTPOST_CROWN_WIDTH,
    ));

    out.push(box(
      `${site.id}_roof`,
      buildX,
      base + site.towerHeight + OUTPOST_ROOF_LIFT,
      buildZ,
      OUTPOST_ROOF_WIDTH,
      OUTPOST_ROOF_HEIGHT,
      OUTPOST_ROOF_WIDTH,
    ));

    placeOnTerrain(
      `${site.id}_hall`,
      buildX + 12,
      buildZ,
      OUTPOST_HALL_WIDTH,
      OUTPOST_HALL_DEPTH,
      OUTPOST_HALL_BUILD_HEIGHT,
      out,
    );
  }
}

// ── Dungeon portal frames ─────────────────────────────────────────────────────
//
// The client's builder emits three structure colliders per overworld portal —
// two jambs and a lintel, at `base + 1.6` and `base + 3.2` over the portal's
// authored (x, z) — but the shared table carried none, so the builder's set was
// three boxes larger than the server's and every multiplayer join was refused
// with ERR_COLLIDER_SCHEMA_MISMATCH. The frame is solid authored geometry a
// player can bump into and a bullet can hit, so it belongs on BOTH sides:
// these boxes are transcribed from the builder's portal loop (the same
// convention as the outpost crown/roof above), and FrontierBuilderGeometryGuard
// compares them box for box.
function pushPortals(out: AureliaStructureBox[]): void {
  for (const portal of AURELIA_DUNGEON_PORTALS) {
    const baseY = groundAt(portal.x, portal.z);
    out.push(box(`${portal.id}_post_l`, portal.x - 1.0, baseY + 1.6, portal.z, 0.45, 3.2, 0.45));
    out.push(box(`${portal.id}_post_r`, portal.x + 1.0, baseY + 1.6, portal.z, 0.45, 3.2, 0.45));
    out.push(box(`${portal.id}_lintel`, portal.x, baseY + 3.2, portal.z, 2.45, 0.45, 0.55));
  }
}

// â”€â”€ The landmark sites â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
// Monuments, driven by the ONE table in `aurelia-landmarks.ts`. Unlike the
// towns and the citadel â€” two transcriptions the geometry guard compares â€”
// landmarks have a SINGLE transcription: the client builder draws exactly the
// boxes `buildLandmarkBoxes()` returns, so drift is structurally impossible
// for the colliders and the guard still proves the builder ROUTES all of them
// (a missed `addCollider` changes the count and fails the handshake).

/**
 * A box resting on the lowest ground under its footprint, sunk `sink` metres
 * into it. The top stays at `lowest + height` regardless of the sink, so a
 * monument never ends up shorter than authored just because it stands on a
 * slope â€” and the buried part is what keeps daylight from appearing under a
 * wall on broken ground.
 */
function groundedBox(
  id: string,
  x: number,
  z: number,
  width: number,
  height: number,
  depth: number,
  sink: number,
  out: AureliaStructureBox[],
): void {
  const lowest = lowestGroundUnder(x, z, width * 0.5, depth * 0.5);
  out.push(box(id, x, lowest + (height - sink) * 0.5, z, width, height + sink, depth));
}

/**
 * One windmill: ONE box, exactly the tower's footprint.
 *
 * Deliberately NOT `placeOnTerrain`'s pad: that helper adds a 1.6 m margin on
 * every side, which is right for a hall whose visual foundation covers the
 * overhang and wrong for a lone tower â€” the player would bump into an
 * invisible ring a metre and a half before the wall they can see. The sink
 * stands in for the foundation instead.
 */
function pushWindmill(
  site: Extract<LandmarkSite, { kind: 'windmill' }>,
  out: AureliaStructureBox[],
): void {
  groundedBox(
    `${site.id}_tower`,
    site.x,
    site.z,
    site.params.towerWidth,
    site.params.towerHeight,
    site.params.towerDepth,
    2,
    out,
  );
}

/**
 * The mountain monastery: a four-tier rock, a stair up its south face, an
 * abbey behind a gated curtain wall, and the relic shrine on the ground
 * where the pilgrim road ends.
 *
 * Every horizontal number derives from `baseSpan`/`summitSpan` (linear
 * taper), every height from `tierHeights`, so retuning the monument in the
 * data file moves ALL of it â€” tiers, rings, stair runs, wall span â€” and the
 * stair fitting its terrace is arithmetic (run = ring depth / steps), not a
 * hand-tuned constant that goes floating the first time someone edits a
 * height.
 */
function pushMonastery(
  site: Extract<LandmarkSite, { kind: 'mountain-monastery' }>,
  out: AureliaStructureBox[],
): void {
  const { baseSpan, summitSpan, tierHeights, shrineOffset } = site.params;
  const tiers = tierHeights.length;

  // Five spans for four tiers: `spans[0..3]` are the tiers themselves,
  // `spans[4]` is the summit reference the abbey is dimensioned from (it
  // never becomes a box â€” tier4's plateau is wider than the abbey, which is
  // the terrace the curtain wall stands back from).
  const spans: number[] = [];
  for (let index = 0; index <= tiers; index += 1) {
    spans[index] = baseSpan - (index * (baseSpan - summitSpan)) / tiers;
  }

  // The rock stands on the HIGHEST ground under its base, not the lowest. See
  // `highestGroundUnder`: with the lowest, the Spine's ~70 m of relief across a
  // 150 m footprint buried three of the four tiers and the silhouette read as a
  // tower on a summit rather than the colossal four-tier rock the params author.
  const padLowest = highestGroundUnder(site.x, site.z, baseSpan * 0.5, baseSpan * 0.5);
  const levels: number[] = [padLowest];
  for (let tier = 0; tier < tiers; tier += 1) {
    levels.push(levels[tier] + tierHeights[tier]);
  }

  // Tier 1 sinks 3 m (slope insurance); the rest stack exactly on the tier
  // below â€” coplanar interior faces, which are invisible and cost nothing.
  out.push(box(
    `${site.id}_tier1`,
    site.x,
    padLowest + (tierHeights[0] - 3) * 0.5,
    site.z,
    spans[0],
    tierHeights[0] + 3,
    spans[0],
  ));
  for (let tier = 1; tier < tiers; tier += 1) {
    out.push(box(
      `${site.id}_tier${tier + 1}`,
      site.x,
      levels[tier] + tierHeights[tier] * 0.5,
      site.z,
      spans[tier],
      tierHeights[tier],
      spans[tier],
    ));
  }
  const summit = levels[tiers];

  // The long stair up the south face â€” one flight per tier TRANSITION
  // (three flights: the base tier's own 24 m is a bare cliff wall, which is
  // what the valley should see anyway). Each flight stands on the exposed
  // RING of the tier below and climbs to the top of the tier above; its run
  // is exactly the ring depth, so the flight fits its terrace by arithmetic
  // rather than by a hand-tuned constant. Solid wedges: it is the monument's
  // face, not a path â€” box tops are not walkable floors (floors are terrain
  // plus the one Crownspire slab), so the pilgrimage walks the road to the
  // shrine, and the stair is what makes the ascent LEGIBLE from the valley.
  const STAIR_WIDTH = 11;
  for (let tier = 0; tier < tiers - 1; tier += 1) {
    const ringSouth = site.z + spans[tier] * 0.5; // outer edge of the ring
    const ringDepth = (spans[tier] - spans[tier + 1]) * 0.5;
    const rise = tierHeights[tier + 1]; // the tier the flight climbs TO
    const steps = Math.ceil(rise / 2); // 2 m risers: monumental, unmistakable
    const run = ringDepth / steps;
    const base = levels[tier + 1]; // top of the ring the flight stands on
    for (let step = 0; step < steps; step += 1) {
      const stepTop = base + ((step + 1) * rise) / steps;
      out.push(box(
        `${site.id}_stair${tier + 1}_s${String(step).padStart(2, '0')}`,
        site.x,
        base + (stepTop - base) * 0.5,
        ringSouth - (step + 0.5) * run,
        STAIR_WIDTH,
        stepTop - base,
        run,
      ));
    }
  }

  // The abbey, all inside the summit square.
  const wallSpan = summitSpan - 8;
  const wallHalf = wallSpan * 0.5;
  const wallT = 2.4;
  const wallH = 6;
  const wallZ = wallHalf - wallT * 0.5;

  out.push(box(`${site.id}_wall_n`, site.x, summit + wallH * 0.5, site.z - wallZ, wallSpan, wallH, wallT));
  out.push(box(`${site.id}_wall_e`, site.x + wallZ, summit + wallH * 0.5, site.z, wallT, wallH, wallSpan));
  out.push(box(`${site.id}_wall_w`, site.x - wallZ, summit + wallH * 0.5, site.z, wallT, wallH, wallSpan));

  // South wall, split around an 8 m gate: two segments flush with the corner
  // towers, posts on the gap edges, a lintel band across the top. A 9 m
  // opening under stone reads as "entrance" from the valley floor.
  const segWidth = (wallSpan - 8) * 0.5;
  for (const side of [-1, 1] as const) {
    const edge = side > 0 ? 'e' : 'w';
    out.push(box(
      `${site.id}_wall_s_${edge}`,
      site.x + side * (4 + segWidth * 0.5),
      summit + wallH * 0.5,
      site.z + wallZ,
      segWidth,
      wallH,
      wallT,
    ));
    out.push(box(
      `${site.id}_gate_post_${edge}`,
      site.x + side * 5.2,
      summit + 4.5,
      site.z + wallZ,
      2.4,
      9,
      wallT,
    ));
  }
  out.push(box(`${site.id}_gate_lintel`, site.x, summit + 10, site.z + wallZ, 10.4, 2, wallT));

  // Corner towers: outer faces flush with the wall corners, 5 m proud of the
  // wall walk. Keys are compass-local (e/n/s/w), south toward the pilgrim.
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    out.push(box(
      `${site.id}_tower_${sx < 0 ? 'w' : 'e'}${sz < 0 ? 'n' : 's'}`,
      site.x + sx * (wallHalf - 3),
      summit + 5.5,
      site.z + sz * (wallHalf - 3),
      6,
      11,
      6,
    ));
  }

  // Chapel (centre-north), bell tower (north-west, the tallest silhouette on
  // the skyline), reliquary (south-east, near the gate the pilgrim enters).
  out.push(box(`${site.id}_chapel`, site.x, summit + 4.5, site.z - 8, 16, 9, 9));
  out.push(box(`${site.id}_bell`, site.x - 15, summit + 9, site.z - 10, 7, 18, 7));
  out.push(box(`${site.id}_reliquary`, site.x + 12, summit + 3, site.z + 12, 6, 6, 6));

  // The relic shrine at the foot â€” the walkable heart of the landmark, on
  // the ground where the approach road ends, south of the rock and outside
  // every spawn zone's disc (the placement rules test enforces this).
  groundedBox(
    `${site.id}_shrine`,
    site.x + shrineOffset.x,
    site.z + shrineOffset.z,
    7,
    5,
    7,
    1.5,
    out,
  );
}

/**
 * A stepped pyramid temple: three square tiers, a ring of pillars around the
 * base, and an altar at the summit.
 *
 * The tiers stack exactly — tier n's top IS tier n+1's bottom — so the
 * pyramid reads as one solid mass. The pillars stand on the ground around
 * the base, not on the tiers, so they read as a colonnade approach. The
 * altar is a small box at the summit, the one piece of geometry that is
 * deliberately NOT a tier: it is what the pilgrim has climbed to reach.
 */
function pushTemple(
  site: Extract<LandmarkSite, { kind: 'temple' }>,
  out: AureliaStructureBox[],
): void {
  const { baseSpan, midSpan, topSpan, tierHeights, pillarCount, pillarRadius, pillarWidth, pillarHeight } = site.params;
  const tiers = tierHeights.length;

  // Three spans for three tiers: base, mid, top.
  const spans = [baseSpan, midSpan, topSpan];

  // The pyramid stands on the HIGHEST ground under its base — same reasoning
  // as the monastery: seated on the highest sample it stands clear of the
  // terrain everywhere in its footprint.
  const padHighest = highestGroundUnder(site.x, site.z, baseSpan * 0.5, baseSpan * 0.5);
  const levels: number[] = [padHighest];
  for (let tier = 0; tier < tiers; tier += 1) {
    levels.push(levels[tier] + tierHeights[tier]);
  }

  // Tier 1 sinks 2 m (slope insurance); the rest stack exactly.
  out.push(box(
    `${site.id}_tier1`,
    site.x,
    padHighest + (tierHeights[0] - 2) * 0.5,
    site.z,
    spans[0],
    tierHeights[0] + 2,
    spans[0],
  ));
  for (let tier = 1; tier < tiers; tier += 1) {
    out.push(box(
      `${site.id}_tier${tier + 1}`,
      site.x,
      levels[tier] + tierHeights[tier] * 0.5,
      site.z,
      spans[tier],
      tierHeights[tier],
      spans[tier],
    ));
  }
  const summit = levels[tiers];

  // The altar: a small box at the summit, the goal of the climb.
  out.push(box(
    `${site.id}_altar`,
    site.x,
    summit + 1,
    site.z,
    4,
    2,
    4,
  ));

  // The pillar ring: pillars stand on the ground around the base, not on
  // the tiers. Each is grounded so a pillar on the slope of the hill does
  // not float over the falloff.
  for (let index = 0; index < pillarCount; index += 1) {
    const angle = (index / pillarCount) * Math.PI * 2;
    const px = site.x + Math.cos(angle) * pillarRadius;
    const pz = site.z + Math.sin(angle) * pillarRadius;
    groundedBox(
      `${site.id}_pillar${String(index).padStart(2, '0')}`,
      px,
      pz,
      pillarWidth,
      pillarHeight,
      pillarWidth,
      1,
      out,
    );
  }
}

function pushLandmark(site: LandmarkSite, out: AureliaStructureBox[]): void {
  if (site.kind === 'windmill') pushWindmill(site, out);
  else if (site.kind === 'mountain-monastery') pushMonastery(site, out);
  else if (site.kind === 'necropolis') pushNecropolis(site, out);
  else if (site.kind === 'fortress') pushFortress(site, out);
  else if (site.kind === 'stone-circle') pushStoneCircle(site, out);
  else if (site.kind === 'temple') pushTemple(site, out);
}

/**
 * A ring of standing stones with an altar at its centre.
 *
 * Derived entirely from the params — `stones` uprights on a circle of
 * `ringRadius`, one altar stone at the centre taller by `altarLift`, and a low
 * kerb of `kerbRadius` — so retuning the ring is one number rather than nine
 * positions that would go stale. Every stone is `groundedBox`, which is what
 * keeps a ring on a hillside from having one upright floating over the falloff.
 */
function pushStoneCircle(
  site: Extract<LandmarkSite, { kind: 'stone-circle' }>,
  out: AureliaStructureBox[],
): void {
  const { ringRadius, stones, stoneWidth, stoneHeight, altarLift, kerbRadius } = site.params;

  for (let index = 0; index < stones; index += 1) {
    const angle = (index / stones) * Math.PI * 2;
    groundedBox(
      `${site.id}_stone${String(index).padStart(2, '0')}`,
      site.x + Math.cos(angle) * ringRadius,
      site.z + Math.sin(angle) * ringRadius,
      stoneWidth,
      stoneHeight,
      stoneWidth,
      1,
      out,
    );
  }

  // The altar: the one stone in the middle, taller by `altarLift`.
  groundedBox(
    `${site.id}_altar`,
    site.x,
    site.z,
    stoneWidth + 0.8,
    stoneHeight + altarLift,
    stoneWidth + 0.8,
    1,
    out,
  );

  // The kerb: a low ring of short blocks at the outer edge, which is what makes
  // the circle read as a PLACE rather than as nine stones dropped in a field.
  const kerbStones = Math.max(12, Math.round((2 * Math.PI * kerbRadius) / 4));
  for (let index = 0; index < kerbStones; index += 1) {
    const angle = (index / kerbStones) * Math.PI * 2;
    groundedBox(
      `${site.id}_kerb${String(index).padStart(2, '0')}`,
      site.x + Math.cos(angle) * kerbRadius,
      site.z + Math.sin(angle) * kerbRadius,
      1.6,
      1.2,
      1.6,
      0.6,
      out,
    );
  }
}

/**
 * The landmark boxes alone, in table order.
 *
 * The client builder calls this and draws what it gets â€” mesh per box, with
 * materials keyed off the box id's role suffix. That inversion is the whole
 * design: the server's blocking geometry and the client's rendered geometry
 * for landmarks are ONE list, and `FrontierBuilderGeometryGuard` proves the
 * builder routed every entry into the built set.
 */
export function buildLandmarkBoxes(): AureliaStructureBox[] {
  const out: AureliaStructureBox[] = [];
  for (const site of LANDMARK_SITES) pushLandmark(site, out);
  return out;
}

/**
 * A necropolis: a circular underground chamber complex with entrance hall
 * and burial niches. The server collider is a single large cylinder; the
 * client draws a ring of sepulchral pillars around it.
 *
 * The main chamber is half-buried: its bottom sits at ground level, and it
 * extends both above ground (visible silhouettes, entrance hall) and below
 * (the actual crypt). This gives a grounded appearance without needing a
 * separate "foundation" mesh.
 */
function pushNecropolis(
  site: Extract<LandmarkSite, { kind: 'necropolis' }>,
  out: AureliaStructureBox[],
): void {
  const radius = site.params.radius;
  const theme = site.params.theme;
  // The datum is the ground AT THE SITE, not the lowest under a 180 m square.
  // `lowestGroundUnder(radius * 2, radius * 2)` samples +-90 m, and both
  // ossuaries stand on an authored ridge: the sample came back 24-28 m below the
  // site's own ground, which buried the entire complex -- chamber top, entrance
  // floor and all -- under the hill it was authored to stand on. The later pass
  // undoing the builder, in the one function whose header warns about it.
  const ground = groundAt(site.x, site.z);

  // Entrance hall: sits exactly on the ground it is on. Its own centre, not the
  // site's and not the lowest under its 90 m span -- the hall reaches 63 m from
  // the site centre, which on an authored ridge is a different height from the
  // centre, and a slab that wide has no single level to sit on.
  const entranceZ = site.z + radius * 0.8;
  out.push(box(
    `${site.id}_entrance`,
    site.x,
    groundAt(site.x, entranceZ) + 1,
    entranceZ,
    radius * 2,
    2,
    radius * 1.2,
  ));

  // Main circular chamber: half-buried. Bottom at ground, top 45 m above,
  // so half is visible, half is the actual crypt below.
  const chamberY = ground - radius; // bottom of box = radius m underground
  out.push(box(`${site.id}_chamber`, site.x, chamberY, site.z, radius * 2, radius * 2, radius * 2));

  // Burial niches around the perimeter (12, spaced angularly)
  const niches = 12;
  const nicheWidth = radius * 0.6;
  const nicheDepth = radius * 1.5;
  for (let i = 0; i < niches; i += 1) {
    const angle = (i / niches) * Math.PI * 2;
    const nicheRadius = radius * 0.7;
    // A RING around the chamber, not a lopsided arc to one side of it.
    //
    // This carried a `+ radius` offset that pushed every niche 45 m to the
    // south, which at the Sickerwasser site aimed them straight at the Grey
    // Harbour spawn disc. Five of the twelve landed inside its 240 m radius
    // plus the 8 m margin â€” 234.5 m from the disc centre at the closest â€”
    // which is a soft-lock: a player or mob resolving in that box is inside
    // stone with the session's only exit being a quit, and the server's own
    // spawn validation cannot catch it because the collider is
    // `blocksMovement: false`. Removing the offset also makes the ensemble read
    // as a ring, which is what "around the perimeter" always said it was.
    const nicheX = site.x + Math.cos(angle) * nicheRadius;
    const nicheZ = site.z + Math.sin(angle) * nicheRadius;
    const nicheHeight = radius; // same as chamber height above ground
    // GROUNDED, like every other structure here. This used to be
    // `y: nicheHeight` â€” the literal 45 m written as the box's CENTRE â€” which
    // put every niche's floor at 22.5 m in the air. The ossuary's client
    // flourish draws the same boxes, so twelve stone pillars stood on nothing
    // across the whole ring. `groundedBox` samples the lowest ground under the
    // footprint and sinks the box into it, which is what keeps a niche on the
    // slope instead of hovering over its low corner.
    groundedBox(
      `${site.id}_niche${String(i).padStart(2, '0')}`,
      nicheX,
      nicheZ,
      nicheWidth,
      nicheHeight,
      nicheDepth,
      1.5,
      out,
    );
  }

  // thematischer Dekor-Overlay: nur client-seitig, keine Collider
  if (theme === 'skull') {
    // Skullâ€‘motif pilaster am Eingang (optisch, keine Box)
    // wird im Builder extra gezeichnet, hier wird nur die Boxâ€‘Liste geschlossen.
  }
  if (theme === 'crypt') {
    // Kryptaâ€‘Laternen an Nischen (ebenfalls client-seitig)
  }
}

/**
 * Eine Festung: rechteckiger Grundriss mit EcktÃ¼rmen, eines Tor an der
 * SÃ¼dseite und einer Patrouille entlang der Mauern.
 */
function pushFortress(
  site: Extract<LandmarkSite, { kind: 'fortress' }>,
  out: AureliaStructureBox[],
): void {
  const { wallSpan, gateX, towerCount, wallHeight } = site.params;
  const wallThickness = 4;
  const towerDiameter = 8;
  const halfSpan = wallSpan * 0.5;

  // THE GROUND LEVEL. Every Y below used to be a bare literal â€” walls centred
  // at `wallHeight * 0.5`, i.e. 4 m â€” which is the WORLD ORIGIN's height, not
  // the fortress's. `groundAt` is analytic noise around zero, so whether the
  // walls stood on the ground or hung in the air depended on where the noise
  // happened to put the surface under them. Sampled once across the whole
  // footprint at the LOWEST point, which is the one choice with no gap: the
  // low corner is flush and the high corner is buried, so daylight never
  // appears under a wall on broken ground. The opposite datum â€” the highest â€”
  // is what leaves a wall hanging over its low corner. Only the vertical
  // datum moved; every relative offset is unchanged.
  const ground = lowestGroundUnder(site.x, site.z, halfSpan, halfSpan);

  // Hauptmauer als Rechteck
  out.push(box(`${site.id}_wall_n`, site.x, ground + wallHeight * 0.5, site.z - halfSpan, wallSpan, wallHeight, wallThickness));
  out.push(box(`${site.id}_wall_e`, site.x + halfSpan, ground + wallHeight * 0.5, site.z, wallThickness, wallHeight, wallSpan));
  out.push(box(`${site.id}_wall_w`, site.x - halfSpan, ground + wallHeight * 0.5, site.z, wallThickness, wallHeight, wallSpan));
  out.push(box(`${site.id}_wall_s`, site.x, ground + wallHeight * 0.5, site.z + halfSpan, wallSpan, wallHeight, wallThickness));

  // EcktÃ¼rme (im Uhrzeigersinn ab NW)
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const tx = site.x + sx * (halfSpan - towerDiameter * 0.5);
    const tz = site.z + sz * (halfSpan - towerDiameter * 0.5);
    for (let t = 0; t < towerCount; t += 1) {
      const ty = ground + wallHeight * (0.5 + t * 0.6);
      out.push(box(
        // The CORNER is part of the id. It used to be `tower_${t}` alone, which
        // four corners Ã— three tiers shared: twelve boxes under three ids, so
        // the collider registry keyed by id kept the last three and silently
        // dropped nine. Both sides build this table, so nothing looked wrong â€”
        // the citadel's own landmark test catches it with
        // `new Set(ids).size === ids.length`, which is the only reason this is
        // visible at all.
        `${site.id}_tower_${sx < 0 ? 'w' : 'e'}${sz < 0 ? 'n' : 's'}_${t}`,
        tx,
        ty,
        tz,
        towerDiameter,
        wallHeight * 0.8,
        towerDiameter,
      ));
    }
  }

  // Toranlage an der SÃ¼dseite
  const gateLeftX = site.x + gateX - wallThickness * 0.5;
  const gateRightX = site.x + gateX + wallThickness * 0.5;
  out.push(box(`${site.id}_gate_l`, gateLeftX, ground + wallHeight * 0.5, site.z - wallThickness * 0.5, wallThickness, wallHeight, wallThickness));
  out.push(box(`${site.id}_gate_r`, gateRightX, ground + wallHeight * 0.5, site.z - wallThickness * 0.5, wallThickness, wallHeight, wallThickness));
  out.push(box(`${site.id}_gate_h`, site.x - wallSpan * 0.5, ground + wallHeight * 1.2, site.z, wallSpan, wallHeight * 0.4, wallThickness));
}

/**
 * Every building box in Aurelia, in world space, as half-extents.
 *
 * PURE, DETERMINISTIC, HEADLESS. No Three.js, no DOM, no module state, no clock â€”
 * the same two numbers in give the same boxes out on the server and in the browser,
 * which is the property that makes the server's hit detection mean anything.
 *
 * Roughly 300 boxes. That is a deliberate budget: enough that a wall blocks a shot,
 * few enough that a server-side raycast over them is not the frame's hot spot.
 * Vegetation is excluded â€” see the file header.
 *
 * MEMOISED, and that is a departure worth stating: the terrain module above refuses
 * to cache anything. This one has to, because the checksum below reads the same
 * boxes and the server already builds them once per session. Building them is not
 * free â€” roughly a hundred sunk foundations each take 49 terrain samples â€” so
 * computing the list twice per handshake would double a cost that is already
 * noticeable at world load.
 *
 * The cache is a memo of a pure function, not state: the first call computes, every
 * later call returns the same frozen array, and nothing can mutate it.
 */
let cachedBoxes: readonly AureliaStructureBox[] | null = null;

/** The boxes, built once. See the note above on why this one is memoised. */
export function getAureliaStructureColliders(): readonly AureliaStructureBox[] {
  if (cachedBoxes === null) cachedBoxes = Object.freeze(buildAureliaStructureColliders());
  return cachedBoxes;
}

/** The memoised accessor. Every call rebuilds nothing; see `getAureliaStructureColliders`. */
export function buildAureliaStructureColliders(): AureliaStructureBox[] {
  const out: AureliaStructureBox[] = [];

  for (const site of AURELIA_TOWN_SITES) pushTown(site, out);
  pushCitadel(out);
  // pushFort(out); removed — the verdant hollow fort visuals and colliders were
  // dropped from the client builder; keeping the server's fort boxes here would
  // mismatch the client's collider fingerprint and refuse every multiplayer join
  // with ERR_COLLIDER_SCHEMA_MISMATCH.
  //
  // RE-CHECKED 2026-12-05 before re-adding it: `buildSettlements` in
  // AureliaFrontierWorldBuilder.settlements.ts (which calls buildVerdantHollow)
  // has NO call site, and FrontierBuilderGeometryGuard compares the real built
  // client set against this table box-for-box. With pushFort enabled the table
  // had 22 boxes the client never declares, so the handshake would refuse.
  // Keep them out until the client builds the fort again.
  pushOutposts(out);
  pushPortals(out);
  // Landmarks last: their boxes come pre-built from the same table the
  // client draws from, so appending here is appending to BOTH sides.
  out.push(...buildLandmarkBoxes());

  return out;
}

/**
 * Quantisation for the checksum: millimetres.
 *
 * The hash must fire on a GEOMETRY change and must not fire on float noise. The
 * terrain function is deterministic by construction, so two engines should agree on
 * every bit â€” but a 1-ULP disagreement in a height sample would otherwise surface
 * as a hard boot abort over a map that is, to every measurable degree, correct.
 *
 * Millimetres is far below the smallest authored dimension here (the thinnest wall
 * is 1.4 m, the smallest half-extent 0.7 m), so nothing real is lost.
 */
const CHECKSUM_QUANTUM = 1000;

function quantize(value: number): number {
  return Math.round(value * CHECKSUM_QUANTUM);
}

/** FNV-1a, 32 bit â€” the same hash `MapCollisionData.computeChecksum` uses. */
function fnv1a(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * A fingerprint of a box list's GEOMETRY, comparable ACROSS processes.
 *
 * IDs ARE DELIBERATELY EXCLUDED, and sorting is deliberate. Both of those follow
 * from what this is compared against:
 *
 * The server's boxes come from `aurelia-structures.ts` and carry semantic ids
 * (`crownspire_keep`, `sunwell_tower`). The client's come from the world builder,
 * whose `addBlocker` names them positionally (`aurelia-blocker-${i}`) and whose mesh
 * names use different casing (`Greenward_tower` against `greenward_tower`). The
 * geometry is meant to be identical; the LABELS are each side's own business, and a
 * hash that includes them would report a mismatch on a map that agrees perfectly.
 *
 * Sorting removes the other half of that: the two lists are produced by the same
 * sequence of generation steps, but a future refactor that reorders two `push`es
 * would move every subsequent index while producing an identical set of boxes.
 * Comparing an ORDERED list would then abort the client over a reordering.
 *
 * So: same boxes in any order, any names, one hash. A box added, removed, moved or
 * resized still moves the hash â€” which is the entire requirement.
 *
 * EXPORTED so a test can prove the hash is SENSITIVE. A checksum test which only
 * asserts "the same input gives the same output" passes just as happily against a
 * function that returns a constant, and a constant checksum is precisely the failure
 * this exists to prevent.
 */
export function computeGeometryChecksum(boxes: readonly AureliaStructureBox[]): string {
  const rows = boxes.map((entry) => [
    quantize(entry.position.x),
    quantize(entry.position.y),
    quantize(entry.position.z),
    quantize(entry.halfExtents.x),
    quantize(entry.halfExtents.y),
    quantize(entry.halfExtents.z),
  ].join(','));
  rows.sort();
  return fnv1a(`aurelia-geometry:v1:${boxes.length}|${rows.join('|')}`);
}

/** The layout's own fingerprint â€” the geometry the SHARED TABLE describes. */
export function getAureliaStructureColliderChecksum(): string {
  return computeGeometryChecksum(getAureliaStructureColliders());
}
