// File: client/src/1-kernel/core/geometry/Spline.ts
//
// Milestone 7 — spline & path authoring math: Catmull-Rom, cubic Hermite, cubic
// Bezier, plus arc-length-ish sampling. Pure, no three.js.

export interface Vec3 { x: number; y: number; z: number }

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Catmull-Rom through p1→p2 (p0/p3 are the outer control points). */
export function catmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const f = (a: number, b: number, c: number, d: number): number =>
    0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return { x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y), z: f(p0.z, p1.z, p2.z, p3.z) };
}

/** Cubic Hermite with explicit tangents m0/m1 at p0/p1. */
export function hermite(p0: Vec3, p1: Vec3, m0: Vec3, m1: Vec3, t: number): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const c = (a: number, b: number, ma: number, mb: number): number => a * h00 + ma * h10 + b * h01 + mb * h11;
  return { x: c(p0.x, p1.x, m0.x, m1.x), y: c(p0.y, p1.y, m0.y, m1.y), z: c(p0.z, p1.z, m0.z, m1.z) };
}

/** Cubic Bezier with control points b0..b3. */
export function bezier(b0: Vec3, b1: Vec3, b2: Vec3, b3: Vec3, t: number): Vec3 {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  const c = (a: number, b: number, cc: number, d: number): number => a * w0 + b * w1 + cc * w2 + d * w3;
  return { x: c(b0.x, b1.x, b2.x, b3.x), y: c(b0.y, b1.y, b2.y, b3.y), z: c(b0.z, b1.z, b2.z, b3.z) };
}

/** Sample a Catmull-Rom spline through `points` at global t∈[0,1]. */
export function sampleSpline(points: Vec3[], t: number): Vec3 {
  if (points.length === 0) return { x: 0, y: 0, z: 0 };
  if (points.length === 1) return points[0]!;
  const clamped = Math.max(0, Math.min(1, t));
  const segments = points.length - 1;
  const scaled = clamped * segments;
  const i = Math.min(segments - 1, Math.floor(scaled));
  const localT = scaled - i;
  const p0 = points[Math.max(0, i - 1)]!;
  const p1 = points[i]!;
  const p2 = points[i + 1]!;
  const p3 = points[Math.min(points.length - 1, i + 2)]!;
  return catmullRom(p0, p1, p2, p3, localT);
}

export { lerp };
export type { Vec3 as SplineVec3 };