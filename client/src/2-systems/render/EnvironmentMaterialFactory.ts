/**
 * EnvironmentMaterialFactory — centralised material creation for PS2-era
 * environment geometry.
 *
 * WHY THIS EXISTS
 * ---------------
 * Environment builders used to create `MeshLambertMaterial` ad hoc, with colour,
 * texture, emissive, vertex-colour and shadow flags decided at each call site.
 * That is how a wall ended up with a texture but no vertex colours, or a prop
 * with shadows disabled for no reason. This factory makes the decision
 * STRUCTURAL: every environment material goes through one function, so the
 * defaults (vertex colours on, shadows on, surface texture from family) are
 * guaranteed and a deviation is visible at the call site.
 *
 * All output is `MeshLambertMaterial` + `flatShading` (non-negotiable). No
 * PBR, no Standard material. Visual richness comes from the surface texture,
 * vertex colour (AO), and emissive accents — never from the material model.
 */

import * as THREE from 'three';
import {
  getSurfaceTexture,
  getTiledSurfaceTexture,
  resolveSurfaceFamily,
  type SurfaceTextureFamily,
} from './textures/SurfaceTextureLibrary';

export interface EnvironmentMaterialOptions {
  /** Base colour tint (multiplied with the surface texture). */
  color?: number;
  /** Surface texture family. If omitted, resolved from `prefabId`. */
  family?: SurfaceTextureFamily;
  /** Prefab id used to resolve a family when `family` is omitted. */
  prefabId?: string;
  /** Surface texture variant text. */
  variant?: string;
  /** Texture repeat (tiles). Defaults to 1x1. */
  repeat?: { x: number; y: number };
  /** Emissive colour (for magical/glowing props). */
  emissive?: number;
  /** Emissive intensity. */
  emissiveIntensity?: number;
  /** Enable vertex colours (AO). Defaults to true. */
  vertexColors?: boolean;
  /** Receive shadows. Defaults to true. */
  receiveShadow?: boolean;
  /** Cast shadows. Defaults to true. */
  castShadow?: boolean;
  /** Flat shading. Defaults to true (non-negotiable). */
  flatShading?: boolean;
}

export interface EnvironmentMaterialResult {
  material: THREE.MeshLambertMaterial;
  /** Whether the material carries a surface texture map. */
  hasMap: boolean;
  /** Resolved family. */
  family: SurfaceTextureFamily;
}

export function createEnvironmentMaterial(options: EnvironmentMaterialOptions = {}): EnvironmentMaterialResult {
  const family: SurfaceTextureFamily =
    options.family ?? (options.prefabId ? resolveSurfaceFamily(options.prefabId) : 'stone');

  const vertexColors = options.vertexColors !== false;
  const flatShading = options.flatShading !== false;

  const material = new THREE.MeshLambertMaterial({
    color: options.color ?? 0xffffff,
    flatShading,
    vertexColors,
  });

  if (options.emissive !== undefined) {
    material.emissive.set(options.emissive);
    material.emissiveIntensity = options.emissiveIntensity ?? 1.0;
  }

  // Surface texture.
  let hasMap = false;
  try {
    const tex =
      options.repeat && (options.repeat.x !== 1 || options.repeat.y !== 1)
        ? getTiledSurfaceTexture({ family, variant: options.variant }, options.repeat.x, options.repeat.y)
        : getSurfaceTexture({ family, variant: options.variant });
    material.map = tex;
    hasMap = true;
  } catch {
    // Surface texture unavailable (e.g. no document in tests) — leave untextured.
    hasMap = false;
  }

  // Shadow flags are properties of the MESH, not the material, but we expose
  // them here so callers read them from one place. They are applied by the
  // caller to mesh.castShadow/receiveShadow.
  void options.receiveShadow;
  void options.castShadow;

  return { material, hasMap, family };
}

/**
 * Apply shadow flags to a mesh from the same options, keeping the decision in
 * one place.
 */
export function applyShadowFlags(mesh: THREE.Mesh, options: EnvironmentMaterialOptions): void {
  mesh.castShadow = options.castShadow !== false;
  mesh.receiveShadow = options.receiveShadow !== false;
}
