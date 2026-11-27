/**
 * The one 3D metric. Extracted so the squared and Euclidean forms cannot drift
 * apart across describeWorld, executor and artifacts — the squared form used
 * where a length is expected is exactly the bug three copies invite.
 */

import type { Vec3 } from './types';

/** Squared Euclidean distance. Zero allocation. */
export function dist2(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/** Euclidean distance. Zero allocation beyond the sqrt. */
export function distance(a: Vec3, b: Vec3): number {
  return Math.sqrt(dist2(a, b));
}