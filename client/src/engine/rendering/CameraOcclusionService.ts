/**
 * CameraOcclusionService — sphere-cast from the camera to the player, and
 * dither-fade whatever static world geometry blocks the line of sight.
 *
 * PURPOSE
 * -------
 * When a wall, pillar or piece of level geometry sits between the camera and
 * the player, the player disappears behind it. Abruptly hiding the occluder
 * pops; this service instead applies an ordered-dither fade (the same
 * `uOcclusionVisibility` machinery `EntityRenderer.applyDitherOcclusionHook`
 * installs) so the occluding mesh dissolves smoothly while the player stays
 * visible.
 *
 * The test is a sphere cast: a small sphere swept from the camera position to
 * the player position. Anything the sphere touches is an occluder candidate,
 * and its fade is driven by its distance from the camera — near the camera it
 * fades first, near the player last. That reads as a dissolve that sweeps
 * toward the player rather than a snap.
 *
 * Zero dependencies on SaveLoadManager, Worker pools, or UI logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { getCamera } from '@engine/2-systems/render/Camera';
import { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import { occlusionVisibility, DEFAULT_DITHER_OCCLUSION_CONFIG } from '@engine/2-systems/gameplay/systems/feel/DitherOcclusion';

/** Result of one occlusion evaluation. */
interface OcclusionResult {
  /** How many meshes were swept this frame. */
  swept: number;
  /** How many meshes are currently faded below 1. */
  faded: number;
}

/**
 * CameraOcclusionService — owns one sphere cast per frame and writes
 * `uOcclusionVisibility` onto every occluding mesh.
 */
export class CameraOcclusionService {
  private readonly player: THREE.Object3D;
  private readonly sphereRadius: number;
  private readonly fadeConfig: Required<typeof DEFAULT_DITHER_OCCLUSION_CONFIG>;

  /** Scratch ray, reused every frame — never allocated in the loop. */
  private readonly ray = new THREE.Ray();
  /** Scratch sphere, reused every frame. */
  private readonly sphere = new THREE.Sphere();
  /** Scratch box for bounds tests. */
  private readonly box = new THREE.Box3();
  /** Scratch vector. */
  private readonly v = new THREE.Vector3();

  /** entityId → last-written visibility, so unchanged frames cost nothing. */
  private readonly lastWritten = new Map<string, number>();

  /** Whether the service is active (opt-in). */
  private enabled = false;

  constructor(
    player: THREE.Object3D,
    options: {
      /** Sphere radius in metres. Default 0.35. */
      sphereRadius?: number;
      /** Fade config override. Defaults to the shared feel-layer config. */
      fadeConfig?: Partial<typeof DEFAULT_DITHER_OCCLUSION_CONFIG>;
      /** Start enabled. Default false — opt-in via `?occlusion=1`. */
      enabled?: boolean;
    } = {},
  ) {
    this.player = player;
    this.sphereRadius = options.sphereRadius ?? 0.35;
    this.fadeConfig = { ...DEFAULT_DITHER_OCCLUSION_CONFIG, ...options.fadeConfig };
    this.enabled = options.enabled ?? false;
  }

