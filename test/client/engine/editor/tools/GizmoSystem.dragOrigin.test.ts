/**
 * A drag with no plane origin must not measure its delta from the world origin.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `setupDragPlane` ended with:
 *
 *     const startHit = new THREE.Vector3();
 *     this.raycaster.ray.intersectPlane(this.dragPlane, startHit);
 *     this.dragStartPlanePoint.copy(startHit);
 *
 * `Ray.intersectPlane` returns `null` on a miss and leaves the target vector
 * UNTOUCHED — so `startHit` was still (0,0,0) and that became the drag origin.
 * The next `handlePointerMove` computed `worldDelta = currentPoint - (0,0,0)`,
 * i.e. the ABSOLUTE world point under the cursor, and `applyBodyDrag` added it
 * to the entity position. The body left the viewport in one frame.
 *
 * The visible sequence is exactly the report: drag/drop a model in, move it
 * around (that drag set a valid origin), then CLICK it — the click's drag setup
 * misses the plane, inherits the zero origin, and the body teleports away. The
 * selection outline is an axis-aligned world box, so it is left behind at the
 * old spot, which reads as "the hitbox wireframe is angled wrong".
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the real private `setupDragPlane`, with a plane the ray cannot hit,
 * then the real `handlePointerMove`. The assertion is that the drag ABORTS and
 * the origin is not rewritten to zero.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GizmoSystem } from '@engine/4-runtime/editor/tools/GizmoSystem';
import { Entity } from '@engine/1-kernel/core/public-api';

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.rotation.set(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  return camera;
}

function makeGizmo(scene: THREE.Scene, camera: THREE.Camera) {
  const stateManager = {
    get: vi.fn((key: string) => {
      if (key.endsWith('.position')) return { x: 0, y: 0, z: -5 };
      if (key.endsWith('.rotation')) return { x: 0, y: 0, z: 0 };
      if (key.endsWith('.scale')) return { x: 1, y: 1, z: 1 };
      return undefined;
    }),
    set: vi.fn(() => true),
  };
  const modeManager = {
    getMode: vi.fn(() => 'editor'),
    registerListener: vi.fn(() => () => undefined),
  };
  const entity = new Entity('floor-1', 'WorldGround');
  const gizmo = new GizmoSystem(scene, stateManager as any, modeManager as any, camera, {
    enableLogging: false,
  });
  gizmo.setEntityManager({
    getEntity: () => entity,
    onEntityDestroyed: () => () => undefined,
    onEntityUpdated: () => () => undefined,
  });
  gizmo.setSelectedEntityIds([entity.id]);
  return { gizmo, entity };
}

describe('GizmoSystem drag origin', () => {
  it('aborts the drag instead of adopting a zero origin when the plane is missed', () => {
    const scene = new THREE.Scene();
    const camera = makeCamera();
    const { gizmo } = makeGizmo(scene, camera);

    // A plane whose normal is PERPENDICULAR to the view ray: the ray is parallel
    // to the plane and `intersectPlane` returns null.
    const parallelPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    (gizmo as any).dragPlane.copy(parallelPlane);
    (gizmo as any).isDraggingBody = true;
    (gizmo as any).dragStartPlanePoint.set(1, 2, 3);

    (gizmo as any).setupDragPlane(new THREE.Vector3(0, 0, -5));

    // The drag must not stay armed...
    expect((gizmo as any).isDraggingBody).toBe(false);
    expect((gizmo as any).draggedAxis).toBeNull();
    // ...and the previous origin must survive, never become (0,0,0).
    expect((gizmo as any).dragStartPlanePoint.toArray()).toEqual([1, 2, 3]);

    gizmo.destroy();
  });

  it('does not move the body on a move that follows a missed setup', () => {
    const scene = new THREE.Scene();
    const camera = makeCamera();
    const { gizmo, entity } = makeGizmo(scene, camera);
    const body = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    body.name = `entity_${entity.id}`;
    body.position.set(0, 0, -5);
    scene.add(body);

    (gizmo as any).dragPlane.copy(new THREE.Plane(new THREE.Vector3(1, 0, 0), 0));
    (gizmo as any).isDraggingBody = true;
    (gizmo as any).setupDragPlane(new THREE.Vector3(0, 0, -5));
    expect((gizmo as any).isDraggingBody).toBe(false);

    const before = body.position.clone();
    // A plain object, not a `MouseEvent`: this suite runs in the node
    // environment, and the drag is already aborted so the event is never read.
    (gizmo as any).handlePointerMove({ clientX: 900, clientY: 700 });

    expect(body.position.toArray()).toEqual(before.toArray());
    gizmo.destroy();
  });
});