/**
 * Aurelia Frontier terrain elevation — HEADLESS.
 *
 * WHY THIS FILE IS IN shared-contracts AND NOT IN THE CLIENT
 * --------------------------------------------------------
 * The height function has exactly one job: given (x, z), return a number. It is
 * pure, deterministic and side-effect free, and it decides three things that MUST
 * agree or the game breaks in ways that look like something else:
 *
 *   - where the player's capsule rests (collision authority)
 *   - where the terrain MESH is drawn
 *   - where a spawn or respawn point is placed
 *
 * When the first two lived on the client and the third was decided by a
 * callback, the third had no way to ask the same question: the server could not
 * validate a spawn, could not not know whether a client was standing in a
 * citadel wall, and every consumer that wanted the height had to import a
 * client module to get it. The spawn fallback that put a player inside the
 * Crownspire keep was the visible end of that.
 *
 * So the mathematics lives here, where the server, the client mesh generator and
 * the spawn resolver all call the SAME function. There is no client copy to drift.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * No `TerrainHeightProvider`. That class exists because the EDITOR can edit the
 * terrain at runtime, and an edited heightfield has to be able to override the
 * authored one. It stays on the client, it layers on top of this function, and
 * nothing in this file knows or cares that it exists — which is what keeps this
 * file importable from Node with no Three.js, no DOM and no engine.
 *
 * No memoisation, no cache, no module state. This is a function of two numbers,
 * and a function with module state cannot be trusted to be a function.
 */

/** Where the ocean starts taking over from the beach. */
export const AURELIA_OCEAN_EDGE = -430;
/** Where the deep forest starts. */
export const AURELIA_FOREST_EDGE = 430;

export const AURELIA_SEA_LEVEL = -1.6;

/**
 * Height of the player's feet above the terrain when a spawn or respawn point
 * is relocated. Matches the launch coordinator's `GROUND_SPAWN_CLEARANCE` so both
 * paths drop the player onto the surface identically.
 */
export const AURELIA_SPAWN_CLEARANCE = 1.0;

export interface AureliaFlatZone {
  x: number;
  z: number;
  radius: number;
  feather: number;
  height: number;
}

export interface AureliaRoadSegment {
  a: { x: number; z: number };
  b: { x: number; z: number };
  width: number;
}

/**
 * Everything the height function needs to know about a map.
 *
 * WHY A CONFIG OBJECT AND NOT A PARAMETER
 * --------------------------------------
 * The function used to take `worldHalf: number`. That is one Aurelia assumption
 * in the signature, and it means a caller on a different map still has to know
 * the SHAPE of Aurelia's world to ask the right question — the server would have
 * to import `AURELIA_WORLD_HALF` to compute Aurelia's ground, which is the
 * coupling this file was extracted to remove, one level up.
 *
 * With a config the caller describes ITS OWN map and this function never learns
 * Aurelia's name. It is also the shape that scales: a second map needs a second
 * config, not a second fork of the noise composition, and the two cannot disagree
 * because there is only one implementation.
 *
 * EVERY FIELD IS REQUIRED, deliberately. An optional field with a default is a
 * field whose default has to be Aurelia-shaped, and a heightfield generated with
 * the wrong sea level is a map where the shoreline is somewhere it should not be.
 */
