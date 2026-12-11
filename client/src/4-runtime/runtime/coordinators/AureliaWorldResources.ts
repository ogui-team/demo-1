/**
 * WORLD RESOURCE TRACKING + DISPOSAL — the one owner of "what a built
 * world allocated, and how it is released".
 *
 * A procedural world build creates thousands of geometries, materials and
 * label textures. Two release paths exist and they must not become two
 * owners of the same mapping:
 *
 *   1. The in-tree traverse (`disposeWorldGroup`): everything parented
 *      under the level root is disposed here — geometries, materials,
 *      and the CanvasTextures a Sprite owns.
 *   2. The tracker (`WorldResourceTracker`): resources the builder
 *      created that are NOT (only) reachable from the root — the base
 *      material palette handed to other systems, a root/group added
 *      straight to the scene. The builder registers those as it creates
 *      them; `disposeWorldGroup` drains the tracker after the traverse.
 *
 * Ownership rules that are NOT negotiable (each cost a real bug):
 *
 *   - Shared module resources are nobody's to release. Every three.js
 *     Sprite carries the same module-level quad as its `geometry`;
 *     disposing it releases a resource every live sprite still uses.
 *   - A material's `map` is disposed only when this tree OWNS it:
 *     Sprite label CanvasTextures are per-label and owned here.
 *     Surface-library textures (`getTiledSurfaceTexture`) are CACHED
 *     and shared across builds — disposing them would blank every
 *     surface in the next world. Mesh materials are disposed; their
 *     maps are not.
 *   - Disposal is deduplicated: instanced batches and prop kits share
 *     one material across hundreds of meshes. The traverse collects
 *     into sets and disposes each resource exactly once.
 */

import * as THREE from 'three';

/** userData key under which a builder stashes its tracker on the root group. */
export const AURELIA_RESOURCE_TRACKER_KEY = '__aureliaResourceTracker';

export class WorldResourceTracker {
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly roots = new Set<THREE.Object3D>();

  registerRoot(root: THREE.Object3D): THREE.Object3D {
    this.roots.add(root);
    return root;
  }

  trackGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    this.geometries.add(geometry);
    return geometry;
  }

  trackMaterial<T extends THREE.Material>(material: T): T {
    this.materials.add(material);
    return material;
  }

  trackTexture<T extends THREE.Texture>(texture: T): T {
    this.textures.add(texture);
    return texture;
  }

  /** Whether a resource is already registered (traverse dedup reads this). */
  hasGeometry(geometry: THREE.BufferGeometry): boolean {
    return this.geometries.has(geometry);
  }

  hasMaterial(material: THREE.Material): boolean {
    return this.materials.has(material);
  }

  /** Drop instances the tree traverse already disposed, so the drain pass never double-disposes. */
  forget(resources: { geometries?: Iterable<THREE.BufferGeometry>; materials?: Iterable<THREE.Material>; textures?: Iterable<THREE.Texture> }): void {
    if (resources.geometries) for (const geometry of resources.geometries) this.geometries.delete(geometry);
    if (resources.materials) for (const material of resources.materials) this.materials.delete(material);
    if (resources.textures) for (const texture of resources.textures) this.textures.delete(texture);
  }

  /** Diagnostic counts for tests / leak probes. */
  getPendingCounts(): { geometries: number; materials: number; textures: number; roots: number } {
    return {
      geometries: this.geometries.size,
      materials: this.materials.size,
      textures: this.textures.size,
      roots: this.roots.size,
    };
  }

  /**
   * Dispose every registered resource exactly once and detach every
   * registered root (lights included — they have no dispose; leaving the
   * scene graph IS their release). Idempotent: a second call is a no-op.
   */
  disposeAll(): void {
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    for (const texture of this.textures) texture.dispose();
    for (const root of this.roots) root.removeFromParent();
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
    this.roots.clear();
  }
}

/** The tracker a builder stashed on its root group, if any. */
export function getWorldResourceTracker(root: THREE.Object3D): WorldResourceTracker | null {
  const tracker = (root.userData as Record<string, unknown> | undefined)?.[AURELIA_RESOURCE_TRACKER_KEY];
  return tracker instanceof WorldResourceTracker ? tracker : null;
}

/**
 * Dispose a built world: traverse-dispose the tree (deduplicated), then
 * drain the builder's tracker for anything that lived outside the tree.
 * The root is detached from its parent.
 */
export function disposeWorldGroup(root: THREE.Object3D): void {
  const tracker = getWorldResourceTracker(root);
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const ownedTextures = new Set<THREE.Texture>();

  root.traverse((object) => {
    // Sprites first: they carry three.js's SHARED module quad as geometry
    // (never dispose it) but own a per-label SpriteMaterial + CanvasTexture
    // map (always dispose both — disposing a material does not release its
    // map, and each label is a 512×96 GPU upload this tree owns).
    const sprite = object as THREE.Sprite;
    if (sprite.isSprite) {
      const map = sprite.material.map;
      if (map instanceof THREE.CanvasTexture) {
        ownedTextures.add(map);
      }
      materials.add(sprite.material);
      return;
    }

    const disposable = object as THREE.Mesh;
    if (!disposable.geometry) return;
    geometries.add(disposable.geometry);
    const material = disposable.material;
    if (Array.isArray(material)) {
      for (const entry of material) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  });

  // The traverse owns in-tree instances: forget them in the tracker so its
  // drain pass releases ONLY what lived outside the tree.
  tracker?.forget({ geometries, materials, textures: ownedTextures });

  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of ownedTextures) texture.dispose();

  root.removeFromParent();
  tracker?.disposeAll();
}
