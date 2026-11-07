// File: client/src/1-kernel/spatial/FrustumCullingMath.ts
// Phase 3 — Spatial Partitioning & Culling Core.
//
// Pure frustum culling math: extract the six view-frustum planes from a
// view-projection matrix and classify AABBs / spheres as inside / intersects /
// outside. No render engine imports — operates on plain `Matrix4`, `Plane`,
// `AABB`, `BoundingSphere`, `Vec3` from the kernel runtime math module.
//
// Design rules:
//  - Pure functions: same matrix + same bounds → same classification.
//  - Planes are normalized so distance tests are in world units.
//  - No allocations in the hot classification path (caller reuses the plane
//    array extracted once per frame).

import { Matrix4, Plane, Vec3, AABB, BoundingSphere } from '@engine/1-kernel/core/runtime';

export type FrustumClassification = 'inside' | 'intersects' | 'outside';

/** Plane order returned by extractFrustumPlanes. */
export const FRUSTUM_PLANE: {
  readonly LEFT: 0;
  readonly RIGHT: 1;
  readonly BOTTOM: 2;
  readonly TOP: 3;
  readonly NEAR: 4;
  readonly FAR: 5;
} = { LEFT: 0, RIGHT: 1, BOTTOM: 2, TOP: 3, NEAR: 4, FAR: 5 };

/**
 * Extract the six frustum planes from a view-projection matrix (column-major).
 *
 * Planes face inward (positive distance = inside the frustum). `out` must have
 * length >= 6 and is filled in place; returns `out`.
 *
 * Standard clip-space plane extraction:
 *   left   = row4 + row1   right  = row4 - row1
 *   bottom = row4 + row2   top    = row4 - row2
 *   near   = row4 + row3   far    = row4 - row3
 */
export function extractFrustumPlanes(viewProj: Matrix4, out: Plane[]): Plane[] {
  const m = viewProj.elements;
  // row4 = elements[3],[7],[11],[15]; row1 = elements[0],[4],[8],[12]; etc.
  const planes: [number, number, number, number][] = [
    // left
    [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],
    // right
    [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],
    // bottom
    [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]],
    // top
    [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],
    // near
    [m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]],
    // far
    [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],
  ];

  for (let i = 0; i < 6; i += 1) {
    const [nx, ny, nz, d] = planes[i];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const inv = 1 / len;
    out[i] = new Plane(new Vec3(nx * inv, ny * inv, nz * inv), d * inv);
  }
  return out;
}

/**
 * Build a fresh 6-plane array from a view-projection matrix.
 */
export function createFrustumPlanes(viewProj: Matrix4): Plane[] {
  const out: Plane[] = [new Plane(), new Plane(), new Plane(), new Plane(), new Plane(), new Plane()];
  return extractFrustumPlanes(viewProj, out);
}

/**
 * Classify an AABB against a set of normalized frustum planes.
 *
 * Returns 'outside' when any plane fully rejects the box, 'intersects' when the
 * box straddles at least one plane, 'inside' when the box is fully within all
 * planes.
 */
export function testAABB(planes: Plane[], aabb: AABB): FrustumClassification {
  let result: FrustumClassification = 'inside';
  const min = aabb.min;
  const max = aabb.max;

  for (const plane of planes) {
    const n = plane.normal;
    // Positive vertex: box corner furthest in the plane's negative direction.
    // If even that corner is rejected, the box is fully outside.
    const px = n.x >= 0 ? max.x : min.x;
    const py = n.y >= 0 ? max.y : min.y;
    const pz = n.z >= 0 ? max.z : min.z;
    const pmax = n.x * px + n.y * py + n.z * pz + plane.distance;
    if (pmax < 0) return 'outside';

    // Negative vertex: box corner furthest in the plane's positive direction.
    // If it lies outside, the box straddles this plane.
    const nx = n.x >= 0 ? min.x : max.x;
    const ny = n.y >= 0 ? min.y : max.y;
    const nz = n.z >= 0 ? min.z : max.z;
    const pmin = n.x * nx + n.y * ny + n.z * nz + plane.distance;
    if (pmin < 0) result = 'intersects';
  }
  return result;
}

/**
 * Classify a sphere against a set of normalized frustum planes.
 */
export function testSphere(planes: Plane[], sphere: BoundingSphere): FrustumClassification {
  let result: FrustumClassification = 'inside';
  const c = sphere.center;
  const r = sphere.radius;

  for (const plane of planes) {
    const n = plane.normal;
    const d = n.x * c.x + n.y * c.y + n.z * c.z + plane.distance;
    if (d < -r) return 'outside';
    if (d < r) result = 'intersects';
  }
  return result;
}

/**
 * Classify a bounding sphere described by center + radius.
 */
export function testSphereCenterRadius(
  planes: Plane[],
  center: Vec3,
  radius: number,
): FrustumClassification {
  let result: FrustumClassification = 'inside';
  for (const plane of planes) {
    const n = plane.normal;
    const d = n.x * center.x + n.y * center.y + n.z * center.z + plane.distance;
    if (d < -radius) return 'outside';
    if (d < radius) result = 'intersects';
  }
  return result;
}

/**
 * Batch classify an array of AABBs. Writes 'visible' ('inside'|'intersects') or
 * 'culled' ('outside') into `flags` (must match `aabbs.length`) and returns the
 * count of visible boxes.
 */
export function cullAABBs(
  planes: Plane[],
  aabbs: AABB[],
  flags: Array<'visible' | 'culled'>,
): number {
  let visible = 0;
  for (let i = 0; i < aabbs.length; i += 1) {
    const cls = testAABB(planes, aabbs[i]);
    flags[i] = cls === 'outside' ? 'culled' : 'visible';
    if (flags[i] === 'visible') visible += 1;
  }
  return visible;
}

/**
 * Batch classify an array of spheres (center + radius parallel arrays).
 */
export function cullSpheres(
  planes: Plane[],
  centers: Vec3[],
  radii: number[],
  flags: Array<'visible' | 'culled'>,
): number {
  let visible = 0;
  for (let i = 0; i < centers.length; i += 1) {
    const cls = testSphereCenterRadius(planes, centers[i], radii[i]);
    flags[i] = cls === 'outside' ? 'culled' : 'visible';
    if (flags[i] === 'visible') visible += 1;
  }
  return visible;
}