export interface TerrainFormulaConfig {
  /** Half the world extent in meters. 512 for a 1024 m map. */
  readonly worldHalf: number;
  /** Height of the water plane. Terrain below it is ocean. */
  readonly seaLevel: number;
  /** Normalised X where the ocean basin takes over. Negative, west. */
  readonly oceanEdge: number;
  /** Normalised X where the deep forest highlands begin. Positive, east. */
  readonly forestEdge: number;
  /** Settlements, keeps and fields: level ground with a feathered edge. */
  readonly flatZones: readonly AureliaFlatZone[];
  /** Road corridors, flattened and smoothed along their length. */
  readonly roads: readonly AureliaRoadSegment[];
  /**
   * A built slab the terrain has to yield to — the Crownspire courtyard.
   *
   * Inside this rectangle the walkable surface is the SLAB, not the heightfield,
   * and it sits `topLift` above the lowest ground beneath it. That is why
   * `getAureliaWalkableSurfaceHeightAt` exists at all: bare terrain inside the
   * courtyard puts a spawn inside the foundation, with the visible floor above
   * the player's head.
   *
   * OPTIONAL, and optional because most maps have no raised slab. A map without
   * one gets `getDeterministicSurfaceHeight` and no special case.
   */
  readonly slab?: {
    readonly halfWidth: number;
    readonly halfDepth: number;
    readonly topLift: number;
  };
}

/**
 * The Crownspire citadel pad.
 *
 * Named and exported because it is the one settlement the terrain bugs were all
 * about: it is the map centre, it is where a naive spawn fallback lands, and it
 * is the pad that the road blend used to undo. Exported so a test can assert
 * against it — its authored height cannot change without the courtyard
 * following it.
 */
export const FLAT_ZONE_CITADEL: AureliaFlatZone = { x: 0, z: 0, radius: 78, feather: 54, height: 0 };

/**
 * The Crownspire courtyard slab.
 *
 * Here rather than in the world builder because the slab is the answer to "what
 * is the floor at (0, 0)" and the server needs it as much as the builder does.
 * One definition, so the visible floor and the walkable floor cannot drift.
 */
export const CITADEL_TERRACE = {
  width: 56 * 2,
  depth: 50 * 2,
  halfWidth: 56,
  halfDepth: 50,
  topLift: 0.3,
} as const;

/**
 * Settlements, keeps, and fields must sit on level ground, otherwise roads and
 * buildings float over the noise. Each zone overrides the height near its centre
 * and feathers back into the natural terrain.
 */
const FLAT_ZONES: readonly AureliaFlatZone[] = [
  FLAT_ZONE_CITADEL,
  { x: -318, z: 268, radius: 52, feather: 44, height: 1.4 },
  { x: 296, z: -262, radius: 52, feather: 44, height: 2.2 },
  { x: 356, z: 292, radius: 62, feather: 52, height: 6.5 },
  { x: -58, z: 316, radius: 44, feather: 38, height: 1.8 },
  { x: -196, z: 92, radius: 26, feather: 24, height: 2.4 },
  { x: 178, z: 128, radius: 26, feather: 24, height: 2.9 },
  { x: -142, z: -236, radius: 26, feather: 24, height: 3.4 },
  { x: 196, z: -104, radius: 26, feather: 24, height: 2.6 },
  { x: 22, z: -128, radius: 24, feather: 22, height: 1.1 },
];

