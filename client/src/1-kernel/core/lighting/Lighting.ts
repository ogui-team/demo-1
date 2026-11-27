// File: client/src/1-kernel/core/lighting/Lighting.ts
//
// Milestone 8 — lighting studio math: irradiance probe lattice placement and
// post-process volume priority/blend. Pure.

export interface Vec3 { x: number; y: number; z: number }
export interface Bounds { min: Vec3; max: Vec3 }

/** Place a 3D lattice of probes inside bounds at `spacing`. */
export function probeLattice(bounds: Bounds, spacing: number): Vec3[] {
  const out: Vec3[] = [];
  const s = Math.max(0.0001, spacing);
  for (let x = bounds.min.x; x <= bounds.max.x + 1e-6; x += s) {
    for (let y = bounds.min.y; y <= bounds.max.y + 1e-6; y += s) {
      for (let z = bounds.min.z; z <= bounds.max.z + 1e-6; z += s) {
        out.push({ x, y, z });
      }
    }
  }
  return out;
}

export interface PostVolume {
  id: string;
  priority: number;
  /** 0..1 blend radius weight at the camera (1 = fully inside). */
  weight: number;
}

/** The active post-process volume: highest priority among those with weight > 0. */
export function resolvePostVolume(volumes: PostVolume[]): PostVolume | null {
  let best: PostVolume | null = null;
  for (const volume of volumes) {
    if (volume.weight <= 0) continue;
    if (!best || volume.priority > best.priority) best = volume;
  }
  return best;
}

/** A reflection probe's influence weight by normalized distance (1 centre → 0 edge). */
export function probeWeight(normalizedDistance: number): number {
  const d = Math.max(0, Math.min(1, normalizedDistance));
  return 1 - d * d;
}