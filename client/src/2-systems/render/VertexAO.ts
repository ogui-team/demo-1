/**
 * Procedural vertex ambient occlusion (Vertex AO) for built geometry.
 *
 * PS2-era masterpieces (Jak & Daxter, Ratchet & Clank, Shadow of the
 * Colossus) rarely used dynamic point lights for environments. Their
 * signature soft, grounded look came from precomputed vertex AO and corner
 * darkening baked into vertex colour.
 *
 * Because every model in this engine is a built `THREE.Group` of primitives,
 * we can compute this at mesh-generation time and write it into
 * `geometry.attributes.color`. The result works natively with
 * `MeshLambertMaterial({ vertexColors: true, flatShading: true })` at ZERO
 * runtime shader cost — no lights, no passes, no uniforms.
 *
 * This helper is deliberately dependency-free: it only reads/writes the
 * geometry's position and color attributes. Callers pass in the geometry and
 * an optional set of "ground planes" (y heights) that vertices should darken
 * toward; when omitted, y = 0 is assumed. Instanced meshes are intentionally
 * excluded from the group helper: their shared unit geometry does not contain
 * the per-instance scale or world-space ground height needed for this bake.
 */

import * as THREE from 'three';

export interface VertexAOOptions {
  /** Ground plane heights vertices darken toward. Defaults to [0]. */
  groundYs?: number[];
  /** How far above a ground plane a vertex is still darkened (units). */
  groundReach?: number;
  /** Darkening factor at full contact (0..1, where 0 = fully black). */
  groundMin?: number;
  /** Cavity darkening strength (0..1). Vertices tucked into concave
   *  regions of their own mesh are darkened. */
  cavityStrength?: number;
  /** Overall multiplier applied to the final colour. */
  intensity?: number;
}

const DEFAULTS: Required<VertexAOOptions> = {
  groundYs: [0],
  groundReach: 1.2,
  groundMin: 0.55,
  cavityStrength: 0.35,
  intensity: 1.0,
};

/**
 * Bake vertex AO into `geometry.attributes.color`.
 *
 * If the geometry has no color attribute, one is created (white base) so the
 * result is multiplicative rather than replacing anything. Existing colours
 * are preserved and darkened, never overwritten.
 */
export function applyVertexAO(geometry: THREE.BufferGeometry, options: VertexAOOptions = {}): void {
  const opts = { ...DEFAULTS, ...options };
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return;

  let color = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!color) {
    const arr = new Float32Array(pos.count * 3);
    arr.fill(1);
    color = new THREE.BufferAttribute(arr, 3);
    geometry.setAttribute('color', color);
  }

  // Precompute per-vertex nearest ground distance factor.
  const groundFactors = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    let best = 1;
    for (const gy of opts.groundYs) {
      const d = Math.abs(y - gy);
      if (d < opts.groundReach) {
        const t = d / opts.groundReach;
        const f = opts.groundMin + (1 - opts.groundMin) * t;
        if (f < best) best = f;
      }
    }
    groundFactors[i] = best;
  }

  // Cavity: a vertex is darkened when its neighbours (in index order, when
  // present) are close in space — i.e. it sits in a crevice. We approximate
  // by comparing each vertex to the average of its immediate neighbours in the
  // position array.
  const cavity = new Float32Array(pos.count);
  cavity.fill(1);
  if (pos.count > 3) {
    for (let i = 1; i < pos.count - 1; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const lx = pos.getX(i - 1), ly = pos.getY(i - 1), lz = pos.getZ(i - 1);
      const rx = pos.getX(i + 1), ry = pos.getY(i + 1), rz = pos.getZ(i + 1);
      const ax = (lx + rx) / 2, ay = (ly + ry) / 2, az = (lz + rz) / 2;
      const dx = px - ax, dy = py - ay, dz = pz - az;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      // Small distance => tucked in => darker.
      const factor = 1 - opts.cavityStrength * Math.max(0, 1 - Math.min(1, dist / 0.5));
      cavity[i] = factor;
    }
  }

  for (let i = 0; i < pos.count; i++) {
    const f = groundFactors[i] * cavity[i] * opts.intensity;
    const clamped = Math.max(0, Math.min(1, f));
    color.setX(i, color.getX(i) * clamped);
    color.setY(i, color.getY(i) * clamped);
    color.setZ(i, color.getZ(i) * clamped);
  }
  color.needsUpdate = true;
}

/**
 * Apply vertex AO to every mesh in a `THREE.Group` (and nested groups).
 * Returns the number of meshes touched.
 */
export function applyVertexAOToGroup(root: THREE.Object3D, options: VertexAOOptions = {}): number {
  const done = new Set<THREE.BufferGeometry>();
  let count = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (obj instanceof THREE.InstancedMesh) return;
    const geo = mesh.isMesh && mesh.geometry ? (mesh.geometry as THREE.BufferGeometry) : null;
    if (!geo || done.has(geo)) return;
    done.add(geo);
    applyVertexAO(geo, options);
    count++;
  });
  return count;
}