export const AURELIA_ROADS: readonly AureliaRoadSegment[] = [
  { a: { x: -300, z: 268 }, b: { x: -58, z: 120 }, width: 11 },
  { a: { x: -58, z: 120 }, b: { x: 0, z: 18 }, width: 11 },
  { a: { x: 0, z: 18 }, b: { x: 190, z: -96 }, width: 11 },
  { a: { x: 0, z: 18 }, b: { x: -22, z: 180 }, width: 10 },
  { a: { x: -22, z: 180 }, b: { x: -58, z: 316 }, width: 10 },
  { a: { x: 0, z: 18 }, b: { x: 210, z: 210 }, width: 9 },
  { a: { x: 210, z: 210 }, b: { x: 356, z: 292 }, width: 9 },
  { a: { x: 0, z: 18 }, b: { x: 296, z: -262 }, width: 10 },
  { a: { x: 0, z: 18 }, b: { x: -196, z: 92 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 178, z: 128 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: -142, z: -236 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 196, z: -104 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 22, z: -128 }, width: 7 },

  // ── The four corridors (2026-10-09) ────────────────────────────────────
  // Each road runs OUT OF the lowlands and THROUGH its corridor's zone
  // centres, so the road, the district chain and the map overlay all describe
  // the same route. Roads do four things automatically from this one table:
  // flatten a walkable grade (terrain), clear props off the way (builder),
  // draw the ribbon mesh (builder) and bake onto the world map
  // (`AureliaMapProjection`). No count assertion exists on this table, so
  // appending segments is data-only work.
  //
  // Widths taper 9 → 6 outward: a highway out of the citadel narrows to a
  // track at the far station, which is what makes distance legible on the map.
  //
  // NORTH — Stonecrag: citadel → verge → pass → spine → the High Kirk.
  { a: { x: 0, z: 18 }, b: { x: -30, z: -420 }, width: 9 },
  { a: { x: -30, z: -420 }, b: { x: -60, z: -780 }, width: 8 },
  { a: { x: -60, z: -780 }, b: { x: -140, z: -1500 }, width: 8 },
  { a: { x: -140, z: -1500 }, b: { x: -40, z: -2350 }, width: 7 },
  { a: { x: -40, z: -2350 }, b: { x: 170, z: -3250 }, width: 6 },
  // EAST — Verdant Deep: the fort → briar → edge → grove → verge.
  { a: { x: 356, z: 292 }, b: { x: 760, z: 330 }, width: 8 },
  { a: { x: 760, z: 330 }, b: { x: 1350, z: 420 }, width: 8 },
  { a: { x: 1350, z: 420 }, b: { x: 1950, z: 330 }, width: 7 },
  { a: { x: 1950, z: 330 }, b: { x: 2450, z: 480 }, width: 6 },
  // SOUTH — Sunward Downs: greenford → crossing → folds → fold → abbey → vigil.
  { a: { x: -58, z: 316 }, b: { x: -70, z: 820 }, width: 8 },
  { a: { x: -70, z: 820 }, b: { x: -330, z: 1450 }, width: 7 },
  { a: { x: -330, z: 1450 }, b: { x: 60, z: 2200 }, width: 7 },
  { a: { x: 60, z: 2200 }, b: { x: -160, z: 3050 }, width: 7 },
  { a: { x: -160, z: 3050 }, b: { x: -180, z: 3750 }, width: 6 },
  // WEST — the coast: junction → march → cliff → wrack → Grey Harbour.
  { a: { x: -58, z: 120 }, b: { x: -820, z: 90 }, width: 8 },
  { a: { x: -820, z: 90 }, b: { x: -1550, z: 180 }, width: 7 },
  { a: { x: -1550, z: 180 }, b: { x: -2350, z: 60 }, width: 7 },
  { a: { x: -2350, z: 60 }, b: { x: -3150, z: 150 }, width: 6 },

  // ── The pilgrim approach (2026-10-09) ──────────────────────────────────
  // Last stretch of the north road, from the High Kirk anchor to the foot
  // of the Bergkloster: it ends 5 m short of the rock's south face, where
  // the relic shrine stands off to the west. Deliberate terminal geometry —
  // the monastery test requires a road ENDPOINT near the rock and keeps
  // every other landmark clear of corridors.
  { a: { x: 170, z: -3250 }, b: { x: 170, z: -3560 }, width: 7 },
];

/**
 * THE AURELIA CONFIG, as data.
 *
 * Exported rather than inlined at the call sites so that the client and the
 * server cannot each assemble their own version of "what Aurelia looks like" —
 * which is the exact failure that put a player inside a citadel.
 *
 * PLACED AFTER THE CONSTANTS IT READS, and that ordering is load-bearing. This
 * object referenced `FLAT_ZONES`, `AURELIA_ROADS` and `CITADEL_TERRACE` from
 * above its own declaration site, which is a temporal-dead-zone read: `const`
 * bindings are not initialised until their declaration executes, so the
 * module threw `Cannot access 'FLAT_ZONES' before initialization` on load — 14
 * TypeScript errors and, at runtime, a terrain module that never finished
 * evaluating. Declaring it last makes the dependency order match the source
 * order; the alternative (hoisting, or a getter) would only hide the ordering
 * constraint instead of satisfying it.
 */
