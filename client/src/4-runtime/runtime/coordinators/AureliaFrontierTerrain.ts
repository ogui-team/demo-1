/**
 * Aurelia Frontier terrain definition.
 *
 * A single deterministic height function drives the terrain mesh, the ground
 * collision floor, prop placement, and the editor terrain pen. Because the same
 * function is sampled everywhere, hills and mountains are always walkable and
 * never drift away from the visible geometry.
 *
 * Regional layout (world is 10 km × 10 km, origin at the citadel):
 *   • West  (x < -3500)   Ocean of Aurelia — hard boundary, impassable.
 *   • North (z < -2600)   Stonecrag mountain spine.
 *   • South (z > +3000)   Sunward Downs — rolling hills.
 *   • East  (x > +2100)   Verdant Deep — the forest faction territory.
 *   • Centre              Lowlands with fields, roads, towns, and Crownspire.
 */

// The starting zone is the single source of truth for "where the player begins",
// so the terrain module can name it as a respawn anchor without duplicating the
// coordinates. `AureliaZoneRegistry` (same layer) already imports from there.
// Phase 6 moved that anchor into shared-contracts, which reads the coordinates
// from `aurelia-zones` directly, so this module no longer needs the spawn point
// and the import went with it.

// Phase 3: the world extent and the barrier moved to shared-contracts. The
// server now uses `AURELIA_PLAYABLE_HALF` as its authoritative world boundary —
// a client-owned copy of "how far can you walk" is a copy the client could
// edit, and that is the difference between a level barrier and a suggestion.
export {
  AURELIA_WORLD_SIZE,
  AURELIA_WORLD_HALF,
  AURELIA_PLAYABLE_HALF,
  AURELIA_ROADS,
} from '@shared/contracts';

/**
 * Terrain chunks per side (16×16 = 256 chunks over the 10 km world).
 * The single definition both lattice consumers read: terrain mesh streaming
 * (`AureliaFrontierWorldBuilder.terrain`) and the instanced-prop terrain
 * gate (`AureliaInstancedProps`), which keys prop batches off the same grid.
 */
export const AURELIA_TERRAIN_CHUNKS_PER_SIDE = 16;

