// File: client/src/1-kernel/terrain/HeightfieldRaycaster.ts
// Phase 2 / P1 — Terrain Editing Tools Core.
//
// Ray / heightfield intersection for terrain picking (editor object placement,
// editor terrain pen, gameplay floor queries). Walks the ray cell-by-cell in
// XZ grid space, samples bilinearly-interpolated terrain height at each step,
// detects the sign change of (rayY − terrainY), and bisects to the exact hit.
//
// Design rules:
//  - Data-driven only: takes a `sampleHeight(x, z)` callback, so it never
//    imports the render layer, three.js, the DOM, or the runtime height
//    provider. The caller wires `TerrainHeightProvider.sample` (or an analytic
//    sampler) at the boundary.
//  - All math is pure, allocation-light (one result object per hit).
//  - Grid traversal bounds steps to `maxDistance`; returns null on miss.

export type HeightSampler = (x: number, z: number) => number | null;

export interface RaycastHit {
  readonly hit: { x: number; y: number; z: number };
  readonly normal: { x: number; y: number; z: number };
  readonly distance: number;
  readonly t: number;
}

export interface HeightfieldRaycastOptions {
  /** Grid cell size in metres. Smaller = more precise, more steps. Default 2. */
  cellSize?: number;
  /** Maximum number of steps before giving up (safety brake). Default 4096. */
  maxSteps?: number;
  /** Half-cell normal sample offset, in metres. Default 0.05. */
  normalEps?: number;
}

const DEFAULT_CELL_SIZE = 2;
const DEFAULT_MAX_STEPS = 4096;
const DEFAULT_NORMAL_EPS = 0.05;

type Vec3 = { x: number; y: number; z: number };

function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

/**
 * Raycast against a heightfield.
 *
 * @param rayOrigin   Ray origin in world space.
 * @param rayDir      Ray direction (should be normalised, but is used as-is;
 *                    `t` is reported in rayDir units).
 * @param maxDistance Max travel distance (in rayDir units).
 * @param sampleHeight Returns terrain height at (x, z), or null when there is
 *                     no heightfield at that coordinate (e.g. outside the map).
 * @param options     Tuning knobs.
 * @returns The hit, or null when the ray never meets the terrain.
 */