// 10km map configuration - world half is 5000m (total 10km diameter)
export const AURELIA_TERRAIN_CONFIG: TerrainFormulaConfig = {
  worldHalf: 5000,
  seaLevel: AURELIA_SEA_LEVEL,
  oceanEdge: AURELIA_OCEAN_EDGE,
  forestEdge: AURELIA_FOREST_EDGE,
  flatZones: FLAT_ZONES,
  roads: AURELIA_ROADS,
  slab: {
    halfWidth: CITADEL_TERRACE.halfWidth,
    halfDepth: CITADEL_TERRACE.halfDepth,
    topLift: CITADEL_TERRACE.topLift,
  },
};

// 10km map world boundaries (suffixed to avoid conflict with aurelia-zones)
// Total world diameter: 10,000m
// Playable area: 9,800m (allows for edge rampart)
export const AURELIA_WORLD_HALF_10KM = 5000;
export const AURELIA_PLAYABLE_HALF_10KM = 4900;
export const AURELIA_WORLD_SIZE_10KM = 10000;

// ── Noise primitives ───────────────────────────────────────────────────────
// All integer-based and deterministic across engines. `Math.imul` is required:
// the naive `a * b` overflows into a float beyond 2^53 and gives DIFFERENT noise
// on different engines, which is the classic way a "deterministic" world stops
// being one the moment a second machine generates it.

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0 || 1e-6));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, z: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(x0, z0);
  const b = hash2(x0 + 1, z0);
  const c = hash2(x0, z0 + 1);
  const d = hash2(x0 + 1, z0 + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Fractal Brownian motion in the range [-1, 1]. */
function fbm(x: number, z: number, octaves: number): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    sum += (valueNoise(x * frequency, z * frequency) * 2 - 1) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Sharp ridged noise used for the mountain spine. */
function ridge(x: number, z: number, octaves: number): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    const n = 1 - Math.abs(valueNoise(x * frequency, z * frequency) * 2 - 1);
    sum += n * n * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.11;
  }
  return norm > 0 ? sum / norm : 0;
}

function pointSegmentDistanceSquared(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const denominator = abx * abx + abz * abz;
  if (denominator === 0) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = clamp01(((px - ax) * abx + (pz - az) * abz) / denominator);
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

/** True when the point is on or beside a road corridor. */
export function isAureliaRoadPosition(x: number, z: number): boolean {
  for (const road of AURELIA_ROADS) {
    const corridor = road.width * 0.5 + 7;
    if (pointSegmentDistanceSquared(x, z, road.a.x, road.a.z, road.b.x, road.b.z) < corridor * corridor) {
      return true;
    }
  }
  return false;
}

/** Distance to the nearest road centre line, used for flattening. */
function roadDistance(config: TerrainFormulaConfig, x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of config.roads) {
    const distance = Math.sqrt(pointSegmentDistanceSquared(x, z, road.a.x, road.a.z, road.b.x, road.b.z));
    nearest = Math.min(nearest, Math.max(0, distance - road.width * 0.5));
  }
  return nearest;
}