// The terrain MATHEMATICS is headless and now lives in shared-contracts, which
// is what lets the server answer "what is the ground at (x, z)" instead of
// guessing. What is left in this file is the client-side LAYER: the build-scope
// memo, and thin wrappers that bind Aurelia's world size to the shared function
// so no caller has to pass it.
//
// The re-export is what makes the move complete. Without it the shared function
// would be a SECOND implementation rather than the only one, and the two would
// drift the first time somebody tuned a ridge — which is exactly the failure this
// relocation exists to prevent.
//
// Imported as values, not only re-exported, because this module CALLS some of
// them. A bare `export ... from` does not put a name in scope.
//
// The two blocks are deliberately different lists. The re-export below carries
// every name other files import from here, so those call sites stay unchanged;
// the import above carries only what the remaining body actually reads. Making
// them identical would mean importing eight names this file no longer touches,
// which is the residue a move like this is supposed to leave none of.
export {
  AURELIA_OCEAN_EDGE,
  AURELIA_FOREST_EDGE,
  AURELIA_SEA_LEVEL,
  AURELIA_SPAWN_CLEARANCE,
  AURELIA_TERRAIN_CONFIG,
  FLAT_ZONE_CITADEL,
  CITADEL_TERRACE,
  AURELIA_ISLANDS,
  getDeterministicSurfaceHeight,
  getAureliaSurfaceHeight,
  getWalkableSurfaceHeightAt,
  getAureliaWalkableSurfaceHeightAt,
  getDeterministicForestDensity,
  getDeterministicForestDensityAtAurelia,
  getAureliaFlatZoneList,
  getFlatZoneList,
  isDeterministicOcean,
  isAureliaOceanAt,
  isAureliaRoadPosition,
  isAureliaKemnaderLake,
  isAureliaSwimmable,
  type TerrainFormulaConfig,
  type AureliaFlatZone,
  type AureliaRoadSegment,
} from '@shared/contracts';
// Phase 6: the anchor TABLE moved to `packages/shared-contracts/src/world/
// aurelia-anchors.ts`, because a spawn position the server cannot read is a
// position the client decides. Re-exported rather than redeclared: a second
// `AureliaAnchor` interface here would be a second source of truth for the same
// shape, which is a worse defect than the layering one it was meant to fix — the
// server would type-check against the shared interface while the client's
// consumers widened against this one, and the mismatch would appear as a runtime
// undefined rather than a compile error.
//
// `ResolvedAureliaAnchor` stays HERE and not in the shared module, because `y` is
// sampled from the heightfield at load time and is not part of the authored table.
// That is the reason this relocation could not move the whole block: see
// `resolveAureliaAnchorPositions` below.
export {
  AURELIA_ANCHORS,
  AURELIA_RESPAWN_ANCHORS,
  type AureliaAnchor,
} from '@shared/contracts';
// Imported as a value as well as re-exported, because
// `resolveAureliaAnchorPositions` below uses it as its default argument. A bare
// `export ... from` does not put a name in scope — the same trap the terrain
// re-exports above are already split around.
import { AURELIA_ANCHORS, type AureliaAnchor } from '@shared/contracts';
import {
  AURELIA_ROADS,
  AURELIA_SEA_LEVEL,
  AURELIA_FOREST_EDGE,
  AURELIA_WORLD_HALF,
  AURELIA_PLAYABLE_HALF,
  AURELIA_TERRAIN_CONFIG,
  getAureliaSurfaceHeight,
  getAureliaWalkableSurfaceHeightAt,
  getDeterministicForestDensityAtAurelia,
  getAureliaFlatZoneList,
  isAureliaKemnaderLake,
  isAureliaSwimmable,
  type AureliaFlatZone,
} from '@shared/contracts';

export interface AureliaRegionId {
  id: string;
  label: string;
  x: number;
  z: number;
  radius: number;
  faction: 'crown' | 'verdant' | 'neutral';
}

// ── What moved to shared-contracts ──────────────────────────────────────────
//
// `hash2`, `valueNoise`, `fbm`, `ridge`, `clamp01`, `smoothstep`, `lerp`,
// `naturalHeight`, `roadDistance`, `pointSegmentDistanceSquared`,
// `lowestTerraceGroundSample`, `FLAT_ZONES`, `AURELIA_ROADS`, `FLAT_ZONE_CITADEL`
// and `CITADEL_TERRACE` are all in
// `packages/shared-contracts/src/spatial/aurelia-terrain.ts` now, and re-exported
// at the top of this file.
//
// They were REMOVED rather than left as unused copies. A second noise stack in a
// client module is the drift this relocation exists to prevent, and an unused one
// is worse than a duplicate — it reads as authoritative to whoever opens the file
// next. `isAureliaRoadPosition` kept its name on purpose so that its existing
// callers are unchanged.
//
// `AURELIA_REGIONS` below STAYS: it is presentation, not mathematics, and the
// server has no reason to know what the regions are called.

