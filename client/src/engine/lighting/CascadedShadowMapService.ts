/**
 * CascadedShadowMapService — Cascaded Shadow Maps (CSM) with 3 splits
 * (Near, Mid, Far) and shadow texel snapping.
 *
 * PURPOSE
 * -------
 * A single shadow map for a directional light is either too coarse up close
 * (jagged edges on nearby geometry) or too wasteful far away (the whole world
 * gets the same resolution). CSM splits the camera frustum into 3 depth bands
 * and renders a dedicated shadow map per band, so near geometry gets high
 * resolution and far geometry gets adequate coverage without paying for it.
 *
 * SHADOW TEXEL SNAPPING
 * ---------------------
 * The #1 cause of shadow shimmer/flicker is the shadow camera's orthographic
 * box moving by sub-texel amounts each frame as the camera moves. The shadow
 * map is then sampled at slightly different texels, and the shadow edge crawls.
 * The fix: snap the shadow camera's position and orthographic extents to whole
 * shadow texels, so the box only moves in discrete texel steps. The shadow edge
 * then stays pinned to the same texel across frames and the flicker disappears.
 *
 * CASCADE SPLITS
 * --------------
 * Splits are computed from the camera's near/far planes and FOV using a
 * practical scheme: logarithmic + linear blend (lambda in [0,1]). The split
 * distances are recomputed each frame from the live frustum so a FOV change or
 * near/far adjustment is reflected immediately.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getScene } from '@engine/2-systems/render/Scene';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** The three cascade bands. */
export type CascadeBand = 'near' | 'mid' | 'far';

/** One cascade's shadow camera and its frustum split range. */
interface Cascade {
  camera: THREE.OrthographicCamera;
  light: THREE.DirectionalLight;
  near: number;
  far: number;
  /** Split distance from the main camera (world units). */
  split: number;
  /** Shadow map size for this cascade. */
  mapSize: number;
}

/** Configuration for the CSM service. */
export interface CascadedShadowMapConfig {
  /** Shadow map resolution per cascade. Default 1024. */
  readonly mapSize?: number;
  /** Lambda for log/linear split blending (0 = linear, 1 = logarithmic). Default 0.9. */
  readonly lambda?: number;
  /** Near plane offset for the first cascade. Default 0.1. */
  readonly nearPlane?: number;
  /** Far plane for the last cascade. Default 200. */
  readonly farPlane?: number;
  /** Shadow bias. Default -0.0005. */
  readonly bias?: number;
  /** Shadow map darkness. Default 0.7. */
  readonly darkness?: number;
}

/**
 * CascadedShadowMapService — owns 3 directional shadow cameras and updates
 * their matrices each frame with texel snapping.
 *
 * The service wraps the engine's global directional light and configures its
 * shadow cameras. Call `update()` once per frame from the render/update
 * channel, after the camera transform is final.
 */
export class CascadedShadowMapService {
  private readonly config: Required<CascadedShadowMapConfig>;
  private readonly cascades: Cascade[] = [];
  private readonly mainCamera: THREE.Camera | null;
  private readonly scene: THREE.Scene | null;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly manager: GPUResourceManager | null;

  /** Scratch vectors, reused every frame. */
  private readonly frustumCorners = new Array<THREE.Vector3>(8);
  private readonly lightView = new THREE.Matrix4();
  private readonly center = new THREE.Vector3();
  private readonly lightDir = new THREE.Vector3();

  private disposed = false;
  private enabled = true;

  constructor(
    config: CascadedShadowMapConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const camera = getCamera();
    const scene = getScene();
    const renderer = getRenderer();

    this.config = {
      mapSize: config.mapSize ?? 1024,
      lambda: config.lambda ?? 0.9,
      nearPlane: config.nearPlane ?? 0.1,
      farPlane: config.farPlane ?? 200,
      bias: config.bias ?? -0.0005,
      darkness: config.darkness ?? 0.7,
    };
    this.mainCamera = camera ?? null;
    this.scene = scene ?? null;
    this.renderer = renderer ?? null;
    this.manager = manager ?? null;

    for (let i = 0; i < 8; i++) {
      this.frustumCorners[i] = new THREE.Vector3();
    }

    this.buildCascades();
    this.applyToRenderer();
  }