/**
 * Natural (pre-flattening) terrain height.
 *
 * THE FORMULA. Given a config and two coordinates, the world's shape before any
 * settlement or road is applied. Read top to bottom this is the whole terrain:
 *
 *   rolling lowlands          two fbm octaves, the base landform
 *   Stonecrag Spine           ridged noise across the northern edge
 *   north-west shoulder       a second, lower ridge so it is not one wall
 *   Sunward Downs              softer fbm band in the south
 *   Verdant Deep               highlands in the east
 *   beach shelf + basin        the ocean, in the west
 *   land floor                 a lift so no land sits under the water plane
 *   edge rampart               a rise at the boundary, so the edge is terrain
 *
 * The band edges are NORMALISED (`nx = x / worldHalf`), which is what makes one
 * implementation serve maps of different sizes: a 2 km map and a 20 km map get
 * the same silhouette, scaled.
 *
 * Note that no Aurelia identifier appears below. Every world-shaped number comes
 * from the config, and the shape constants are the same across all maps because
 * they describe a landscape, not a location.
 */
function naturalHeight(config: TerrainFormulaConfig, x: number, z: number): number {
  const nx = x / config.worldHalf;
  const nz = z / config.worldHalf;

  // Base landform - broader rolling hills for 10km map
  let height = fbm(x * 0.0018, z * 0.0018, 4) * 8.0;
  height += fbm(x * 0.0055, z * 0.0055, 3) * 2.1;

  // Stonecrag Spine across the northern edge - huge mountains!
  const spineBand = smoothstep(0.52, 0.9, -nz);
  if (spineBand > 0) {
    // Amplified ridge for massive mountains: 80m base, up to 520m peaks
    const spine = ridge(x * 0.0025, z * 0.0025, 5);
    height += spineBand * (80 + spine * 440);
  }

  // A second, lower ridge in the north-west so the map is not a single wall.
  const shoulderBand = smoothstep(0.62, 0.95, -nz) * smoothstep(0.15, 0.72, -nx);
  if (shoulderBand > 0) {
    // Moderate ridges extending from the spine
    height += shoulderBand * ridge(x * 0.004, z * 0.004, 3) * 34;
  }

  // Sunward Downs in the south - softer rolling hills
  const downsBand = smoothstep(0.6, 0.94, nz);
  if (downsBand > 0) {
    height += downsBand * (7.0 + fbm(x * 0.003, z * 0.003, 3) * 11.0);
  }

  // Verdant Deep highlands in the east - rolling foothills
  const forestBand = smoothstep(0.42, 0.92, nx);
  if (forestBand > 0) {
    height += forestBand * (9.0 + fbm(x * 0.004, z * 0.004, 3) * 15.0);
  }

  // Beach shelf and ocean basin in the west.
  //
  // THE BAND EDGES ARE SHAPE CONSTANTS AND STAY HARD-CODED.
  // `config.oceanEdge` is the WORLD coordinate where water begins.
  const oceanBand = smoothstep(-0.7, -0.88, nx);
  if (oceanBand > 0) {
    const basin = -3.0 - oceanBand * 20 - fbm(x * 0.005, z * 0.005, 3) * 3.0;
    height = lerp(height, basin, oceanBand);
  }

  // Keep the shoreline from spiking above the water line.
  if (nx < -0.74 && height > config.seaLevel + 1.2) {
    height = Math.min(height, config.seaLevel + 1.2 + (-nx - 0.74) * 12);
  }

  // Outside the ocean basin the land must never dip under the water line, or the
  // single sea-level plane would show as random ponds across the lowlands.
  // The lift is deliberately soft so the rolling hills survive.
  if (oceanBand <= 0) {
    const minimumLand = config.seaLevel + 1.1;
    if (height < minimumLand) {
      height = minimumLand + (minimumLand - height) * 0.14;
    }
  }

  // Rise the very edge of the playable map into an impassable rampart so the
  // barrier reads as terrain rather than an invisible wall.
  // Amplified edge rampart for 10km map
  const edge = Math.max(Math.abs(nx), Math.abs(nz));
  const edgeBand = smoothstep(0.9, 1.0, edge);
  height += edgeBand * 60;

  return height;
}

