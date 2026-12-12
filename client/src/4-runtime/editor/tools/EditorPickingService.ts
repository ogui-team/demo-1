/**
 * EditorPickingService — root-resolving pick helpers (E3-T1).
 *
 * The defect class this owns: a raycast returns a LEAF mesh inside a GLB, and
 * callers that read `hit.object` (or only its own `userData`) manipulate or
 * deselect the wrong thing. Resolution rules, in priority order:
 *
 *  1. nearest ancestor with `userData.isEditorEntityRoot === true`
 *     → its `editorEntityId` (the projector's contract);
 *  2. nearest ancestor with a string `userData.entityId`;
 *  3. nearest ancestor named `entity_<id>` (EntityRenderer's binding name).
 *
 * Gizmo priority stays where it already works — `InputRouter` routes gizmo
 * before selection and `GizmoSystem` consumes its pointerdown — this service
 * only makes the identity resolution identical for every caller.
 */
import * as THREE from 'three';

const ENTITY_NAME_PREFIX = 'entity_';

export function findEditorEntityRoot(hit: THREE.Object3D | null): THREE.Object3D | null {
  let current: THREE.Object3D | null = hit;
  while (current) {
    if (current.userData?.isEditorEntityRoot === true) return current;
    current = current.parent;
  }
  return null;
}

export function resolveEditorEntityId(hit: THREE.Object3D | null): string | null {
  const root = findEditorEntityRoot(hit);
  if (root) {
    const rootId = root.userData.editorEntityId ?? root.userData.entityId;
    if (typeof rootId === 'string' && rootId.length > 0) return rootId;
  }
  let current: THREE.Object3D | null = hit;
  while (current) {
    const userData = current.userData as { entityId?: unknown; editorEntityId?: unknown } | undefined;
    if (typeof userData?.editorEntityId === 'string' && userData.editorEntityId.length > 0) {
      return userData.editorEntityId;
    }
    if (typeof userData?.entityId === 'string' && userData.entityId.length > 0) {
      return userData.entityId;
    }
    if (current.name.startsWith(ENTITY_NAME_PREFIX) && current.name.length > ENTITY_NAME_PREFIX.length) {
      return current.name.slice(ENTITY_NAME_PREFIX.length);
    }
    current = current.parent;
  }
  return null;
}

/** True when the subtree contains an InstancedMesh (sphere prechecks must bail). */
export function subtreeContainsInstancedMesh(root: THREE.Object3D): boolean {
  let found = false;
  root.traverse((object) => {
    if ((object as THREE.InstancedMesh).isInstancedMesh) found = true;
  });
  return found;
}
