// File: client/src/1-kernel/physics/AABBColliderCore.ts
// Phase 3 — Physics & Collision Core.
//
// Swept-AABB continuous collision detection (CCD) for fast projectiles and
// units, plus exact intersection tests: ray-vs-sphere, ray-vs-AABB and
// capsule-vs-AABB — all returning hit time, surface normal and penetration
// depth. Pure math; operates on `Vec3` from the kernel runtime math module.
//
// Design rules:
//  - Data-driven only: pure number math, no render/DOM/three.js imports.
//  - Deterministic: same inputs → same outputs, no Math.random, no globals.
//  - CCD finds the *first* contact time `t` in [0, 1] along the motion, so a
//    fast projectile cannot tunnel through a thin wall between frames.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

/** Axis-aligned bounding box. */
export interface AABB {
  readonly min: Vec3;
  readonly max: Vec3;
}

export function aabb(min: Vec3Like, max: Vec3Like): AABB {
  return { min: toVec3(min), max: toVec3(max) };
}

/** Result of a swept-AABB CCD cast. */
export interface SweptHit {
  readonly hit: boolean;
  /** Normalised contact time in [0, 1] along the motion vector. */
  readonly t: number;
  /** Surface normal at the contact point (unit length). */
  readonly normal: Vec3;
  /** Penetration depth at t=1 (0 when no overlap at end of motion). */
  readonly penetration: number;
  /** Contact point = start + t * motion. */
  readonly point: Vec3;
}

const IDENTITY_NORMAL = new Vec3(0, 1, 0);

/**
 * Swept-AABB continuous collision detection.
 *
 * Casts `moving` (with extent `moving.min/max`) along `motion` by `maxDistance`
 * (motion units), testing for the first contact with `other`. Returns a hit
 * with normalised time `t` in [0,1], contact normal and penetration depth.
 *
 * Algorithm: slab-based sweeping — for each axis compute the entry/exit time
 * of the moving box's center through the slab expanded by the moving box's
 * half-extent; the overall entry time is the max of axis entry times, exit is
 * the min of axis exit times; a hit exists iff entry <= exit and entry in
 * [0, maxDistance].
 *
 * @param moving   The moving AABB (in its start position).
 * @param motion   Motion vector; `t = 1` means the full motion is applied.
 * @param maxDistance Max travel distance in motion units (1 = full motion).
 * @param other    The stationary AABB to collide against.
 * @returns SweptHit or null when there is no contact.
 */