/**
 * The authored terrain height of an arbitrary map. Two numbers in, one number
 * out.
 *
 * THE FUNCTION THE SERVER NEEDS. "Is (x, z) inside a wall", "where does a player
 * standing at (x, z) have their feet", "can a spawn go there" — all three are
 * this call, and all three were previously unavailable outside the client because
 * the arithmetic lived in 4-runtime where Node cannot import it.
 *
 * The CONFIG is what makes that true rather than merely possible. With a bare
 * `worldHalf` parameter the caller still had to know Aurelia's extent, which meant
 * importing `AURELIA_WORLD_HALF` from the contracts layer — the coupling this
 * file exists to remove, one level up. With a config the caller describes its own
 * map and nothing here learns Aurelia's name.
 *
 * PURE. No module state, no cache, no clock, no randomness that is not seeded by
 * the coordinates themselves. Calling it twice with the same arguments returns
 * the same number, on every engine, in every process — which is what "the same
 * function on both sides" means, and it is the property the whole extraction was
 * for.
 */
export function getDeterministicSurfaceHeight(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  let height = naturalHeight(config, x, z);

  // ORDER MATTERS: road corridors first, settlement pads second.
  //
  // It used to be the other way round — pads, then roads — and that silently
  // undid the pads. Nine roads converge on the citadel at (0, 18), well inside
  // the 78 m flat zone, and each one pulled the courtyard back toward the raw
  // fbm by up to 72 %. The citadel pad is authored at height 0 and came out of
  // the height function several metres away from it, while the citadel meshes were
  // placed against the same function — so the visual floor and the walkable floor
  // drifted apart, and a spawn computed from the function ended up inside the
  // foundation slab.
  //
  // Authored intent, from the top of the terrain module: "Settlements, keeps, and
  // fields must sit on level ground." A road arriving at a town should blend into
  // the town over its 54 m feather, not cut through it. Applying the pad last is
  // what makes that true.
  const roadOffset = roadDistance(config, x, z);
  if (roadOffset < 22) {
    const weight = 1 - smoothstep(6, 22, roadOffset);
    const smoothed =
      naturalHeight(config, x * 0.16, z * 0.16) * 0.5
      + naturalHeight(config, x, z) * 0.5;
    height = lerp(height, smoothed, weight * 0.72);
  }

  // Level the settlement footprints.
  for (const zone of config.flatZones) {
    const distance = Math.hypot(x - zone.x, z - zone.z);
    if (distance > zone.radius + zone.feather) continue;
    const weight = distance <= zone.radius
      ? 1
      : 1 - smoothstep(zone.radius, zone.radius + zone.feather, distance);
    height = lerp(height, zone.height, weight);
  }

  return height;
}

/**
 * The authored terrain height at AURELIA's world coordinates.
 *
 * A named convenience over `getDeterministicSurfaceHeight(x, z,
 * AURELIA_TERRAIN_CONFIG)`, and nothing more. It exists so the client call sites
 * read `getAureliaSurfaceHeight(x, z)` rather than repeating the config
 * argument — and so that a caller who forgets the config gets a type error
 * rather than a height computed against the wrong map.
 */
export function getAureliaSurfaceHeight(x: number, z: number): number {
  return getDeterministicSurfaceHeight(x, z, AURELIA_TERRAIN_CONFIG);
}

/**
 * Lowest terrain under the configured slab.
 *
 * Not cached, deliberately. The client CAN edit the terrain at runtime through
 * `TerrainHeightProvider`, and this function sits below that layer, so a cache
 * here would seat spawns against a surface that no longer exists. Forty-nine
 * samples of a pure function is not worth trading correctness for, and this is
 * reached only by spawn and anchor resolution, never per frame.
 *
 * `worldHalf` is no longer a parameter here and the reason is a bug this would
 * otherwise have hidden: it was threaded through unchanged while the slab it
 * sampled AROUND stayed Aurelia's. A caller on a different map got that map's
 * terrain with Aurelia's courtyard dimensions.
 */
