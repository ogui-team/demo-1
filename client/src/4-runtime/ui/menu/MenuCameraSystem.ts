/**
 * menu/MenuCameraSystem.ts
 *
 * Three.js camera/scene manipulation for the main menu.
 * Handles camera motion, menu stage creation, and resource tracking.
 */

import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';

export interface TrackedResources {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<THREE.Texture>;
}

export class MenuCameraSystem {
  createMenuStage(): THREE.Group {
    if (this.menuStage) {
      return this.menuStage;
    }

    const stage = new THREE.Group();
    stage.name = 'main-menu-stage';

    const geometry = new THREE.PlaneGeometry(20, 12);
    const material = new THREE.MeshBasicMaterial({
      color: 0x16213e,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    const backdrop = new THREE.Mesh(geometry, material);
    backdrop.position.set(0, 2, -4);
    stage.add(backdrop);
    this.trackGeometry(geometry);
    this.trackMaterial(material);
    this.menuStage = stage;
    return stage;
  }

  getMenuStage(): THREE.Group | null {
    return this.menuStage;
  }
  private cameraStart = new THREE.Vector3(0, 2, 5);
  private cameraEnd = new THREE.Vector3(0, 1.5, 3);
  private cameraDuration = 600;
  private cameraAnimating = false;
  private cameraStartTime = 0;
  private menuStage: THREE.Group | null = null;

  private resources: TrackedResources = {
    geometries: new Set(),
    materials: new Set(),
    textures: new Set(),
  };

  // ─── Camera motion ──────────────────────────────────────────────────

  findMenuPlayerPosition(): THREE.Vector3 | null {
    const camera = Engine.getEngineCamera();
    if (!camera) return null;
    const dir = new THREE.Vector3(0, 0, -1);
    dir.applyQuaternion(camera.quaternion);
    const origin = camera.position.clone();
    const raycaster = new THREE.Raycaster(origin, dir);
    const scene = Engine.getEngineScene();
    if (!scene) return origin.clone().add(dir.multiplyScalar(3));
    const hits = raycaster.intersectObjects(scene.children, true);
    if (hits.length > 0 && hits[0].distance > 0.5) {
      const hitPoint = hits[0].point;
      return new THREE.Vector3(hitPoint.x, origin.y, hitPoint.z);
    }
    return origin.clone().add(dir.multiplyScalar(3));
  }

  startMenuCameraMotion(): void {
    const camera = Engine.getEngineCamera();
    if (!camera) return;
    this.cameraStart.copy(camera.position);
    this.cameraEnd.set(0, 1.5, 3);
    this.cameraAnimating = true;
    this.cameraStartTime = performance.now();
  }

  stopMenuCameraMotion(): void {
    this.cameraAnimating = false;
    
    // Yield camera authority and rebuild spatial grid to unblock horde simulation
    // after menu preview mode ends
    Engine.getSpatialGridSystem()?.rebuild();
    console.debug('[MenuCameraSystem] Camera motion stopped and spatial grid rebuilt');
  }

  updateCamera(): void {
    if (!this.cameraAnimating) return;
    const camera = Engine.getEngineCamera();
    if (!camera) return;
    const elapsed = performance.now() - this.cameraStartTime;
    const t = Math.min(elapsed / this.cameraDuration, 1);
    const ease = 1 - Math.pow(1 - t, 3);
    camera.position.lerpVectors(this.cameraStart, this.cameraEnd, ease);
    camera.lookAt(0, 1, 0);
    if (t >= 1) this.cameraAnimating = false;
  }

  // ─── Menu stage ─────────────────────────────────────────────────────



  // ─── Shader warmup ──────────────────────────────────────────────────

  /**
   * Force offscreen shader compilation for all menu materials.
   * Call after createMenuStage() and before the first render to
   * eliminate the frame-drop caused by lazy WebGL shader compilation.
   */
  warmupShaderPipeline(): void {
    const renderer = Engine.getEngineRenderer();
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    if (renderer && scene && camera && this.menuStage) {
      renderer.compile(scene, camera);
    }
  }

  // ─── Resource tracking ──────────────────────────────────────────────

  trackGeometry(geo: THREE.BufferGeometry): void {
    this.resources.geometries.add(geo);
  }

  trackMaterial(mat: THREE.Material): void {
    this.resources.materials.add(mat);
  }

  trackTexture(tex: THREE.Texture): void {
    this.resources.textures.add(tex);
  }

  disposeTrackedResources(): void {
    for (const geo of this.resources.geometries) geo.dispose();
    for (const mat of this.resources.materials) mat.dispose();
    for (const tex of this.resources.textures) tex.dispose();
    this.resources.geometries.clear();
    this.resources.materials.clear();
    this.resources.textures.clear();
  }

  isAnimating(): boolean {
    return this.cameraAnimating;
  }
}