export function sweptAABB(
  moving: AABB,
  motion: Vec3Like,
  maxDistance: number,
  other: AABB,
): SweptHit | null {
  const mx = motion.x;
  const my = motion.y;
  const mz = motion.z;

  const mMin = moving.min;
  const mMax = moving.max;
  const oMin = other.min;
  const oMax = other.max;

  const movingHalfX = (mMax.x - mMin.x) * 0.5;
  const movingHalfY = (mMax.y - mMin.y) * 0.5;
  const movingHalfZ = (mMax.z - mMin.z) * 0.5;

  const movingCenterX = (mMin.x + mMax.x) * 0.5;
  const movingCenterY = (mMin.y + mMax.y) * 0.5;
  const movingCenterZ = (mMin.z + mMax.z) * 0.5;

  // Expanded slab of `other` grown by the moving box's half-extent.
  const eMinX = oMin.x - movingHalfX;
  const eMaxX = oMax.x + movingHalfX;
  const eMinY = oMin.y - movingHalfY;
  const eMaxY = oMax.y + movingHalfY;
  const eMinZ = oMin.z - movingHalfZ;
  const eMaxZ = oMax.z + movingHalfZ;

  let tEnter = 0;
  let tExit = maxDistance;
  let normal = IDENTITY_NORMAL.clone();
  let hitAxis = -1;
  let hitSign = 1;

  // X axis slab.
  if (Math.abs(mx) < 1e-9) {
    if (movingCenterX < eMinX || movingCenterX > eMaxX) return null;
  } else {
    const inv = 1 / mx;
    let t1 = (eMinX - movingCenterX) * inv;
    let t2 = (eMaxX - movingCenterX) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tEnter) { tEnter = t1; normal = new Vec3(mx > 0 ? -1 : 1, 0, 0); hitAxis = 0; hitSign = mx > 0 ? -1 : 1; }
    if (t2 < tExit) tExit = t2;
  }

  // Y axis slab.
  if (Math.abs(my) < 1e-9) {
    if (movingCenterY < eMinY || movingCenterY > eMaxY) return null;
  } else {
    const inv = 1 / my;
    let t1 = (eMinY - movingCenterY) * inv;
    let t2 = (eMaxY - movingCenterY) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tEnter) { tEnter = t1; normal = new Vec3(0, my > 0 ? -1 : 1, 0); hitAxis = 1; hitSign = my > 0 ? -1 : 1; }
    if (t2 < tExit) tExit = t2;
  }

  // Z axis slab.
  if (Math.abs(mz) < 1e-9) {
    if (movingCenterZ < eMinZ || movingCenterZ > eMaxZ) return null;
  } else {
    const inv = 1 / mz;
    let t1 = (eMinZ - movingCenterZ) * inv;
    let t2 = (eMaxZ - movingCenterZ) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tEnter) { tEnter = t1; normal = new Vec3(0, 0, mz > 0 ? -1 : 1); hitAxis = 2; hitSign = mz > 0 ? -1 : 1; }
    if (t2 < tExit) tExit = t2;
  }

  if (tEnter > tExit || tEnter < 0 || tEnter > maxDistance) return null;

  const tNorm = tEnter / maxDistance;
  const point = new Vec3(
    movingCenterX + mx * tEnter,
    movingCenterY + my * tEnter,
    movingCenterZ + mz * tEnter,
  );

  // Penetration depth at end of motion (t = maxDistance): how far the moving
  // box overlaps `other` at the final position.
  const endCenterX = movingCenterX + mx * maxDistance;
  const endCenterY = movingCenterY + my * maxDistance;
  const endCenterZ = movingCenterZ + mz * maxDistance;
  const overlapX = Math.min(eMaxX, endCenterX + movingHalfX) - Math.max(eMinX, endCenterX - movingHalfX);
  const overlapY = Math.min(eMaxY, endCenterY + movingHalfY) - Math.max(eMinY, endCenterY - movingHalfY);
  const overlapZ = Math.min(eMaxZ, endCenterZ + movingHalfZ) - Math.max(eMinZ, endCenterZ - movingHalfZ);
  let penetration = 0;
  if (overlapX > 0 && overlapY > 0 && overlapZ > 0) {
    // Smallest overlap axis = penetration depth along the normal.
    penetration = Math.min(overlapX, overlapY, overlapZ);
  }

  return {
    hit: true,
    t: tNorm,
    normal,
    penetration,
    point,
  };
}

/** Ray-vs-sphere intersection. */
export interface RaySphereHit {
  readonly hit: boolean;
  readonly t: number; // distance along ray direction (units of dir)
  readonly point: Vec3;
  readonly normal: Vec3;
}

export function raySphere(
  origin: Vec3Like,
  dir: Vec3Like,
  sphereCenter: Vec3Like,
  sphereRadius: number,
  maxDistance: number,
): RaySphereHit | null {
  const o = toVec3(origin);
  const d = toVec3(dir);
  const c = toVec3(sphereCenter);
  const oc = o.subtract(c);
  const a = d.dot(d);
  const b = 2 * oc.dot(d);
  const cc = oc.dot(oc) - sphereRadius * sphereRadius;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const inv2a = 1 / (2 * a);
  let t = (-b - sq) * inv2a;
  if (t < 0) t = (-b + sq) * inv2a;
  if (t < 0 || t > maxDistance) return null;
  const point = o.add(d.scale(t));
  const normal = point.subtract(c).normalize();
  return { hit: true, t, point, normal };
}

/** Ray-vs-AABB intersection (slab method). */
export interface RayAABBHit {
  readonly hit: boolean;
  readonly t: number;
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly face: 'left' | 'right' | 'bottom' | 'top' | 'back' | 'front';
}

