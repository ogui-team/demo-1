import * as THREE from 'three';
import { getCameraAuthority, getCameraStateAdapter, setCameraProvider } from '../camera/CameraStateAdapter';
import {
  applyProjectionPolicy,
  defaultClassicPolicy,
  describe as describeProjection,
  resolveBootProjectionPolicy,
  resolveProjectionPolicy,
  type ProjectionPolicyConfig,
  type ProjectionPolicyReport,
  type ProjectionPolicyRequest,
} from './world/ProjectionPolicy';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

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

/**
 * Phase 0 / B3: single owner of near/far/FOV. Previously hardcoded as
 * `(75, aspect, 0.1, 1000)` in two places, which capped the world at 1 km
 * regardless of any streaming work. Resolved lazily to the classic policy
 * (near 0.1, far 5000) so the default path is a 5x draw-distance widening at
 * an unchanged depth ratio — visually indistinguishable from before, but with
 * headroom for Step 2's chunk rings.
 *
 * Lazy is load-bearing, not laziness: `initRenderer()` reads
 * `logarithmicDepthBuffer` out of this report at CONSTRUCTION time, so
 * `?logdepth=1` has to be consulted before the renderer exists and
 * `?logdepth=0`/absent has to leave the default alone.
 */
let projectionReport: ProjectionPolicyReport | null = null;

function resolveProjectionReport(): ProjectionPolicyReport {
  if (projectionReport === null) {
    projectionReport = resolveBootProjectionPolicy();
  }
  return projectionReport;
}

/**
 * Apply an explicit projection policy and re-project the live camera.
 *
 * Call BEFORE `initCamera()` when the renderer must be rebuilt (the
 * logarithmic path needs `logarithmicDepthBuffer` on the WebGLRenderer, which
 * is a construction-time flag — see ProjectionPolicy.ts).
 */
export function setProjectionPolicy(request: ProjectionPolicyRequest): ProjectionPolicyReport {
  const report = resolveProjectionPolicy(request);
  projectionReport = report;
  if (activeCamera) {
    applyProjectionPolicy(activeCamera, report.config);
  }
  return report;
}

/** One-line description of the active projection, for the debug overlay. */
export function getProjectionPolicyDescription(): string {
  return describeProjection(resolveProjectionReport());
}

/**
 * The resolved policy. `Renderer.ts` reads `logarithmicDepthBuffer` from this
 * at WebGLRenderer construction time — it is a construction flag, so the
 * renderer cannot infer it later.
 */
export function getProjectionPolicyConfig(): ProjectionPolicyConfig {
  return resolveProjectionReport().config;
}

export function initCamera(): THREE.PerspectiveCamera {
  setCameraProvider(() => activeCamera);
  const projection = resolveProjectionReport().config;
  perspectiveCamera = new THREE.PerspectiveCamera(
    projection.fovDegrees,
    window.innerWidth / window.innerHeight,
    projection.nearMetres,
    projection.farMetres,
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
  const projection = resolveProjectionReport().config;
  // `const` was missing here before Phase 0: `ortho` was an undeclared
  // identifier. ES modules are always strict mode, so this was not a silent
  // global — `createOrthographicCamera()` threw a ReferenceError, and with it
  // `switchToOrthographicCamera()`, i.e. every switch into the orthographic
  // editor camera. It survived because the dev bundler runs with
  // `transpileOnly: true` and never type-checked.
  const ortho = new THREE.OrthographicCamera(
    -halfWidth,
    halfWidth,
    halfHeight,
    -halfHeight,
    projection.nearMetres,
    projection.farMetres,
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
    const projection = resolveProjectionReport().config;
    perspectiveCamera = new THREE.PerspectiveCamera(
      projection.fovDegrees,
      window.innerWidth / window.innerHeight,
      projection.nearMetres,
      projection.farMetres,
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
    getEngineLogger().warn('Camera', 'CameraStateAdapter not initialized');
    return;
  }
  const applied = cameraAdapter.applySnapshot({
    position: { x, y, z },
  }, getCameraAuthority());
  if (!applied) {
    getEngineLogger().warn('Camera', 'Camera position update was blocked by authority gating');
  }
}

export function setCameraLookAt(x: number, y: number, z: number): void {
  if (!activeCamera) return;
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter) {
    getEngineLogger().warn('Camera', 'CameraStateAdapter not initialized');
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
    getEngineLogger().warn('Camera', 'Camera look-at update was blocked by authority gating');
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

/**
 * Phase 0 / B4 leak fix: release every camera reference held by this module.
 *
 * `Camera.ts` kept three module-level `THREE.Camera` references that were
 * never cleared, so a level teardown followed by a new level boot handed the
 * previous level's cameras back out of `getCamera()`. Idempotent by
 * construction — every field is assigned, never conditionally skipped.
 */
export function disposeCamera(): void {
  activeCamera = null;
  perspectiveCamera = null;
  orthographicCamera = null;
  cameraMode = 'PERSPECTIVE';
  projectionReport = null;
}