export function raycastHeightfield(
  rayOrigin: Vec3,
  rayDir: Vec3,
  maxDistance: number,
  sampleHeight: HeightSampler,
  options: HeightfieldRaycastOptions = {},
): RaycastHit | null {
  const cellSize = options.cellSize ?? DEFAULT_CELL_SIZE;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const normalEps = options.normalEps ?? DEFAULT_NORMAL_EPS;

  if (!Number.isFinite(maxDistance) || maxDistance <= 0) return null;
  if (cellSize <= 0) throw new RangeError('cellSize must be > 0');

  const ox = rayOrigin.x;
  const oy = rayOrigin.y;
  const oz = rayOrigin.z;
  const dx = rayDir.x;
  const dy = rayDir.y;
  const dz = rayDir.z;

  // Horizontal speed in XZ. If the ray is vertical (dx === 0 && dz === 0) we
  // can only hit the terrain directly beneath / above the origin.
  const hSpeed = Math.sqrt(dx * dx + dz * dz);

  // f(t) = rayY(t) − terrainY(x(t), z(t)); a sign change means the ray crossed
  // the surface. We walk in cell-sized XZ steps and bisect on sign change.
  let t = 0;
  let prevT = 0;
  let prevF: number | null = null;

  // Current cell (integer grid coords).
  let cx = Math.floor(ox / cellSize);
  let cz = Math.floor(oz / cellSize);

  // Step direction per axis (±1).
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

  // Distance along the ray to the next cell boundary in X and Z (t-units).
  let tMaxX: number, tMaxZ: number;
  let tDeltaX: number, tDeltaZ: number;

  if (stepX !== 0) {
    const boundary = stepX > 0 ? (cx + 1) * cellSize : cx * cellSize;
    tMaxX = (boundary - ox) / dx;
    tDeltaX = cellSize / Math.abs(dx);
  } else {
    tMaxX = Infinity;
    tDeltaX = Infinity;
  }
  if (stepZ !== 0) {
    const boundary = stepZ > 0 ? (cz + 1) * cellSize : cz * cellSize;
    tMaxZ = (boundary - oz) / dz;
    tDeltaZ = cellSize / Math.abs(dz);
  } else {
    tMaxZ = Infinity;
    tDeltaZ = Infinity;
  }

  const sampleAt = (tt: number): { x: number; z: number; f: number | null } => {
    const x = ox + dx * tt;
    const z = oz + dz * tt;
    const h = sampleHeight(x, z);
    return { x, z, f: h === null ? null : oy + dy * tt - h };
  };

  let cur = sampleAt(t);
  prevF = cur.f;

  for (let step = 0; step < maxSteps && t < maxDistance; step += 1) {
    // Advance to the next cell boundary (whichever comes first in X or Z).
    if (tMaxX < tMaxZ) {
      t = tMaxX;
      tMaxX += tDeltaX;
      cx += stepX;
    } else if (tMaxZ < tMaxX) {
      t = tMaxZ;
      tMaxZ += tDeltaZ;
      cz += stepZ;
    } else {
      // Both boundaries at once (ray through a cell corner): advance both.
      t = tMaxX;
      tMaxX += tDeltaX;
      tMaxZ += tDeltaZ;
      cx += stepX;
      cz += stepZ;
    }
    if (t > maxDistance) t = maxDistance;

    cur = sampleAt(t);
    const f = cur.f;

    // No heightfield at this point: cannot cross here; keep walking but reset
    // the sign-tracking so we don't manufacture a hit across a null gap.
    if (f === null) {
      prevF = null;
      prevT = t;
      if (t >= maxDistance) break;
      continue;
    }

    if (prevF !== null && (prevF < 0) !== (f < 0) && prevF !== f) {
      // Sign change between prevT and t: bisect to the exact surface crossing.
      const hitT = bisect(prevT, t, prevF, f, sampleAt);
      const hit = sampleAt(hitT);
      const normal = surfaceNormal(hit.x, hit.z, sampleHeight, normalEps);
      return {
        hit: { x: hit.x, y: oy + dy * hitT, z: hit.z },
        normal,
        distance: hSpeed > 0 ? hitT * hSpeed : hitT,
        t: hitT,
      };
    }

    prevF = f;
    prevT = t;
    if (t >= maxDistance) break;
  }

  return null;
}

/**
 * Bisection refinement of the surface crossing between t0 (f0) and t1 (f1).
 * Assumes f0 and f1 have opposite signs. Returns t where f(t) ≈ 0.
 */
function bisect(
  t0: number,
  t1: number,
  f0: number,
  f1: number,
  sampleAt: (tt: number) => { x: number; z: number; f: number | null },
): number {
  let lo = t0;
  let hi = t1;
  let flo = f0;
  let fhi = f1;
  for (let i = 0; i < 32; i += 1) {
    const mid = (lo + hi) * 0.5;
    const cur = sampleAt(mid);
    const fm = cur.f;
    if (fm === null) {
      // Null inside the crossing interval: give up bisection, return the
      // better-signed endpoint.
      return Math.abs(flo) <= Math.abs(fhi) ? lo : hi;
    }
    if ((flo < 0) === (fm < 0)) {
      lo = mid;
      flo = fm;
    } else {
      hi = mid;
      fhi = fm;
    }
    if (Math.abs(hi - lo) < 1e-4) break;
  }
  return (lo + hi) * 0.5;
}

/**
 * Terrain surface normal at (x, z) via central differences of the heightfield.
 */
function surfaceNormal(
  x: number,
  z: number,
  sampleHeight: HeightSampler,
  eps: number,
): Vec3 {
  const hxp = sampleHeight(x + eps, z);
  const hxm = sampleHeight(x - eps, z);
  const hzp = sampleHeight(x, z + eps);
  const hzm = sampleHeight(x, z - eps);

  const dhDx = (hxp === null || hxm === null) ? 0 : (hxp - hxm) / (2 * eps);
  const dhDz = (hzp === null || hzm === null) ? 0 : (hzp - hzm) / (2 * eps);

  // Normal = (-dh/dx, 1, -dh/dz), normalised.
  const nx = -dhDx;
  const ny = 1;
  const nz = -dhDz;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

export { cloneVec3 };
