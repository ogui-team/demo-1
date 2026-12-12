/**
 * EditorAssetCatalog — the editor's ONE door to authored/procedural models.
 *
 * Consolidates over the existing `GltfModelCache` (packed `all_models.glb`,
 * per-key prototypes, per-instance clones) instead of building a second
 * loader. The rules that make editor placement safe:
 *
 *  1. The cached template is NEVER handed out — every call clones
 *     (`GltfModelCache.instantiate` / `AssetRegistry.createInstance`), so
 *     moving, hiding or deleting one instance cannot steal or move another.
 *     (Adding a cached `GLTF.scene` directly to a scene auto-removes it from
 *     its previous parent in three.js — the classic "previous model vanished".)
 *  2. A miss is a visible magenta error proxy, never an invisible empty
 *     Group, so placement/selection still work and bad assets are obvious.
 *  3. Prototypes arrive bottom-center normalised with forced geometry
 *     bounds (see `GltfModelCache.normalizeToBottomCenter`), so the gizmo
 *     sits at the model's base and frustum culling cannot hide it.
 */
import type * as THREE from 'three';
import {
  createBestAvailableInstance,
  createGltfErrorProxy,
  getGltfModelBounds,
  hasLoadedGltfModel,
  loadGltfModel,
  type GltfModelBounds,
} from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';

export interface EditorAssetCatalog {
  /** Sync best-available instance (authored clone, else procedural clone). */
  instantiate(assetId: string): THREE.Object3D;
  /** Awaits the authored load, then instantiates; error proxy on failure. */
  loadAndInstantiate(assetId: string): Promise<THREE.Object3D>;
  bounds(assetId: string): GltfModelBounds | null;
  isLoaded(assetId: string): boolean;
}

export const editorAssetCatalog: EditorAssetCatalog = {
  instantiate(assetId: string): THREE.Object3D {
    return createBestAvailableInstance(assetId) ?? createGltfErrorProxy(assetId);
  },

  async loadAndInstantiate(assetId: string): Promise<THREE.Object3D> {
    await loadGltfModel(assetId);
    return createBestAvailableInstance(assetId) ?? createGltfErrorProxy(assetId);
  },

  bounds(assetId: string): GltfModelBounds | null {
    return getGltfModelBounds(assetId);
  },

  isLoaded(assetId: string): boolean {
    return hasLoadedGltfModel(assetId);
  },
};