export function rayAABB(
  origin: Vec3Like,
  dir: Vec3Like,
  box: AABB,
  maxDistance: number,
): RayAABBHit | null {
  const o = toVec3(origin);
  const d = toVec3(dir);
  let tmin = 0;
  let tmax = maxDistance;
  let normal = new Vec3(0, 0, 0);
  let face: RayAABBHit['face'] = 'front';

  const axes = [
    { axis: 'x', min: box.min.x, max: box.max.x, dir: d.x, orig: o.x },
    { axis: 'y', min: box.min.y, max: box.max.y, dir: d.y, orig: o.y },
    { axis: 'z', min: box.min.z, max: box.max.z, dir: d.z, orig: o.z },
  ];

  for (const ax of axes) {
    if (Math.abs(ax.dir) < 1e-9) {
      if (ax.orig < ax.min || ax.orig > ax.max) return null;
    } else {
      const inv = 1 / ax.dir;
      let t1 = (ax.min - ax.orig) * inv;
      let t2 = (ax.max - ax.orig) * inv;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) {
        tmin = t1;
        normal = new Vec3(ax.axis === 'x' ? (d[ax.axis] > 0 ? -1 : 1) : 0,
                          ax.axis === 'y' ? (d[ax.axis] > 0 ? -1 : 1) : 0,
                          ax.axis === 'z' ? (d[ax.axis] > 0 ? -1 : 1) : 0);
        face = ax.axis === 'x' ? (d.x > 0 ? 'left' : 'right')
          : ax.axis === 'y' ? (d.y > 0 ? 'bottom' : 'top')
            : (d.z > 0 ? 'back' : 'front');
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }

  if (tmin < 0 || tmin > maxDistance) return null;
  const point = o.add(d.scale(tmin));
  return { hit: true, t: tmin, point, normal, face };
}

/**
 * Capsule-vs-AABB overlap test.
 *
 * The capsule is defined by segment `a` → `b` and `radius`. Returns whether
 * they overlap, the contact normal (from AABB toward capsule surface) and
 * the penetration depth.
 */
export interface CapsuleAABBHit {
  readonly hit: boolean;
  readonly normal: Vec3;
  readonly penetration: number;
  readonly point: Vec3; // closest point on the AABB surface
}

export function capsuleAABB(
  capsuleA: Vec3Like,
  capsuleB: Vec3Like,
  capsuleRadius: number,
  box: AABB,
): CapsuleAABBHit | null {
  const a = toVec3(capsuleA);
  const b = toVec3(capsuleB);
  const ab = b.subtract(a);
  const abLenSq = ab.dot(ab);

  // Closest point on the AABB to the capsule segment: clamp segment endpoints
  // into the box, then find the point on the box closest to the segment.
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

  // Find closest point on box to capsule start and end.
  const pA = new Vec3(clamp(a.x, box.min.x, box.max.x), clamp(a.y, box.min.y, box.max.y), clamp(a.z, box.min.z, box.max.z));
  const pB = new Vec3(clamp(b.x, box.min.x, box.max.x), clamp(b.y, box.min.y, box.max.y), clamp(b.z, box.min.z, box.max.z));

  // The closest point on the capsule segment to the box, and vice-versa.
  // We compute the closest point on the box to the segment line.
  let bestT = 0.5;
  let bestDistSq = Number.POSITIVE_INFINITY;
  if (abLenSq > 1e-12) {
    // Project box center onto the segment.
    const center = new Vec3((box.min.x + box.max.x) * 0.5, (box.min.y + box.max.y) * 0.5, (box.min.z + box.max.z) * 0.5);
    const ac = center.subtract(a);
    bestT = ac.dot(ab) / abLenSq;
    bestT = Math.max(0, Math.min(1, bestT));
  }
  const closestOnSeg = a.add(ab.scale(bestT));

  // Closest point on the box to that segment point.
  const closestOnBox = new Vec3(
    clamp(closestOnSeg.x, box.min.x, box.max.x),
    clamp(closestOnSeg.y, box.min.y, box.max.y),
    clamp(closestOnSeg.z, box.min.z, box.max.z),
  );

  const diff = closestOnSeg.subtract(closestOnBox);
  const distSq = diff.dot(diff);
  const radiusSq = capsuleRadius * capsuleRadius;
  if (distSq > radiusSq) return null;

  const dist = Math.sqrt(distSq);
  const penetration = capsuleRadius - dist;
  let normal: Vec3;
  if (distSq > 1e-12) {
    normal = diff.normalize();
  } else {
    // Capsule segment point lies inside the box: push out along the nearest
    // box face normal.
    const dx = Math.min(Math.abs(closestOnBox.x - box.min.x), Math.abs(closestOnBox.x - box.max.x));
    const dy = Math.min(Math.abs(closestOnBox.y - box.min.y), Math.abs(closestOnBox.y - box.max.y));
    const dz = Math.min(Math.abs(closestOnBox.z - box.min.z), Math.abs(closestOnBox.z - box.max.z));
    if (dx <= dy && dx <= dz) {
      normal = new Vec3(closestOnBox.x < (box.min.x + box.max.x) * 0.5 ? -1 : 1, 0, 0);
    } else if (dy <= dz) {
      normal = new Vec3(0, closestOnBox.y < (box.min.y + box.max.y) * 0.5 ? -1 : 1, 0);
    } else {
      normal = new Vec3(0, 0, closestOnBox.z < (box.min.z + box.max.z) * 0.5 ? -1 : 1);
    }
  }

  return {
    hit: true,
    normal,
    penetration,
    point: closestOnBox,
  };
}