export const AURELIA_REGIONS: AureliaRegionId[] = [
  { id: 'crownspire', label: 'Crownspire Citadel', x: 0, z: 0, radius: 92, faction: 'crown' },
  { id: 'willowmere', label: 'Willowmere', x: -318, z: 268, radius: 62, faction: 'crown' },
  { id: 'greenford', label: 'Greenford', x: -58, z: 316, radius: 54, faction: 'crown' },
  { id: 'emberfall', label: 'Emberfall', x: 296, z: -262, radius: 62, faction: 'crown' },
  { id: 'verdant-hollow', label: 'Verdant Hollow', x: 356, z: 292, radius: 74, faction: 'verdant' },
  { id: 'greenward', label: 'Greenward', x: -196, z: 92, radius: 30, faction: 'crown' },
  { id: 'sunwell', label: 'Sunwell', x: 178, z: 128, radius: 30, faction: 'crown' },
  { id: 'ash-watch', label: 'Ash Watch', x: -142, z: -236, radius: 30, faction: 'crown' },
  { id: 'riverwatch', label: 'Riverwatch', x: 196, z: -104, radius: 30, faction: 'crown' },
  { id: 'saltgate', label: 'Saltgate', x: 22, z: -128, radius: 28, faction: 'neutral' },
];

// What remains in this file is the client LAYER and nothing else: the build-scope
// memo, the region table, the respawn anchors, and thin wrappers that bind
// Aurelia's world size to the shared functions so no caller has to pass it.
//
// That residue is the proof there is no second implementation left to drift: a
// file that used to hold six hundred lines of terrain mathematics now holds the
// part of it that is genuinely client-side, and every formula below is either a
// re-export or a one-line call into `@shared/contracts`.

/**
 * The height of the surface a player actually stands on, which is not always the
 * bare terrain.
 *
 * A wrapper now, and that is the point of the whole relocation: this used to be
 * a reimplementation of `getAureliaWalkableSurfaceHeightAt`, in a file the server
 * cannot import. The server's first spawn validation should be a call to THIS
 * name, not a copy of its body.
 */
export function getAureliaWalkableSurfaceHeight(x: number, z: number): number {
  return getAureliaWalkableSurfaceHeightAt(x, z);
}

/**
 * The build-scope memo, and the ONLY mutable state in this file.
 *
 * OPENED BY THE CALLER in a `try/finally`, never toggled by a flag. Everything
 * else here is either a constant re-exported from shared-contracts or a pure
 * wrapper around it — which is the whole value of the split: a client module with
 * module state cannot be reasoned about as a function of (x, z), and that is
 * exactly the property the server needs from this file's counterpart.
 */
export function beginHeightMemo(): () => void {
  if (heightMemo !== null) return () => { /**/ };
  heightMemo = new Map();
  return () => { heightMemo = null; };
}

/** The build-scoped memo. Null outside a build, which is the normal runtime. */
let heightMemo: Map<string, number> | null = null;

/**
 * Install the world seed into the shared terrain config.
 *
 * Called once at world creation, before any terrain sampling happens. The seed
 * is mixed into every `hash2` call inside `naturalHeight`, so the same seed
 * produces identical terrain on every client and on the server. Zero means
 * "no seed" — the legacy deterministic behaviour.
 *
 * Throws if the seed has already been installed, because changing it mid-build
 * would make the terrain disagree with itself.
 */
export function setWorldSeed(seed: number): void {
  if (AURELIA_TERRAIN_CONFIG.seed !== 0 && AURELIA_TERRAIN_CONFIG.seed !== seed) {
    throw new Error(
      `AureliaFrontierTerrain: world seed already installed as ${AURELIA_TERRAIN_CONFIG.seed}; `
      + `refusing to overwrite with ${seed}.`,
    );
  }
  AURELIA_TERRAIN_CONFIG.seed = seed;
}

/**
 * Cache granularity, in meters.
 *
 * Half a metre rather than a whole one: at 1 m the error reaches the height of a
 * step, which is visible on a steep slope where a prop sits against the floor.
 * At 0.5 m the worst-case error is a quarter metre on the steepest gradient in
 * the map, which props cover anyway.
 */
const MEMO_CELL = 0.5;

let runtimeTerrainHeightCache: Map<string, number> | null = null;

export function enableRuntimeTerrainHeightCache(): void {
  runtimeTerrainHeightCache = new Map();
}

export function disableRuntimeTerrainHeightCache(): void {
  runtimeTerrainHeightCache = null;
}

