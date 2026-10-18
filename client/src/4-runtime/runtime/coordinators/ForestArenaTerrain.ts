/**
 * Forest Arena terrain — an analytic heightfield, and the reason the player
 * does not fall through the world.
 *
 * THE BUG THIS FIXES
 * ------------------
 * `buildForestArena` has always built a level with a *visual* ground plane and
 * a `ground_floor` box in `mapColliders.json`, and nothing else. The single
 * `ground_floor` box is 116 x 1 x 116 m centred on the origin — so it does
 * cover the map — but the movement code does not rest a player on a box it
 * finds by broadphase lookup, it asks a `TerrainHeightSampler`.
 *
 * `CollisionAuthoritySystem.terrainSampler` is null for every map except
 * Aurelia: `AureliaFrontierWorldBuilder` is the only builder that calls
 * `registerTerrainHeightSampler`, and `ClientWorldRuntimeCoordinator`
 * explicitly clears it to `null` on level teardown. With no sampler,
 * `NetworkMovementPrediction` falls through to
 *
 *   if (!collisionResolver && nextPosition.y <= runtime.groundHeight + ...)
 *
 * and the floor is whatever `groundHeight` happened to be. Gravity integrates
 * every step, `groundHeight` never updates from geometry, and the player
 * descends forever — which reads as "falling into blackness" because the level
 * has no lights either (see the note in `buildForestArena`).
 *
 * WHY A HEIGHTFIELD AND NOT A BIG BOX
 * ----------------------------------
 * Because the arena is about to get real terrain. A flat plane plus one floor
 * box can express exactly one height. A sampler is `(x, z) => y`, so the
 * terrain, the spawn ground-correction, the editor terrain pen and the
 * movement floor all read ONE function and cannot disagree — which is the
 * entire reason Aurelia's sampler is the single authority rather than a
 * scatter of raycasts.
 *
 * DETERMINISM
 * -----------
 * Seeded from `sessionId` by the caller's LCG, exactly like the visual builder,
 * so the same session always produces the same hills and the client and server
 * agree. There is no `Math.random` anywhere in this file.
 *
 * MEMOISATION
 * -----------
 * Sampled several times per player per step (movement floor, spawn correction,
 * walkability), and the noise is not cheap. Mirrors Aurelia's approach: a
 * build-scoped memo at half-metre granularity, opened by the caller and closed
 * in a `finally`. Outside a build the memo is null and every call computes —
 * correct, just not fast, which is the right trade for a level that is walked
 * rather than generated.
 */

import * as THREE from 'three';

/** Matches `forest_arena`'s `bounds` in `mapColliders.json`. */
export const FOREST_HALF_EXTENT = 58;
/** Beyond this the level barrier stops you; kept in step with the bounds. */
const FOREST_PLAYABLE_HALF = FOREST_HALF_EXTENT - 2;

/**
 * Amplitude of the rolling ground, in metres.
 *
 * Small on purpose. The arena's collider set is a single flat floor box, so a
 * hill taller than the spawn clearance would put the visual mesh and the
 * collision floor in different places — the player would walk on air over any
 * rise. Keeping the relief under a metre means the ground box still explains
 * almost every position, and the sampler refines it where it matters.
 */
const RELIEF = 0.85;

/** The flat clearing at the centre, in metres of radius. Matches the spawn ring's inner area. */
const CLEARING_RADIUS = 26;

/**
 * The build-scope height memo. `null` outside a build, which is normal runtime.
 *
 * The ONLY mutable state in this file, and it is opened and closed by the
 * caller rather than toggled by a flag — a module-level boolean that leaks
 * across worlds is how Aurelia's own memo was scoped before it was fixed.
 */
let heightMemo: Map<string, number> | null = null;

/** Half-metre cells: at 1 m the error reaches the height of a step. */
const MEMO_CELL = 0.5;

/**
 * Opens the build-scope memo. Returns the closer, which the caller MUST invoke
 * from a `finally`.
 *
 * Re-entrant: a nested open returns a no-op closer rather than clobbering the
 * outer scope's cache, so a build that triggers another build cannot leave the
 * first one writing into a dead map.
 */
export function beginForestHeightMemo(): () => void {
  if (heightMemo !== null) return () => { /**/ };
  heightMemo = new Map();
  return () => { heightMemo = null; };
}

