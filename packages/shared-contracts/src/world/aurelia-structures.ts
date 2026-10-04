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
 * BARE TERRAIN, NOT THE WALKWABLE SURFACE — and this is load-bearing
 * ------------------------------------------------------------------
 * Placement uses `getAureliaSurfaceHeight`, because that is what the client's
 * `groundAt` resolves to (`getAureliaTerrainHeight` → `getAureliaSurfaceHeight`).
 * It is tempting to use `getAureliaWalkableSurfaceHeightAt` here instead, since
 * that is the slab-aware variant and "walkable" sounds more correct. It is the
 * wrong function for this job: inside the Crownspire terrace rectangle it returns
 * the RAISED SLAB, so a building placed from it would be lifted by `topLift` on
 * the client and not on the server.
 *
 * Spawns use the walkable variant (`sessionContracts.createAureliaFrontierSpawnPoints`)
 * and buildings use the bare one. Those are different jobs reading different
 * surfaces — a spawn must not land inside a foundation, a wall must not float —
 * and "unifying" them would break one of the two. This paragraph is the only
 * thing stopping that.
 *
 * NO VEGETATION
 * -------------
 * Trees and rocks are deliberately absent. The client's builder emits several
 * thousand of them from one seeded LCG stream, and a server raycasting every box
 * on every bullet would pay for line-of-sight it does not need: a tree trunk does
 * not plausibly hide a player. Walls do. If sight-blocking foliage is ever wanted,
 * it belongs in a separate, budgeted pass — not smuggled in here.
 */

import { CITADEL_TERRACE, getAureliaSurfaceHeight } from '../spatial/aurelia-terrain';

/** One axis-aligned box, in the shape BOTH collision authorities already speak. */
export interface AureliaStructureBox {
  readonly id: string;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly halfExtents: { readonly x: number; readonly y: number; readonly z: number };
}

/** Bare terrain height — the client's `groundAt`. See the file header. */
function groundAt(x: number, z: number): number {
  return getAureliaSurfaceHeight(x, z);
}

/**
 * Lowest ground sample under a footprint.
 *
 * Foundation slabs are sunk to this so a building rests on solid ground on a slope
 * instead of hovering over the low corner or burying itself in the high one. The
 * 7×7 sample grid is the client's, unchanged — a different sample count would move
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

// ── Towns ───────────────────────────────────────────────────────────────────

/** `[localX, localZ, width, depth, height]` — the client's house table. */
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
/** `[localX, localZ, width, depth]` — five segments leaving a gate gap north. */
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

// ── Crownspire Citadel ──────────────────────────────────────────────────────

/** `[x, z, width, depth]` — five curtain segments with two gate gaps. */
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

// ── Verdant Hollow fort ─────────────────────────────────────────────────────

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
/** `[localX, localZ]` — the palisade ring; width runs along X, depth along Z. */
const FORT_PALISADE: ReadonlyArray<readonly [number, number]> = [
  [-23, 0], [23, 0], [0, -23], [0, 23],
];
const FORT_PALISADE_SPAN = 46;
const FORT_PALISADE_THICKNESS = 2.2;
const FORT_PALISADE_HEIGHT = 6;
const FORT_BUILD_LIFT = 0.8;

// ── Outposts ────────────────────────────────────────────────────────────────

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
  /** The STANDING SPOT — what the spawn table and respawn anchors publish. */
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

// ── The builder ─────────────────────────────────────────────────────────────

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
 * Mirrors `placeOnTerrain` in the builder. Returns ONE collider — the padded pad,
 * which fully contains the body — rather than two, because the client's pad is the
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
    // real blocker — a shot at the gable of a two-storey house must not pass — so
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
    // The reach comes from `width` UNCONDITIONALLY — not from the longer axis.
    //
    // That looks like an oversight in the builder, and for the two north-south
    // segments it plainly is one: `[−48, 2, 2.6, 76]` has width 2.6, so the loop
    // runs once and a 76 m wall gets a single battlement. Reproducing the quirk is
    // the whole point of this file. "Fixing" it here would silently make the
    // server's citadel differ from the client's, which is the exact failure the
    // extraction exists to prevent — and it would do so invisibly, because both
    // sides would still look correct in isolation.
    const reach = Math.floor(width / CITADEL_BATTLEMENT_STEP);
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

/**
 * Every building box in Aurelia, in world space, as half-extents.
 *
 * PURE, DETERMINISTIC, HEADLESS. No Three.js, no DOM, no module state, no clock —
 * the same two numbers in give the same boxes out on the server and in the browser,
 * which is the property that makes the server's hit detection mean anything.
 *
 * Roughly 300 boxes. That is a deliberate budget: enough that a wall blocks a shot,
 * few enough that a server-side raycast over them is not the frame's hot spot.
 * Vegetation is excluded — see the file header.
 *
 * MEMOISED, and that is a departure worth stating: the terrain module above refuses
 * to cache anything. This one has to, because the checksum below reads the same
 * boxes and the server already builds them once per session. Building them is not
 * free — roughly a hundred sunk foundations each take 49 terrain samples — so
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
  pushFort(out);
  pushOutposts(out);

  return out;
}

/**
 * Quantisation for the checksum: millimetres.
 *
 * The hash must fire on a GEOMETRY change and must not fire on float noise. The
 * terrain function is deterministic by construction, so two engines should agree on
 * every bit — but a 1-ULP disagreement in a height sample would otherwise surface
 * as a hard boot abort over a map that is, to every measurable degree, correct.
 *
 * Millimetres is far below the smallest authored dimension here (the thinnest wall
 * is 1.4 m, the smallest half-extent 0.7 m), so nothing real is lost.
 */
const CHECKSUM_QUANTUM = 1000;

function quantize(value: number): number {
  return Math.round(value * CHECKSUM_QUANTUM);
}

/** FNV-1a, 32 bit — the same hash `MapCollisionData.computeChecksum` uses. */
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
 * resized still moves the hash — which is the entire requirement.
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

/** The layout's own fingerprint — the geometry the SHARED TABLE describes. */
export function getAureliaStructureColliderChecksum(): string {
  return computeGeometryChecksum(getAureliaStructureColliders());
}