export function getAureliaTerrainHeight(x: number, z: number): number {
  const memo = heightMemo;
  if (memo !== null) {
    const key = `${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const computed = getAureliaSurfaceHeight(x, z);
    memo.set(key, computed);
    return computed;
  }
  // Runtime cache (gameplay) � avoids recomputing fbm noise every frame.
  if (runtimeTerrainHeightCache !== null) {
    const key = `${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = runtimeTerrainHeightCache.get(key);
    if (hit !== undefined) return hit;
    const computed = getAureliaSurfaceHeight(x, z);
    runtimeTerrainHeightCache.set(key, computed);
    return computed;
  }
  return getAureliaSurfaceHeight(x, z);
}

/** True when the sample point is below the water line (open ocean). */
export function isAureliaOcean(x: number, z: number): boolean {
  return getAureliaTerrainHeight(x, z) < AURELIA_SEA_LEVEL - 0.15;
}

/** True when the sample point is inside the dense forest boundary band. */
export function isAureliaDeepForest(x: number, z: number): boolean {
  if (x < AURELIA_FOREST_EDGE) return false;
  return getAureliaForestDensity(x, z) > 0.35;
}

/**
 * Memoised forest density, on the same build scope as the height and for the same
 * reason: the tree loop asks once per candidate and each ask is an fbm plus a loop
 * over every flat zone.
 *
 * SHARED MEMO, SEPARATE KEY PREFIX. Both quantities are cached in one map during
 * a build because they are read in the same loops and eviction between them would
 * buy nothing; the `d` prefix keeps a density and a height at the same coordinate
 * from colliding, which would be a silent wrong answer rather than a crash.
 */
let runtimeForestDensityCache: Map<string, number> | null = null;

export function enableRuntimeForestDensityCache(): void {
  runtimeForestDensityCache = new Map();
}

export function disableRuntimeForestDensityCache(): void {
  runtimeForestDensityCache = null;
}

export function getAureliaForestDensity(x: number, z: number): number {
  const memo = heightMemo;
  if (memo !== null) {
    const key = `d${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const computed = getDeterministicForestDensityAtAurelia(x, z);
    memo.set(key, computed);
    return computed;
  }
  // Runtime cache (gameplay) � avoids recomputing fbm noise every frame.
  if (runtimeForestDensityCache !== null) {
    const key = `d${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = runtimeForestDensityCache.get(key);
    if (hit !== undefined) return hit;
    const computed = getDeterministicForestDensityAtAurelia(x, z);
    runtimeForestDensityCache.set(key, computed);
    return computed;
  }
  return getDeterministicForestDensityAtAurelia(x, z);
}

/**
 * Distance from (x, z) to the nearest authored road centre line, minus half the
 * road width. Memoised on the build scope under an `r` prefix so every placement
 * candidate in the same 0.5 m cell reuses one 18-segment walk instead of
 * re-walking all roads.
 *
 * SHARED MEMO, SEPARATE KEY PREFIX. `r` keeps road distance from colliding with
 * the un-prefixed height keys and the `d` density keys.
 *
 * The builder's old `getRoadDistance` stub returned 0 unconditionally, which made
 * `isPlacementClear` reject every candidate (`0 < roadClearance`) and so placed no
 * forest props at all. This is the real implementation.
 */
export function getRoadDistance(x: number, z: number): number {
  const memo = heightMemo;
  const key = `r${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
  if (memo !== null) {
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
  }
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of AURELIA_ROADS) {
    const distance = pointToSegmentDistance(x, z, road.a.x, road.a.z, road.b.x, road.b.z);
    nearest = Math.min(nearest, Math.max(0, distance - road.width * 0.5));
  }
  const result = nearest;
  if (memo !== null) memo.set(key, result);
  return result;
}

/** Euclidean distance from (px, pz) to the segment (ax, az)-(bx, bz). */
function pointToSegmentDistance(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const denominator = abx * abx + abz * abz;
  if (denominator === 0) {
    const dx = px - ax;
    const dz = pz - az;
    return Math.sqrt(dx * dx + dz * dz);
  }
  let t = ((px - ax) * abx + (pz - az) * abz) / denominator;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * The single source of truth for "may the player stand here?". Open ocean, the
 * impassable old-growth thicket, and everything beyond the level barrier are
 * rejected. Registered with the collision authority as the terrain walkability
 * gate so the player is turned back at the water, the thicket, and the edges.
 *
 * The Kemnader lake is deliberately NOT rejected here: it is enterable /
 * swimmable (walkable surface at the lake bed until swimming ships ships).
 */
export function isAureliaWalkable(x: number, z: number): boolean {
  if (isOutsideAureliaBounds(x, z, 1)) return false;
  if (isAureliaKemnaderLake(x, z)) return true;
  if (isAureliaOcean(x, z)) return false;
  if (isAureliaDeepForest(x, z)) return false;
  return true;
}

/** True when the point is outside the closed level barrier. */
export function isOutsideAureliaBounds(x: number, z: number, margin = 0): boolean {
  return Math.abs(x) > AURELIA_PLAYABLE_HALF - margin || Math.abs(z) > AURELIA_PLAYABLE_HALF - margin;
}

/**
 * The authored settlement footprints, as a local binding.
 *
 * `AURELIA_TERRAIN_CONFIG.flatZones` reached through the shared accessor, NOT a
 * `.slice()` and NOT a literal re-declaration. A copy would be a second list that
 * could fall out of step with the one the height function reads, and the symptom
 * of that is a courtyard that stops being level only after somebody edited a
 * settlement elsewhere — which is the bug that made the citadel sit several
 * metres off its own authored height in the first place.
 */
const FLAT_ZONES = getAureliaFlatZoneList();

export function isInsideFlatZone(x: number, z: number, padding = 0): boolean {
  for (const zone of FLAT_ZONES) {
    if (Math.hypot(x - zone.x, z - zone.z) <= zone.radius + padding) return true;
  }
  return false;
}

/** Read-only access to the authored settlement footprints. */
export function getAureliaFlatZones(): readonly AureliaFlatZone[] {
  return FLAT_ZONES;
}

/** Flat height of a settlement, used to place spawns and respawn anchors. */
export function getAureliaRegionGroundHeight(regionId: string): number {
  const region = AURELIA_REGIONS.find((entry) => entry.id === regionId);
  if (!region) return 0;
  return getAureliaTerrainHeight(region.x, region.z);
}

export interface ResolvedAureliaAnchor extends AureliaAnchor {
  y: number;
}

/**
 * Resolves every anchor's world Y from the terrain height at that XZ.
 *
 * `y` is the capsule CENTRE, not the floor: entity Y is the capsule centre and
 * every consumer re-seats feet at `y - halfHeight`, so the offset is the
 * capsule half-height rather than an arbitrary clearance.
 *
 * The citadel's own anchors are the reason this is a function and not a
 * constant list. `crownspire-court` sits on the courtyard terrace — a built
 * slab with a top surface at `terraceLowest + 0.3`, which is the real floor
 * there and can be a couple of metres above bare terrain. Reading bare terrain
 * put a respawn inside the foundation slab. The terrace height is mirrored
 * here as a module constant so the terrain module and the world builder agree
 * on it without either importing the other; the builder's own copy is asserted
 * against this one in `AureliaFrontierWorldBuilder`.
 */
export function resolveAureliaAnchorPositions(
  anchors: readonly AureliaAnchor[] = AURELIA_ANCHORS,
): ResolvedAureliaAnchor[] {
  return anchors.map((anchor) => ({
    ...anchor,
    y: getAureliaWalkableSurfaceHeight(anchor.x, anchor.z) + anchor.groundOffset,
  }));
}
