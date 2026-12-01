/**
 * ONE pick per click, and a sphere precheck that can only over-keep.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * "What is under the cursor?" had three owners, each with its own scene
 * traversal and its own raycast: `SelectionSystem.isClickOnGizmo`,
 * `SelectionSystem.performSelection` and `GizmoSystem.handlePointerDown`. A click
 * paid two traversals and two full recursive casts, and every candidate that
 * three's own bounding-sphere test could not reject cost a triangle walk.
 *
 * `EditorPointerPicker` is the single owner: one `intersectObjects` call, and a
 * world-space bounding-sphere precheck per candidate before it. The precheck is
 * conservative — a sphere that contains the object's world box is a superset of
 * the object — so a miss is a true miss and the optimisation cannot change what
 * is pickable.
 *
 * HOW IT IS MEASURED
 * ------------------
 * By CALL COUNT on the real `ViewportRaycastManager`, and by the argument the
 * real cast receives: a far candidate must never reach it.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ViewportRaycastManager } from '@engine/4-runtime/editor/tools/ViewportRaycastManager';
import { EditorPointerPicker } from '@engine/4-runtime/editor/tools/EditorPointerPicker';

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 2000);
  camera.position.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  return camera;
}

function boxAt(x: number, y: number, z: number, size = 1): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size));
  mesh.position.set(x, y, z);
  mesh.updateWorldMatrix(true, true);
  return mesh;
}

const CENTRE = new THREE.Vector2(0, 0);

describe('EditorPointerPicker', () => {
  it('issues exactly ONE raycast for a click that has gizmo and selectable targets', () => {
    const manager = new ViewportRaycastManager();
    const cast = vi.spyOn(manager, 'raycastObjects');
    const picker = new EditorPointerPicker(manager);
    const camera = makeCamera();

    const gizmo = boxAt(0, 0, -5);
    gizmo.userData.isGizmo = true;
    const body = boxAt(1, 0, -5);
    const selectable = boxAt(-1, 0, -5);

    picker.pick(CENTRE, camera, {
      gizmoObjects: [gizmo],
      bodyObject: body,
      selectableObjects: [selectable],
    });

    // Two raycasts used to be the floor here (gizmo test + selection test), and
    // the gizmo path added a third for the body.
    expect(cast).toHaveBeenCalledTimes(1);
  });

  it('drops a candidate whose world sphere the ray misses, before any triangle test', () => {
    const manager = new ViewportRaycastManager();
    const cast = vi.spyOn(manager, 'raycastObjects');
    const picker = new EditorPointerPicker(manager);
    const camera = makeCamera();

    const near = boxAt(0, 0, -5);
    const farBehind = boxAt(0, 0, +500); // behind the camera
    const farSide = boxAt(900, 0, -5); // far off-axis

    const pick = picker.pick(CENTRE, camera, {
      selectableObjects: [near, farBehind, farSide],
    });

    expect(cast).toHaveBeenCalledTimes(1);
    const passed = cast.mock.calls[0][2] as THREE.Object3D[];
    expect(passed).toHaveLength(1);
    expect(passed[0]).toBe(near);
    expect(pick.kind).toBe('entity');
  });

  it('classifies a gizmo hit, a body hit and an entity hit', () => {
    const manager = new ViewportRaycastManager();
    const picker = new EditorPointerPicker(manager);
    const camera = makeCamera();

    const gizmo = boxAt(0, 0, -5);
    gizmo.userData.isGizmo = true;
    expect(picker.pick(CENTRE, camera, { gizmoObjects: [gizmo] }).kind).toBe('gizmo');

    const body = boxAt(0, 0, -5);
    expect(picker.pick(CENTRE, camera, { bodyObject: body }).kind).toBe('body');

    const selectable = boxAt(0, 0, -5);
    selectable.userData.entityId = 'entity_1';
    const picked = picker.pick(CENTRE, camera, { selectableObjects: [selectable] });
    expect(picked.kind).toBe('entity');
    expect(picked.entityId).toBe('entity_1');
  });

  it('returns no pick when every candidate is rejected by the precheck', () => {
    const manager = new ViewportRaycastManager();
    const cast = vi.spyOn(manager, 'raycastObjects');
    const picker = new EditorPointerPicker(manager);
    const camera = makeCamera();

    const behind = boxAt(0, 0, +50);
    const pick = picker.pick(CENTRE, camera, { selectableObjects: [behind] });

    expect(pick.kind).toBe('none');
    expect(cast).not.toHaveBeenCalled();
  });
});