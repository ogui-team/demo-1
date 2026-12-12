import * as THREE from 'three';
import { matchesRaycastLayers, type RaycastLayer } from '@engine/1-kernel/core/public-api';

export type ViewportPickType = 'entity' | 'gizmo' | 'overlay' | 'world' | 'none';

export interface ViewportPickResult {
  type: ViewportPickType;
  object: THREE.Object3D | null;
  point: THREE.Vector3 | null;
  normal: THREE.Vector3 | null;
  distance: number;
  entityId?: string;
  hitType?: string;
}

export interface ViewportRaycastConfig {
  raycastDistance?: number;
}

/**
 * RENDER space -> WORLD space for a point hit on `object`.
 *
 * Level geometry lives under the floating-origin shifted group, so a mesh
 * raycast returns points in render space (`world - origin.x/y/z`). Entity
 * transforms live in world space. Using the hit point raw writes the
 * origin offset into entity Y ("objects float/placed in the sky"). The
 * shift is a pure translation of the top-level ancestor, so inverting that
 * ancestor's matrixWorld converts the point back. Outside any shift the
 * ancestor matrix is identity and this is a no-op.
 */
export function renderPointToWorldSpace(
  scene: THREE.Object3D,
  object: THREE.Object3D,
  point: THREE.Vector3,
): THREE.Vector3 {
  let top: THREE.Object3D = object;
  while (top.parent && top.parent !== scene) top = top.parent;
  top.updateWorldMatrix(true, false);
  return point.clone().applyMatrix4(new THREE.Matrix4().copy(top.matrixWorld).invert());
}

export class ViewportRaycastManager {
  private readonly raycaster: THREE.Raycaster;

  constructor(config: ViewportRaycastConfig = {}) {
    this.raycaster = new THREE.Raycaster();
    this.raycaster.far = config.raycastDistance ?? 10000;
  }

  createMouseVector(event: MouseEvent, canvas: HTMLCanvasElement): THREE.Vector2 {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  createRay(mouse: THREE.Vector2, camera: THREE.Camera): THREE.Ray {
    this.raycaster.setFromCamera(mouse, camera);
    return this.raycaster.ray;
  }

  raycastObjects(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    objects: THREE.Object3D[],
    recursive = true,
  ): THREE.Intersection[] {
    this.raycaster.setFromCamera(mouse, camera);
    return this.raycaster.intersectObjects(objects, recursive);
  }

  raycastScene(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    scene: THREE.Scene,
    options?: {
      layerMask?: RaycastLayer[];
      exclude?: THREE.Object3D[];
    },
  ): THREE.Intersection[] {
    this.raycaster.setFromCamera(mouse, camera);
    const objects: THREE.Object3D[] = [];
    const excluded = new Set(options?.exclude ?? []);

    scene.traverseVisible((object) => {
      if (excluded.has(object)) return;
      if (options?.layerMask && !matchesRaycastLayers(object, options.layerMask)) return;
      objects.push(object);
    });

    return this.raycaster.intersectObjects(objects, true);
  }

  raycastPlane(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    plane: THREE.Plane,
  ): THREE.Vector3 | null {
    const ray = this.createRay(mouse, camera);
    const point = new THREE.Vector3();
    if (!ray.intersectPlane(plane, point)) {
      return null;
    }
    return point;
  }

  getDraftingPlaneIntersection(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    snapSize = 1.0,
    plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
  ): THREE.Vector3 | null {
    const hitPoint = this.raycastPlane(mouse, camera, plane);
    if (!hitPoint) {
      return null;
    }
    return this.snapToGrid(hitPoint, snapSize);
  }

  snapToGrid(point: THREE.Vector3, snapSize: number): THREE.Vector3 {
    return new THREE.Vector3(
      Math.round(point.x / snapSize) * snapSize,
      Math.round(point.y / snapSize) * snapSize,
      Math.round(point.z / snapSize) * snapSize,
    );
  }

  pickFirstEntityHit(
    mouse: THREE.Vector2,
    camera: THREE.Camera,
    objects: THREE.Object3D[],
  ): ViewportPickResult {
    const intersects = this.raycastObjects(mouse, camera, objects, true);
    if (intersects.length === 0) {
      return {
        type: 'none',
        object: null,
        point: null,
        normal: null,
        distance: Infinity,
      };
    }

    const first = intersects[0];
    return {
      type: 'entity',
      object: first.object,
      point: first.point.clone(),
      normal: first.face ? first.face.normal.clone() : new THREE.Vector3(0, 1, 0),
      distance: first.distance,
      entityId: (first.object.userData as any)?.entityId ?? null,
    };
  }
}