  /** Build the 3 cascade shadow cameras and lights. */
  private buildCascades(): void {
    const mapSize = this.config.mapSize;

    for (let i = 0; i < 3; i++) {
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
      camera.name = `csm_cascade_${i}`;
      camera.frustumCulled = false;

      const light = new THREE.DirectionalLight(0xffffff, 1);
      light.name = `csm_light_${i}`;
      light.castShadow = true;
      light.shadow.mapSize.set(mapSize, mapSize);
      light.shadow.bias = this.config.bias;

      const band: CascadeBand = i === 0 ? 'near' : i === 1 ? 'mid' : 'far';
      this.cascades.push({
        camera,
        light,
        near: 0,
        far: 0,
        split: 0,
        mapSize,
      });

      if (this.scene) this.scene.add(light);
    }
  }

  /** Apply CSM settings to the renderer. */
  private applyToRenderer(): void {
    if (!this.renderer) return;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }

  /**
   * Compute cascade split distances from the camera frustum.
   * Uses a log-linear blend controlled by `lambda`.
   */
  private computeSplits(): number[] {
    const cam = this.mainCamera;
    if (!cam) return [0, 0];

    const near = this.config.nearPlane;
    const far = this.config.farPlane;
    const lambda = this.config.lambda;

    const splits: number[] = [];
    for (let i = 1; i < 3; i++) {
      const fi = i / 3;
      const logSplit = near * Math.pow(far / near, fi);
      const linSplit = near + (far - near) * fi;
      const split = logSplit * lambda + linSplit * (1 - lambda);
      splits.push(split);
    }
    return splits;
  }

  /**
   * Extract the 8 frustum corners of the main camera in world space, between
   * `start` and `end` depth.
   */
  private getFrustumCorners(
    cam: THREE.Camera,
    start: number,
    end: number,
    out: THREE.Vector3[],
  ): void {
    const invViewProj = new THREE.Matrix4()
      .copy(cam.projectionMatrix)
      .multiply(cam.matrixWorldInverse)
      .invert();

    const points = [
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], // near
      [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], // far
    ];

    const camNear = (cam as THREE.PerspectiveCamera).near ?? 0.1;
    const camFar = (cam as THREE.PerspectiveCamera).far ?? 1000;

    const nearCorners = points.slice(0, 4).map((p) =>
      new THREE.Vector3(p[0], p[1], -1).applyMatrix4(invViewProj),
    );
    const farCorners = points.slice(4, 8).map((p) =>
      new THREE.Vector3(p[0], p[1], 1).applyMatrix4(invViewProj),
    );

    const tStart = (start - camNear) / (camFar - camNear);
    const tEnd = (end - camNear) / (camFar - camNear);

