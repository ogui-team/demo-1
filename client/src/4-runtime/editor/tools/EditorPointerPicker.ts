import * as THREE from 'three';
import type { ViewportRaycastManager } from './ViewportRaycastManager';
import { resolveEditorEntityId, subtreeContainsInstancedMesh } from './EditorPickingService';

/**
 * The ONE viewport pick.
 *
 * THE PROBLEM THIS REPLACES
 * -------------------------
 * "Which editor thing is under the cursor?" had three answers, each computed by
 * its own owner:
 *
 *   - `SelectionSystem.isClickOnGizmo` — a full `scene.traverseVisible` to
 *     collect gizmo objects, then a raycast;
 *   - `SelectionSystem.performSelection` — another traversal for selectables,
 *     then a second raycast;
 *   - `GizmoSystem.handlePointerDown` — a third traversal for the axis arrows,
 *     a raycast, and a fourth for the body.
 *
 * A click that reached selection paid two traversals and two raycasts; a click
 * that reached the gizmo paid two of each as well. Every traversal is O(scene),
 * and every raycast tests every triangle of every candidate that three's own
 * bounding-sphere test cannot reject — which for an authored `.glb` prop is
 * thousands of triangles per candidate.
 *
 * THE SHAPE OF THE FIX
 * --------------------
 * One method, one `intersectObjects` call, and a **world-space bounding-sphere
 * precheck per candidate** before that call. A candidate whose sphere the ray
 * misses is dropped whole — subtree and all — so a dense model behind the cursor
 * costs one sphere test instead of a triangle walk. The single hit list is then
 * CLASSIFIED (gizmo / body / entity) by walking up from the hit object, which is
 * what the three callers used to decide between them.
 *
 * The precheck is conservative by construction: a sphere that contains the
 * object's world box is a superset of the object, so a miss is a true miss. It
 * can only over-keep, never over-reject.
 */
export type EditorPickKind = 'gizmo' | 'body' | 'entity' | 'none';

export interface EditorPickTargets {
  /** Gizmo handles (`userData.isGizmo`), tested non-recursively by the old code. */
  gizmoObjects?: THREE.Object3D[];
  /** The selected entity's body, for a free-body drag. */
  bodyObject?: THREE.Object3D | null;
  /** Selectable entity meshes. */
  selectableObjects?: THREE.Object3D[];
}

export interface EditorPick {
  kind: EditorPickKind;
  object: THREE.Object3D | null;
  point: THREE.Vector3 | null;
  distance: number;
  entityId: string | null;
}

const NO_PICK: EditorPick = {
  kind: 'none',
  object: null,
  point: null,
  distance: Infinity,
  entityId: null,
};

export class EditorPointerPicker {
  private readonly raycaster = new THREE.Raycaster();
  private readonly sphere = new THREE.Sphere();
  private readonly centre = new THREE.Vector3();

  constructor(private readonly manager: ViewportRaycastManager) {}

  /**
   * One pick over every editor target. Returns the nearest hit, classified.
   */
  pick(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    targets: EditorPickTargets,
  ): EditorPick {
    const gizmoObjects = targets.gizmoObjects ?? [];
    const selectableObjects = targets.selectableObjects ?? [];
    const bodyObject = targets.bodyObject ?? null;

    // Compose once, de-duplicated, in priority order. The old code asked the
    // same question three times over overlapping sets.
    const candidates: THREE.Object3D[] = [];
    const seen = new Set<number>();
    const push = (object: THREE.Object3D | null | undefined): void => {
      if (!object || seen.has(object.id)) return;
      seen.add(object.id);
      candidates.push(object);
    };
    for (const object of gizmoObjects) push(object);
    push(bodyObject);
    for (const object of selectableObjects) push(object);

    if (candidates.length === 0) return NO_PICK;

    // `createRay` primes the shared raycaster; the precheck and the real cast
    // must agree on the ray, so both read it from here.
    const ray = this.manager.createRay(mouse, camera);

    const visible: THREE.Object3D[] = [];
    for (const candidate of candidates) {
      if (this.worldSphereContains(ray, candidate)) visible.push(candidate);
    }
    if (visible.length === 0) return NO_PICK;

    const hits = this.manager.raycastObjects(mouse, camera, visible, true);
    if (hits.length === 0) return NO_PICK;

    const first = hits[0];
    const gizmoIds = new Set(gizmoObjects.map((object) => object.id));
    const selectableIds = new Set(selectableObjects.map((object) => object.id));

    let kind: EditorPickKind = 'none';
    let entityId: string | null = null;
    let current: THREE.Object3D | null = first.object;
    while (current) {
      if (kind === 'none' && gizmoIds.has(current.id)) kind = 'gizmo';
      if (kind === 'none' && bodyObject && current === bodyObject) kind = 'body';
      if (selectableIds.has(current.id)) {
        if (kind === 'none') kind = 'entity';
        if (!entityId) {
          entityId =
            (current.userData as { entityId?: string } | undefined)?.entityId ??
            (first.object.userData as { entityId?: string } | undefined)?.entityId ??
            null;
        }
      }
      current = current.parent;
    }
    if (kind === 'none') kind = 'entity';
    if (!entityId) {
      // Root-resolving fallback (E3-T1): an unstamped composite child must
      // still resolve via its `entity_<id>` root instead of reading as a
      // deselect. `resolveEditorEntityId` walks editorEntityId/entityId/name.
      entityId = resolveEditorEntityId(first.object);
    }

    return {
      kind,
      object: first.object,
      point: first.point?.clone() ?? null,
      distance: first.distance,
      entityId,
    };
  }

  /**
   * Does the ray hit the candidate's WORLD bounding sphere?
   *
   * The sphere is recomputed per call rather than cached: an editor body moves
   * every frame, and a stale sphere is the "a sphere test is only as good as the
   * sphere" trap. `computeBoundingSphere` on the geometry is cached by three, so
   * this is a matrix transform and a dot product per candidate.
   */
  private worldSphereContains(ray: THREE.Ray, object: THREE.Object3D): boolean {
    // InstancedMesh bounds live in instanceMatrix; three's geometry sphere and
    // Box3.setFromObject both ignore it, so the precheck would whole-subtree
    // reject clicks on distant instances. Conservative: keep the candidate
    // and let the real cast decide.
    if (subtreeContainsInstancedMesh(object)) return true;
    object.updateWorldMatrix(true, false);
    const meshLike = object as THREE.Mesh;
    const geometry = meshLike.geometry as THREE.BufferGeometry | undefined;
    if (geometry) {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      if (geometry.boundingSphere) {
        this.sphere.copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
        return ray.intersectsSphere(this.sphere);
      }
    }
    // A group (composite prefab) has no geometry: its world box is the bound.
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) return true; // nothing to reject on: let the real cast decide
    box.getBoundingSphere(this.sphere);
    return ray.intersectsSphere(this.sphere);
  }
}