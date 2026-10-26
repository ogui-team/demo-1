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
 * Guarantee `geometry` carries a `color` attribute.
 *
 * A `vertexColors: true` material on a geometry with no `color` attribute is
 * not "uncoloured" at draw time: WebGL supplies the generic vertex attribute
 * `(0, 0, 0, 1)`, so the mesh renders black. This creates a neutral base
 * (white by default) and leaves an existing attribute untouched, which makes
 * it safe to call after an AO bake.
 */
export function ensureVertexColorAttribute(
  geometry: THREE.BufferGeometry,
  red = 1,
  green = 1,
  blue = 1,
): THREE.BufferAttribute | null {
  const existing = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (existing) return existing;
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return null;

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    colors[i * 3] = red;
    colors[i * 3 + 1] = green;
    colors[i * 3 + 2] = blue;
  }
  const color = new THREE.BufferAttribute(colors, 3);
  geometry.setAttribute('color', color);
  return color;
}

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

  const color = ensureVertexColorAttribute(geometry);
  if (!color) return;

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

/**
 * Give every geometry drawn by a `vertexColors: true` material a neutral
 * `color` attribute if it has none.
 *
 * This is the complement of {@link applyVertexAOToGroup}, not a variant of it:
 * it bakes nothing. Instanced meshes are INCLUDED deliberately. Their shared
 * unit geometry must not receive a local-space AO gradient (the instance
 * matrix supplies the real scale and ground height), but without a `color`
 * attribute WebGL reads `(0, 0, 0, 1)` and draws the whole batch black.
 *
 * Returns the number of distinct geometries inspected.
 */
export function ensureVertexColorsForGroup(root: THREE.Object3D): number {
  const done = new Set<THREE.BufferGeometry>();
  let count = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean);
    const usesVertexColors = materials.some(
      (material) => (material as THREE.Material & { vertexColors?: boolean }).vertexColors === true,
    );
    if (!usesVertexColors) return;
    const geo = mesh.geometry as THREE.BufferGeometry;
    if (done.has(geo)) return;
    done.add(geo);
    ensureVertexColorAttribute(geo);
    count++;
  });
  return count;
}