    for (let i = 0; i < 4; i++) {
      out[i].copy(nearCorners[i]).lerp(farCorners[i], tStart);
      out[i + 4].copy(nearCorners[i]).lerp(farCorners[i], tEnd);
    }
  }

  /**
   * Compute an orthographic box that bounds the given world-space corners as
   * seen from the light's direction.
   */
  private computeLightOrthoBox(
    corners: THREE.Vector3[],
    lightDir: THREE.Vector3,
  ): { left: number; right: number; top: number; bottom: number; near: number; far: number } {
    const lightPos = this.lightDir.copy(lightDir).negate().multiplyScalar(100);
    const lightTarget = new THREE.Vector3(0, 0, 0);
    const lightUp = new THREE.Vector3(0, 1, 0);
    if (Math.abs(lightDir.dot(lightUp)) > 0.99) {
      lightUp.set(0, 0, 1);
    }
    this.lightView.lookAt(lightPos, lightTarget, lightUp);

    // Transform corners into light view space.
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
    let zNear = Infinity, zFar = -Infinity;

    for (const c of corners) {
      const t = c.clone().applyMatrix4(this.lightView);
      left = Math.min(left, t.x);
      right = Math.max(right, t.x);
      bottom = Math.min(bottom, t.y);
      top = Math.max(top, t.y);
      zNear = Math.min(zNear, t.z);
      zFar = Math.max(zFar, t.z);
    }

    return { left, right, top, bottom, near: zNear, far: zFar };
  }

  /**
   * Snap an orthographic box to whole shadow texels so the shadow camera only
   * moves in discrete texel steps. This eliminates shadow shimmer.
   */
  private snapToTexels(
    box: { left: number; right: number; top: number; bottom: number; near: number; far: number },
    mapSize: number,
  ): { left: number; right: number; top: number; bottom: number; near: number; far: number } {
    const width = box.right - box.left;
    const height = box.top - box.bottom;
    const texelSizeX = width / mapSize;
    const texelSizeY = height / mapSize;

    return {
      left: Math.floor(box.left / texelSizeX) * texelSizeX,
      right: Math.ceil(box.right / texelSizeX) * texelSizeX,
      top: Math.ceil(box.top / texelSizeY) * texelSizeY,
      bottom: Math.floor(box.bottom / texelSizeY) * texelSizeY,
      near: box.near,
      far: box.far,
    };
  }

  /**
   * Update all cascade cameras for the current frame. Call once per frame
   * from the render/update channel, after the camera transform is final.
   */
  /** Enable/disable CSM at runtime. */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.renderer) {
      this.renderer.shadowMap.enabled = enabled;
    }
  }

  /** Whether CSM is active. */
  get isActive(): boolean {
    return !this.disposed && this.enabled;
  }

  update(): void {
    if (this.disposed || !this.enabled) return;
    const cam = this.mainCamera;
    if (!cam) return;

    cam.updateMatrixWorld();
    (cam as THREE.PerspectiveCamera).updateProjectionMatrix();

    const splits = this.computeSplits();
    const near = this.config.nearPlane;
    const far = this.config.farPlane;

    // Light direction from the engine's directional light.
    const engineLight = this.getEngineDirectionalLight();
    this.lightDir.copy(engineLight
      ? new THREE.Vector3(0, 1, 0).applyQuaternion(engineLight.quaternion).negate()
      : new THREE.Vector3(-0.5, -1, -0.5).normalize());

    // Cascade ranges: [near, split0], [split0, split1], [split1, far].
    const ranges: [number, number][] = [
      [near, splits[0]],
      [splits[0], splits[1]],
      [splits[1], far],
    ];

    for (let i = 0; i < 3; i++) {
      const cascade = this.cascades[i];
      const [cNear, cFar] = ranges[i];
      cascade.near = cNear;
      cascade.far = cFar;
      cascade.split = cFar;

      // Get frustum corners for this cascade's depth range.
      this.getFrustumCorners(cam, cNear, cFar, this.frustumCorners);

      // Compute the light-space orthographic box.
      const box = this.computeLightOrthoBox(this.frustumCorners, this.lightDir);

      // Snap to texels to eliminate shimmer.
      const snapped = this.snapToTexels(box, cascade.mapSize);

      // Apply to the shadow camera.
      const shadowCam = cascade.camera;
      shadowCam.left = snapped.left;
      shadowCam.right = snapped.right;
      shadowCam.top = snapped.top;
      shadowCam.bottom = snapped.bottom;
      shadowCam.near = Math.max(0.1, snapped.near);
      shadowCam.far = snapped.far;
      shadowCam.updateProjectionMatrix();

      // Position the shadow camera at the light's view of the box center.
      this.center.set(
        (snapped.left + snapped.right) / 2,
        (snapped.top + snapped.bottom) / 2,
        (snapped.near + snapped.far) / 2,
      );
      const centerView = this.center.clone().applyMatrix4(this.lightView.invert());

      // Position the cascade light.
      const light = cascade.light;
      light.position.copy(centerView).add(this.lightDir.clone().negate().multiplyScalar(50));
      light.target.position.copy(centerView);
      light.target.updateMatrixWorld();

      // Update the shadow camera matrix to match the light.
      shadowCam.position.copy(light.position);
      shadowCam.lookAt(centerView);
      shadowCam.updateMatrixWorld();

      // Update the shadow frustum on the light's shadow object.
      const shadow = light.shadow;
      shadow.camera.near = shadowCam.near;
      shadow.camera.far = shadowCam.far;
      shadow.camera.left = shadowCam.left;
      shadow.camera.right = shadowCam.right;
      shadow.camera.top = shadowCam.top;
      shadow.camera.bottom = shadowCam.bottom;
      shadow.camera.updateProjectionMatrix();
    }
  }

  /** Get the engine's main directional light, if any. */
  private getEngineDirectionalLight(): THREE.DirectionalLight | null {
    const scene = this.scene;
    if (!scene) return null;
    let found: THREE.DirectionalLight | null = null;
    scene.traverse((object) => {
      if (object instanceof THREE.DirectionalLight && object.name === 'environment_directional') {
        found = object;
      }
    });
    return found;
  }

  /** Dispose all cascade resources. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const cascade of this.cascades) {
      if (cascade.light.parent) cascade.light.parent.remove(cascade.light);
      cascade.light.dispose();
    }
    this.cascades.length = 0;
  }

  /** How many cascades are active. */
  get cascadeCount(): number {
    return this.cascades.length;
  }
}