function lowestSlabGroundSample(config: TerrainFormulaConfig): number {
  const slab = config.slab;
  if (slab === undefined) return Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  const samples = 3;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      const px = (ix / samples) * slab.halfWidth;
      const pz = (iz / samples) * slab.halfDepth;
      lowest = Math.min(lowest, getDeterministicSurfaceHeight(px, pz, config));
    }
  }
  return lowest;
}

/**
 * The height of the surface a player actually stands on, which is not always the
 * bare terrain.
 *
 * Bare terrain is the ground OUTSIDE built structures. A raised slab — the
 * Crownspire courtyard — is the floor inside its rectangle, and sampling terrain
 * there put spawns and respawn anchors inside the foundation, with the visible
 * floor above their head.
 *
 * Returns the higher of the two surfaces, which is the one a capsule would
 * actually rest on: the collision floor prefers whichever is above, so this
 * mirrors that choice rather than inventing a second rule.
 *
 * THIS IS THE FUNCTION THE SERVER NEEDS. "Is (x, z) inside the citadel?" is not
 * answerable from a height alone — it is answerable from this one, and the spawn
 * resolver is a caller of it rather than a reimplementation.
 */
export function getWalkableSurfaceHeightAt(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  const terrain = getDeterministicSurfaceHeight(x, z, config);
  const slab = config.slab;
  // A map with no slab takes the early return and pays nothing. That is the
  // common case and it is why `slab` is optional rather than required.
  if (slab === undefined) return terrain;
  if (Math.abs(x) > slab.halfWidth || Math.abs(z) > slab.halfDepth) return terrain;
  return Math.max(terrain, lowestSlabGroundSample(config) + slab.topLift);
}

/** The walkable surface at Aurelia's world coordinates. */
export function getAureliaWalkableSurfaceHeightAt(x: number, z: number): number {
  return getWalkableSurfaceHeightAt(x, z, AURELIA_TERRAIN_CONFIG);
}

/**
 * 0 = open lowland, 1 = dense old-growth forest.
 *
 * The settlement clearings use the SAME `smoothstep` expression the client used,
 * not an algebraically-equal rearrangement. `1 - weight` happens to evaluate
 * identically, and "happens to" is exactly the word that describes every terrain
 * bug which came from two engines disagreeing about a point four decimals in.
 */
export function getDeterministicForestDensity(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  const nx = x / config.worldHalf;
  const base = smoothstep(0.3, 0.95, nx);
  const clumps = fbm(x * 0.0075, z * 0.0075, 3) * 0.5 + 0.5;
  let density = clamp01(base * (0.5 + clumps * 0.8));

  for (const zone of config.flatZones) {
    const distance = Math.hypot(x - zone.x, z - zone.z);
    if (distance > zone.radius + zone.feather) continue;
    density *= smoothstep(zone.radius, zone.radius + zone.feather, distance);
  }
  return clamp01(density);
}

/** True when the sample point is below the water line (open ocean). */
export function isDeterministicOcean(x: number, z: number, config: TerrainFormulaConfig): boolean {
  return getDeterministicSurfaceHeight(x, z, config) < config.seaLevel - 0.15;
}

/** True when Aurelia's water covers (x, z). */
export function isAureliaOceanAt(x: number, z: number): boolean {
  return isDeterministicOcean(x, z, AURELIA_TERRAIN_CONFIG);
}

/** Forest density at Aurelia's world coordinates. */
export function getDeterministicForestDensityAtAurelia(x: number, z: number): number {
  return getDeterministicForestDensity(x, z, AURELIA_TERRAIN_CONFIG);
}

/** The authored flat zones of a config, read-only. */
export function getFlatZoneList(config: TerrainFormulaConfig): readonly AureliaFlatZone[] {
  return config.flatZones;
}

/** Aurelia's flat zones, read-only. */
export function getAureliaFlatZoneList(): readonly AureliaFlatZone[] {
  return AURELIA_TERRAIN_CONFIG.flatZones;
}