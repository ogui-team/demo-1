/**
 * EditorViewportProjector — pure `EditorDocument -> THREE.Scene` projection.
 *
 * The document is the truth; this projector owns ONLY the view:
 *  - one `entityRoot` Group per record, tagged
 *    `userData.isEditorEntityRoot === true` + `userData.editorEntityId`,
 *    named `entity_<id>` (the name `EntityRenderer.rebindSceneMeshes` and
 *    `resolveEntityRoot` already key on — no second convention);
 *  - the loaded GLB/procedural visual lives in a `visualContainer` CHILD of
 *    the root and is never transformed directly — gizmos, snapping and
 *    selection only ever touch the root;
 *  - sync only writes `position/rotation/scale` from the document and
 *    swaps visuals when `assetId` changes; disposal frees owned resources
 *    but never touches cache-shared (`sharedAssetInstance`) ones.
 *
 * Invariant: `entityRootById.size === doc.entities.length` after sync.
 */
import * as THREE from 'three';
import type { EditorDocument, EditorEntityRecord } from '@engine/1-kernel/core/public-api';
import { editorAssetCatalog } from '@engine/4-runtime/editor/assets/EditorAssetCatalog';

export type EditorVisualLoader = (assetId: string) => THREE.Object3D;

const ROOT_ASSET_KEY = '__editorAssetId';

export class EditorViewportProjector {
  private readonly entityRootById = new Map<string, THREE.Group>();

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly loadVisual: EditorVisualLoader = (assetId) => editorAssetCatalog.instantiate(assetId),
  ) {}

  get count(): number {
    return this.entityRootById.size;
  }

  getEntityRoot(entityId: string): THREE.Group | null {
    return this.entityRootById.get(entityId) ?? null;
  }

  sync(doc: EditorDocument): void {
    const liveIds = new Set<string>();
    for (const record of doc.entities) {
      liveIds.add(record.id);
      const root = this.ensureRoot(record);
      root.position.set(record.position[0], record.position[1], record.position[2]);
      root.rotation.set(record.rotationEuler[0], record.rotationEuler[1], record.rotationEuler[2]);
      root.scale.set(record.scale[0], record.scale[1], record.scale[2]);
      this.ensureVisual(root, record);
    }
    for (const entityId of [...this.entityRootById.keys()]) {
      if (!liveIds.has(entityId)) this.disposeEntity(entityId);
    }
  }

  disposeEntity(entityId: string): void {
    const root = this.entityRootById.get(entityId);
    if (!root) return;
    this.entityRootById.delete(entityId);
    root.parent?.remove(root);
    disposeOwnedResources(root);
  }

  disposeAll(): void {
    for (const entityId of [...this.entityRootById.keys()]) this.disposeEntity(entityId);
  }

  private ensureRoot(record: EditorEntityRecord): THREE.Group {
    const existing = this.entityRootById.get(record.id);
    if (existing) return existing;
    const root = new THREE.Group();
    root.name = `entity_${record.id}`;
    root.userData.isEditorEntityRoot = true;
    root.userData.editorEntityId = record.id;
    root.userData.entityId = record.id;
    const visualContainer = new THREE.Group();
    visualContainer.name = 'visualContainer';
    root.add(visualContainer);
    this.entityRootById.set(record.id, root);
    this.parent.add(root);
    return root;
  }

  private ensureVisual(root: THREE.Group, record: EditorEntityRecord): void {
    if (root.userData[ROOT_ASSET_KEY] === record.assetId) return;
    root.userData[ROOT_ASSET_KEY] = record.assetId;
    const container = root.getObjectByName('visualContainer');
    if (!container) return;
    for (const child of [...container.children]) {
      container.remove(child);
      disposeOwnedResources(child);
    }
    container.add(this.loadVisual(record.assetId));
  }
}

/**
 * Dispose resources this tree OWNS. `sharedAssetInstance` subtrees belong to
 * the model cache and outlive every instance — disposing their geometry or
 * materials would blank every other instance of the same key.
 */
function disposeOwnedResources(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (object.userData?.sharedAssetInstance === true) return;
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = mesh.material
      ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      : [];
    for (const material of materials) {
      const withMaps = material as THREE.Material & Record<string, unknown>;
      for (const value of Object.values(withMaps)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose?.();
    }
  });
}
