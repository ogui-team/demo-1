/**
 * Drift Bomb Classic terrain — an analytic fantasy-woodland heightfield, and
 * the reason the player does not fall through the world.
 *
 * Same contract as ForestArenaTerrain: `(x, z) => y` is the single ground
 * authority for movement floor, spawn correction and walkability. Registered
 * via `CollisionAuthoritySystem.setTerrainHeightSampler(...)`, so every
 * movement step rests on ONE function instead of a scatter of raycasts against
 * boxes — which is what keeps a thin floor box from letting a fast player
 * tunnel out of the world.
 *
 * Layout: a flat central clearing (sites + spawn ring sit here), rolling
 * woodland hills outside it, and a level barrier at the map edge. Dust 2
 * geometry with fantasy relief.
 *
 * Deterministic: seeded from sessionId via an LCG hash, no Math.random.
 */

import * as THREE from 'three';

/** Matches `drift_bomb_classic`'s `bounds` in `mapColliders.json`. */
export const CLASSIC_HALF_EXTENT = 60;
/** Beyond this the level barrier stops you; kept in step with the bounds. */
const CLASSIC_PLAYABLE_HALF = CLASSIC_HALF_EXTENT - 2;

/** Amplitude of the rolling woodland relief, in metres. */
const RELIEF = 1.2;

/** The flat central clearing, in metres of radius. Sites and spawns sit here. */
const CLEARING_RADIUS = 22;

/** Build-scope height memo. Null outside a build — normal runtime. */
let heightMemo: Map<string, number> | null = null;

/** Half-metre cells: at 1 m the error reaches the height of a step. */
const MEMO_CELL = 0.5;

/** Opens the build-scope memo. Returns the closer, which the caller MUST
 *  invoke from a `finally`. Re-entrant-safe. */
export function beginClassicHeightMemo(): () => void {
  if (heightMemo !== null) return () => { /**/ };
  heightMemo = new Map();
  return () => { heightMemo = null; };
}

/** Smoothstep: zero at both ends, 1 in middle, zero first & second derivative. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Cheap deterministic value noise in (x, z, seed). Integer-hash based,
 *  no allocation, cosine-interpolated lattice for continuity. */
function valueNoise(x: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;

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

/** Fractal sum: three octaves = rolling woodland ground, stays cheap. */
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

/** The drift bomb classic floor height at a world position. Flat inside the
 *  clearing (spawn + combat guaranteed level), rolling woodland outside, blended
 *  by smoothstep so there's no crease at the boundary. */
export function getClassicTerrainHeight(x: number, z: number, seed: number): number {
  const memo = heightMemo;
  if (memo !== null) {
    const key = `${seed}|${Math.round(x / MEMO_CELL)},${Math.round(z / MEMO_CELL)}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const computed = computeClassicHeight(x, z, seed);
    memo.set(key, computed);
    return computed;
  }
  return computeClassicHeight(x, z, seed);
}

function computeClassicHeight(x: number, z: number, seed: number): number {
  // 1/26 m per noise unit: broad woodland rises, not bumps.
  const raw = fbm(x / 26, z / 26, seed);
  // Blend to flat inside the clearing.
  const distance = Math.hypot(x, z);
  const blend = smoothstep(CLEARING_RADIUS, CLEARING_RADIUS + 16, distance);
  return raw * RELIEF * blend;
}

/** Whether the player may stand here — the level barrier mirrors the bounds. */
export function isClassicWalkable(x: number, z: number): boolean {
  return Math.abs(x) <= CLASSIC_PLAYABLE_HALF && Math.abs(z) <= CLASSIC_PLAYABLE_HALF;
}

/** Re-seat a position onto the terrain surface (used by spawn correction). */
export function snapToClassicGround(x: number, z: number, seed: number): THREE.Vector3 {
  return new THREE.Vector3(x, getClassicTerrainHeight(x, z, seed) + 1.0, z);
}

/** The terrain sampler handed to `setTerrainHeightSampler`. Seed bound once so
 *  terrain, visuals and spawn correction can never drift apart. */
export function createClassicTerrainSampler(seed: number): {
  sample(x: number, z: number): number;
  isWalkable(x: number, z: number): boolean;
} {
  return {
    sample: (x, z) => getClassicTerrainHeight(x, z, seed),
    isWalkable: isClassicWalkable,
  };
}
