import * as THREE from 'three';
import { getCameraAuthority, getCameraStateAdapter } from '../camera/CameraStateAdapter';

/**
 * Camera module
 * Handles camera initialization and management
 */

export type EditorCameraMode = 'PERSPECTIVE' | 'ORTHOGRAPHIC';

let activeCamera: THREE.Camera | null = null;
let perspectiveCamera: THREE.PerspectiveCamera | null = null;
let orthographicCamera: THREE.OrthographicCamera | null = null;
let cameraMode: EditorCameraMode = 'PERSPECTIVE';

const ORTHO_FRUSTUM_SIZE = 40;

export function initCamera(): THREE.PerspectiveCamera {
  perspectiveCamera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    0.1,
    1000,
  );
  perspectiveCamera.name = 'mainPerspectiveCamera';
  activeCamera = perspectiveCamera;
  cameraMode = 'PERSPECTIVE';
  return perspectiveCamera;
}

export function getCamera(): THREE.Camera | null {
  return activeCamera;
}

export function getPerspectiveCamera(): THREE.PerspectiveCamera | null {
  return perspectiveCamera;
}

export function getCameraMode(): EditorCameraMode {
  return cameraMode;
}

export function createOrthographicCamera(): THREE.OrthographicCamera {
  const aspect = window.innerWidth / window.innerHeight;
  const halfHeight = ORTHO_FRUSTUM_SIZE / 2;
  const halfWidth = halfHeight * aspect;
  const ortho = new THREE.OrthographicCamera(
    -halfWidth,
    halfWidth,
    halfHeight,
    -halfHeight,
    0.1,
    1000,
  );
  ortho.name = 'mainOrthographicCamera';
  ortho.zoom = 2;
  ortho.position.set(0, 40, 0);
  ortho.up.set(0, 0, -1);
  ortho.lookAt(new THREE.Vector3(0, 0, 0));
  ortho.updateProjectionMatrix();
  orthographicCamera = ortho;
  return ortho;
}

export function switchToOrthographicCamera(): THREE.OrthographicCamera | null {
  if (!orthographicCamera) {
    orthographicCamera = createOrthographicCamera();
  }
  activeCamera = orthographicCamera;
  cameraMode = 'ORTHOGRAPHIC';
  return orthographicCamera;
}

export function switchToPerspectiveCamera(): THREE.PerspectiveCamera | null {
  if (!perspectiveCamera) {
    perspectiveCamera = new THREE.PerspectiveCamera(
      75,
      window.innerWidth / window.innerHeight,
      0.1,
      1000,
    );
    perspectiveCamera.name = 'mainPerspectiveCamera';
  }
  activeCamera = perspectiveCamera;
  cameraMode = 'PERSPECTIVE';
  return perspectiveCamera;
}

export function setCameraPosition(x: number, y: number, z: number): void {
  if (!activeCamera) return;
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter) {
    console.warn('[Camera] CameraStateAdapter not initialized');
    return;
  }
  const applied = cameraAdapter.applySnapshot({
    position: { x, y, z },
  }, getCameraAuthority());
  if (!applied) {
    console.warn('[Camera] Camera position update was blocked by authority gating');
  }
}

export function setCameraLookAt(x: number, y: number, z: number): void {
  if (!activeCamera) return;
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter) {
    console.warn('[Camera] CameraStateAdapter not initialized');
    return;
  }
  const target = new THREE.Vector3(x, y, z);
  const lookAtMatrix = new THREE.Matrix4().lookAt(activeCamera.position, target, activeCamera.up);
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(lookAtMatrix);
  const applied = cameraAdapter.applySnapshot({
    quaternion: {
      x: quaternion.x,
      y: quaternion.y,
      z: quaternion.z,
      w: quaternion.w,
    },
  }, getCameraAuthority());
  if (!applied) {
    console.warn('[Camera] Camera look-at update was blocked by authority gating');
  }
}

export function updateCameraAspect(width: number, height: number): void {
  if (!activeCamera) return;
  const aspect = width / height;
  if (activeCamera instanceof THREE.PerspectiveCamera) {
    activeCamera.aspect = aspect;
    activeCamera.updateProjectionMatrix();
  } else if (activeCamera instanceof THREE.OrthographicCamera) {
    const halfHeight = ORTHO_FRUSTUM_SIZE / 2;
    const halfWidth = halfHeight * aspect;
    activeCamera.left = -halfWidth;
    activeCamera.right = halfWidth;
    activeCamera.top = halfHeight;
    activeCamera.bottom = -halfHeight;
    activeCamera.updateProjectionMatrix();
  }
}
