/**
 * Aurelia Frontier terrain definition.
 *
 * A single deterministic height function drives the terrain mesh, the ground
 * collision floor, prop placement, and the editor terrain pen. Because the same
 * function is sampled everywhere, hills and mountains are always walkable and
 * never drift away from the visible geometry.
 *
 * Regional layout (world is 1024 m × 1024 m, origin at the citadel):
 *   • West  (-512 … -430)  Ocean of Aurelia — hard boundary, impassable.
 *   • North (-512 … -430)  Stonecrag mountain spine.
 *   • South ( +430 … +512)  Sunward Downs — rolling hills.
 *   • East  ( +430 … +512)  Verdant Deep — the forest faction territory.
 *   • Centre              Lowlands with fields, roads, towns, and Crownspire.
 */

// The starting zone is the single source of truth for "where the player begins",
// so the terrain module can name it as a respawn anchor without duplicating the
// coordinates. `AureliaZoneRegistry` (same layer) already imports from there.
import { AURELIA_STARTING_SPAWN } from '../../content/AureliaSpawnZones';

// Phase 3: the world extent and the barrier moved to shared-contracts. The
// server now uses `AURELIA_PLAYABLE_HALF` as its authoritative world boundary —
// a client-owned copy of "how far can you walk" is a copy the client could
// edit, and that is the difference between a level barrier and a suggestion.
export {
  AURELIA_WORLD_SIZE,
  AURELIA_WORLD_HALF,
  AURELIA_PLAYABLE_HALF,
} from '@shared/contracts';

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
  AURELIA_ROADS,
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
  type TerrainFormulaConfig,
  type AureliaFlatZone,
  type AureliaRoadSegment,
} from '@shared/contracts';
import {
  AURELIA_SEA_LEVEL,
  AURELIA_FOREST_EDGE,
  AURELIA_WORLD_HALF,
  AURELIA_PLAYABLE_HALF,
  AURELIA_TERRAIN_CONFIG,
  getAureliaSurfaceHeight,
  getAureliaWalkableSurfaceHeightAt,
  getDeterministicForestDensityAtAurelia,
  getAureliaFlatZoneList,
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
 * Cache granularity, in meters.
 *
 * Half a metre rather than a whole one: at 1 m the error reaches the height of a
 * step, which is visible on a steep slope where a prop sits against the floor.
 * At 0.5 m the worst-case error is a quarter metre on the steepest gradient in
 * the map, which props cover anyway.
 */
const MEMO_CELL = 0.5;

export function getAureliaTerrainHeight(x: number, z: number): number {
  const memo = heightMemo;
  if (memo === null) return getAureliaSurfaceHeight(x, z);
  const key = `${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const computed = getAureliaSurfaceHeight(x, z);
  memo.set(key, computed);
  return computed;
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
export function getAureliaForestDensity(x: number, z: number): number {
  const memo = heightMemo;
  if (memo === null) return getDeterministicForestDensityAtAurelia(x, z);
  const key = `d${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const computed = getDeterministicForestDensityAtAurelia(x, z);
  memo.set(key, computed);
  return computed;
}

/**
 * The single source of truth for "may the player stand here?". Open ocean, the
 * impassable old-growth thicket, and everything beyond the level barrier are
 * rejected. Registered with the collision authority as the terrain walkability
 * gate so the player is turned back at the water, the thicket, and the edges.
 */
export function isAureliaWalkable(x: number, z: number): boolean {
  if (isOutsideAureliaBounds(x, z, 1)) return false;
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

export interface AureliaAnchor {
  id: string;
  label: string;
  x: number;
  z: number;
  /** Player eye/centre offset above the ground surface. */
  groundOffset: number;
  kind: 'settlement' | 'citadel' | 'outpost' | 'fort';
}

/**
 * Player spawn and respawn anchors. The Y value is derived from the terrain at
 * load time by {@link resolveAureliaAnchorPositions}, never hard-coded, so the
 * compass, the respawn director, and the spawn system can never desync from
 * the heightfield.
 */
export const AURELIA_ANCHORS: readonly AureliaAnchor[] = [
  { id: 'willowmere-gate', label: 'Willowmere Gate', x: -318, z: 268, groundOffset: 0.8, kind: 'settlement' },
  { id: 'willowmere-square', label: 'Willowmere Square', x: -300, z: 246, groundOffset: 0.8, kind: 'settlement' },
  { id: 'emberfall-square', label: 'Emberfall Square', x: 296, z: -262, groundOffset: 0.8, kind: 'settlement' },
  { id: 'crownspire-gate', label: 'Crownspire Gate', x: 0, z: 66, groundOffset: 0.8, kind: 'citadel' },
  { id: 'crownspire-court', label: 'Crownspire Court', x: 0, z: 18, groundOffset: 0.8, kind: 'citadel' },
  { id: 'greenford-square', label: 'Greenford', x: -58, z: 316, groundOffset: 0.8, kind: 'settlement' },
  { id: 'greenward', label: 'Greenward', x: -196, z: 92, groundOffset: 0.8, kind: 'outpost' },
  { id: 'sunwell', label: 'Sunwell', x: 178, z: 128, groundOffset: 0.8, kind: 'outpost' },
  { id: 'ash-watch', label: 'Ash Watch', x: -142, z: -236, groundOffset: 0.8, kind: 'outpost' },
  { id: 'riverwatch', label: 'Riverwatch', x: 196, z: -104, groundOffset: 0.8, kind: 'outpost' },
  { id: 'saltgate', label: 'Saltgate', x: 22, z: -128, groundOffset: 0.8, kind: 'outpost' },
  { id: 'verdant-hollow', label: 'Verdant Hollow', x: 356, z: 292, groundOffset: 0.8, kind: 'fort' },
];

/**
 * The player's own starting point, promoted to a respawn anchor.
 *
 * Sunwell is authored as an `outpost`, so the `kind` filter below used to drop
 * it. The respawn policy picks the NEAREST candidate by XZ, so a player who
 * died in the opening minutes was thrown 188 m to Crownspire — the death read
 * as being teleported across the map, and the citadel was sealed by the gate
 * barrier, so they landed unable to move. The point the player starts at is
 * always a legitimate place to come back to.
 */
const STARTING_RESPAWN_ANCHOR: AureliaAnchor = {
  id: 'aurelia-start',
  label: 'Sunwell Meadow',
  x: AURELIA_STARTING_SPAWN.x,
  z: AURELIA_STARTING_SPAWN.z,
  groundOffset: 0.8,
  kind: 'outpost',
};

/** Respawn anchors: towns, the citadel, and the starting meadow. */
export const AURELIA_RESPAWN_ANCHORS: readonly AureliaAnchor[] = (() => {
  const base = AURELIA_ANCHORS.filter((anchor) => anchor.kind !== 'outpost');
  const alreadyCovered = base.some(
    (anchor) => anchor.x === STARTING_RESPAWN_ANCHOR.x && anchor.z === STARTING_RESPAWN_ANCHOR.z,
  );
  return alreadyCovered ? base : [...base, STARTING_RESPAWN_ANCHOR];
})();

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