/**
 * Smoothstep. Zero at both ends, 1 in the middle, with zero first AND second
 * derivative at the edges — which is what stops the clearing from meeting the
 * hills with a visible crease.
 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Cheap value noise, deterministic in `(x, z, seed)`.
 *
 * Integer-hash based rather than a permutation table, so it needs no
 * allocation and no warm-up — this runs inside the movement step. The result is
 * smooth because the lattice values are cosine-interpolated.
 */
function valueNoise(x: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;

  // Quintic fade, for continuous first AND second derivatives.
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = zf * zf * zf * (zf * (zf * 6 - 15) + 10);

  const hash = (ix: number, iz: number): number => {
    let h = (ix * 374761393 + iz * 668265263 + seed * 2246822519) | 0;
    h = (h ^ (h >>> 13)) * 1274126177;
    h = h ^ (h >>> 16);
    return ((h >>> 0) / 4294967295) * 2 - 1;
  };

  const a = hash(xi, zi);
  const b = hash(xi + 1, zi);
  const c = hash(xi, zi + 1);
  const d = hash(xi + 1, zi + 1);

  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return top + (bottom - top) * v;
}

/** Fractal sum. Three octaves is enough for rolling ground and stays cheap. */
function fbm(x: number, z: number, seed: number): number {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let normaliser = 0;
  for (let octave = 0; octave < 3; octave += 1) {
    sum += valueNoise(x * frequency, z * frequency, seed + octave * 101) * amplitude;
    normaliser += amplitude;
    amplitude *= 0.5;
    frequency *= 2.1;
  }
  return sum / normaliser;
}

/**
 * The forest floor height at a world position.
 *
 * Flat in the central clearing and rolling outside it, blended by
 * `smoothstep` so the transition has no crease. The clearing exists because the
 * arena's spawn ring sits at radius 24 and its spawn stones at radius 3 — a
 * guaranteed-flat hub means the spawn is never on a slope, without needing the
 * spawn logic to search for a flat spot.
 */
export function getForestTerrainHeight(x: number, z: number, seed: number): number {
  const memo = heightMemo;
  if (memo !== null) {
    const key = `${seed}|${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const computed = computeForestHeight(x, z, seed);
    memo.set(key, computed);
    return computed;
  }
  return computeForestHeight(x, z, seed);
}

function computeForestHeight(x: number, z: number, seed: number): number {
  // 1/22 m per noise unit: one lattice cell every 22 m, so the hills read as
  // broad rises rather than as bumps.
  const raw = fbm(x / 22, z / 22, seed);
  // Blend to flat inside the clearing.
  const distance = Math.hypot(x, z);
  const blend = smoothstep(CLEARING_RADIUS, CLEARING_RADIUS + 14, distance);
  return raw * RELIEF * blend;
}

/**
 * Whether the player may stand here.
 *
 * Only the level barrier, which mirrors Aurelia's bounds check. The forest has
 * no ocean and no impassable thicket; the dense trees are handled by the
 * per-tree collider boxes the seeded layout already generates, so gating them
 * here as well would double up and make a walkable clearing unwalkable.
 */
export function isForestWalkable(x: number, z: number): boolean {
  return Math.abs(x) <= FOREST_PLAYABLE_HALF && Math.abs(z) <= FOREST_PLAYABLE_HALF;
}

/**
 * The sampler to hand to `setTerrainHeightSampler`.
 *
 * Built here rather than inline at the call site so the seed is bound once and
 * cannot drift between the terrain, the visuals and the spawn correction.
 */
export function createForestTerrainSampler(seed: number): {
  sample(x: number, z: number): number;
  isWalkable(x: number, z: number): boolean;
} {
  return {
    sample: (x, z) => getForestTerrainHeight(x, z, seed),
    isWalkable: isForestWalkable,
  };
}

/**
 * Re-seats a position onto the terrain surface.
 *
 * Used by the spawn path, which is the one caller that must not trust the raw
 * spawn ring: a ring at radius 24 sits just inside the clearing's blend band,
 * where the relief is only part-applied, so a fixed `y: 1` is either floating
 * or buried depending on the seed.
 */
export function snapToForestGround(x: number, z: number, seed: number): THREE.Vector3 {
  return new THREE.Vector3(x, getForestTerrainHeight(x, z, seed) + 1.0, z);
}
