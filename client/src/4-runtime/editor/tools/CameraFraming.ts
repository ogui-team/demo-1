// File: client/src/4-runtime/editor/tools/CameraFraming.ts
//
// Milestone 2 — camera focus framing (F). Pure math: fit a bounding sphere in
// view given the camera's vertical FOV and aspect. No three.js dependency, so it
// is unit-testable and reusable by any viewport.

export interface Vec3 { x: number; y: number; z: number }
export interface BoundingSphere { center: Vec3; radius: number }

/** Bounding sphere of a point cloud (centre = midpoint of the AABB). */
export function sphereFromPoints(points: Vec3[]): BoundingSphere {
  if (points.length === 0) return { center: { x: 0, y: 0, z: 0 }, radius: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
  let radius = 0;
  for (const p of points) {
    const d = Math.hypot(p.x - center.x, p.y - center.y, p.z - center.z);
    if (d > radius) radius = d;
  }
  return { center, radius };
}

/**
 * Distance the camera must sit from the sphere centre so the sphere fits the
 * frustum. Accounts for both vertical FOV and aspect (the narrower axis wins).
 */
export function fitDistance(radius: number, fovDeg: number, aspect: number, padding = 1.1): number {
  const vFov = (fovDeg * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.0001, aspect));
  const limiting = Math.min(vFov, hFov);
  const dist = radius / Math.max(0.0001, Math.sin(limiting / 2));
  return Number.isFinite(dist) ? dist * padding : 0;
}

/** Position the camera along `direction` (from target toward camera) to frame it. */
export function frameSphere(
  sphere: BoundingSphere,
  fovDeg: number,
  aspect: number,
  direction: Vec3,
  padding = 1.1,
): { position: Vec3; target: Vec3 } {
  const dist = fitDistance(sphere.radius, fovDeg, aspect, padding);
  const len = Math.hypot(direction.x, direction.y, direction.z) || 1;
  const dir = { x: direction.x / len, y: direction.y / len, z: direction.z / len };
  return {
    target: { ...sphere.center },
    position: {
      x: sphere.center.x + dir.x * dist,
      y: sphere.center.y + dir.y * dist,
      z: sphere.center.z + dir.z * dist,
    },
  };
}