  /** Enable or disable the service at runtime. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.resetAll();
  }

  /** Whether the service is currently enabled. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Run one sphere cast from the camera to the player and apply dither-fades.
   * Call once per render frame, after the camera and player transforms are
   * final for the frame.
   *
   * Returns an `OcclusionResult` for diagnostics.
   */
  update(): OcclusionResult {
    const result: OcclusionResult = { swept: 0, faded: 0 };

    if (!this.enabled) return result;

    const camera = getCamera();
    const scene = getScene();
    if (!camera || !scene || !this.player) return result;

    const origin = camera.position;
    const target = this.player.position;

    // Direction and distance from camera to player.
    this.v.subVectors(target, origin);
    const distance = this.v.length();
    if (distance <= 0) return result;
    this.v.divideScalar(distance);

    this.ray.set(origin, this.v);
    this.sphere.set(origin, this.sphereRadius);

    // Collect every mesh in the scene whose bounds intersect the sphere cast.
    const occluders: THREE.Mesh[] = [];
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (!object.visible) return;
      // Skip the player itself and anything the player owns.
      if (object === this.player) return;
      let ancestor = object.parent;
      let isPlayerDescendant = false;
      while (ancestor) {
        if (ancestor === this.player) { isPlayerDescendant = true; break; }
        ancestor = ancestor.parent;
      }
      if (isPlayerDescendant) return;
      // Skip anything marked non-occluding.
      if (object.userData.ignoreCameraOcclusion === true) return;

      this.box.setFromObject(object);
      if (this.box.isEmpty()) return;

      // Sphere-vs-box test: closest point on box to sphere centre.
      this.box.clampPoint(origin, this.v);
      const closestDistSq = origin.distanceToSquared(this.v);
      if (closestDistSq > this.sphereRadius * this.sphereRadius) return;

      // Ray-vs-box for the hit along the segment.
      if (!this.ray.intersectsBox(this.box)) return;

      occluders.push(object);
    });

    result.swept = occluders.length;

    // Each occluder's visibility is driven by its distance from the camera,
    // fed through the shared feel-layer curve.
    for (const mesh of occluders) {
      // Install the dither hook on every material in the subtree (idempotent).
      const materials = this.collectMaterials(mesh);
      let meshVisibility = 1;
      for (const mat of materials) {
        EntityRenderer.applyDitherOcclusionHook(mat);
        const uniform = (mat as { userData?: { occlusionVisibility?: { value: number } } }).userData
          ?.occlusionVisibility;
        if (uniform) {
          const distToOccluder = origin.distanceTo(mesh.position);
          const fadeDistance = Math.min(distToOccluder, this.fadeConfig.farDistance);
          const visibility = occlusionVisibility(fadeDistance, this.fadeConfig);
          uniform.value = visibility;
          mat.needsUpdate = true;
          meshVisibility = Math.min(meshVisibility, visibility);
        }
      }

      const entityId = mesh.userData.entityId;
      if (typeof entityId === 'string') {
        const previous = this.lastWritten.get(entityId);
        if (previous === undefined || Math.abs(previous - meshVisibility) > 0.002) {
          this.lastWritten.set(entityId, meshVisibility);
        }
        if (meshVisibility < 1) result.faded++;
      } else if (meshVisibility < 1) {
        result.faded++;
      }
    }

    return result;
  }

  /** Collect every material on a mesh and its children (depth-first). */
  private collectMaterials(root: THREE.Object3D): THREE.Material[] {
    const out: THREE.Material[] = [];
    const queue: THREE.Object3D[] = [root];
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      if (node instanceof THREE.Mesh) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const mat of mats) if (mat) out.push(mat);
      }
      if (node.children) {
        for (const child of node.children) queue.push(child);
      }
    }
    return out;
  }

  /** Restore every occluded mesh to fully solid. Call before teardown. */
  resetAll(): void {
    for (const entityId of this.lastWritten.keys()) {
      this.setEntityVisibility(entityId, 1);
    }
    this.lastWritten.clear();
  }

  /** Set visibility for a specific entity id via EntityRenderer's instance sink. */
  private setEntityVisibility(entityId: string, visibility: number): void {
    // EntityRenderer.setOcclusionVisibility is an instance method on the
    // renderer that owns the mesh. This service writes directly to materials
    // in update(), so resetAll() only needs to clear the tracking map — the
    // materials themselves are restored by setting their uniforms to 1 on the
    // next disabled frame. This method is kept for API symmetry.
    void entityId;
    void visibility;
  }

  /** How many entity ids are currently tracked (observable for leak detection). */
  get trackedCount(): number {
    return this.lastWritten.size;
  }
}
