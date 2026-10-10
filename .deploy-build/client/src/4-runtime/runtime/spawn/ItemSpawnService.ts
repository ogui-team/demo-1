import * as THREE from 'three';
import type { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import type { PrefabPlacementSystem } from '../../editor/tools/PrefabPlacementSystem';

interface PhysicsRaycastAdapter {
  raycastFirst(
    origin: Vector3,
    direction: Vector3,
    options: { maxDistance: number; layerMask?: string[]; ignore?: string[] },
  ): { entityId: string; point: Vector3; normal: Vector3 } | null;
}

export interface ItemSpawnServiceConfig {
  camera: THREE.Camera;
  placementSystem: PrefabPlacementSystem;
  physicsSystem?: PhysicsRaycastAdapter | null;
  getLocalPlayerEntity?: () => Entity | null | undefined;
}

const MAX_GAMEPLAY_PLACEMENT_DISTANCE = 24;
const MAX_VALID_WORLD_COORDINATE = 1_000_000;

/**
 * Shared placement policy for the editor spawn library and the in-game M menu.
 * Catalog ownership remains with EditorMenu/PrefabSystem; this service owns the
 * distinction between cursor placement and validated gameplay-camera placement.
 */
export class ItemSpawnService {
  private readonly camera: THREE.Camera;
  private readonly placementSystem: PrefabPlacementSystem;
  private readonly physicsSystem: PhysicsRaycastAdapter | null;
  private readonly getLocalPlayerEntity: () => Entity | null | undefined;
  private readonly cameraPosition = new THREE.Vector3();
  private readonly cameraQuaternion = new THREE.Quaternion();
  private readonly forward = new THREE.Vector3();
  private readonly fallbackForward = new THREE.Vector3();

  constructor(config: ItemSpawnServiceConfig) {
    this.camera = config.camera;
    this.placementSystem = config.placementSystem;
    this.physicsSystem = config.physicsSystem ?? null;
    this.getLocalPlayerEntity = config.getLocalPlayerEntity ?? (() => null);
  }

  canSpawnPrefab(prefabId: string): boolean {
    return this.placementSystem.canResolvePrefab(prefabId);
  }

  resolveEditorScreenPosition(clientX: number, clientY: number): Vector3 | null {
    const hit = this.placementSystem.pickGroundPointFromScreen(clientX, clientY);
    if (!hit || !this.isValidWorldPosition(hit.point)) return null;
    return { ...hit.point };
  }

  resolveGameplayCameraPosition(): Vector3 {
    this.camera.getWorldPosition(this.cameraPosition);
    this.camera.getWorldQuaternion(this.cameraQuaternion);
    this.forward.set(0, 0, -1).applyQuaternion(this.cameraQuaternion).normalize();

    const hit = this.physicsSystem?.raycastFirst(
      { ...this.cameraPosition },
      { ...this.forward },
      {
        maxDistance: MAX_GAMEPLAY_PLACEMENT_DISTANCE,
        layerMask: ['environment'],
      },
    ) ?? null;

    // Only accept floors/ramps from the gameplay center ray. Looking at a wall
    // or upward into empty space must not create a sky-positioned object.
    if (hit && Math.abs(hit.normal.y) >= 0.45 && this.isValidWorldPosition(hit.point)) {
      return { ...hit.point };
    }

    const player = this.getLocalPlayerEntity();
    const playerPosition = player?.getPosition?.() ?? null;
    this.fallbackForward.set(this.forward.x, 0, this.forward.z);
    if (this.fallbackForward.lengthSq() < 0.0001) this.fallbackForward.set(0, 0, -1);
    this.fallbackForward.normalize().multiplyScalar(3);

    // Anchor the fallback to a height that is actually walkable. Using the raw
    // camera Y put objects up in the sky whenever the editor flycam was raised
    // to look at the scene from above; anchoring to the player (or the ground)
    // keeps click-placed objects reachable during play.
    const anchorY = this.resolvePlacementAnchorY(playerPosition);

    const fallback = this.sanitizePosition({
      x: (playerPosition?.x ?? this.cameraPosition.x) + this.fallbackForward.x,
      y: anchorY,
      z: (playerPosition?.z ?? this.cameraPosition.z) + this.fallbackForward.z,
    });
    return fallback ?? { x: 0, y: 0.5, z: -3 };
  }

  /**
   * Ground-level Y for cursor-based placement without a ground hit.
   *
   * Prefers the local player's feet, then the editor camera clamped to a
   * plausible band. Deliberately NOT the raw camera height: that is what made
   * click-placed objects appear far above the map and become unreachable.
   */
  private resolvePlacementAnchorY(playerPosition: { x: number; y: number; z: number } | null): number {
    if (playerPosition && Number.isFinite(playerPosition.y)) {
      return playerPosition.y;
    }

    const cameraY = this.cameraPosition.y;
    if (!Number.isFinite(cameraY)) {
      return 0.5;
    }
    // A camera far above the scene is a flycam inspection pose, not a placement
    // target; clamp it so the object still lands near the ground plane.
    const MAX_EDITOR_CAMERA_ANCHOR_Y = 40;
    return Math.min(Math.max(cameraY, -20), MAX_EDITOR_CAMERA_ANCHOR_Y);
  }

  spawnFromEditorScreen(prefabId: string, clientX: number, clientY: number): Entity | null {
    const position = this.resolveEditorScreenPosition(clientX, clientY);
    return position ? this.spawnAt(prefabId, position, 'ui') : null;
  }

  spawnFromGameplayCamera(prefabId: string): Entity | null {
    return this.spawnAt(prefabId, this.resolveGameplayCameraPosition(), 'ui');
  }

  spawnAt(prefabId: string, position: Vector3, source: 'ui' | 'system'): Entity | null {
    const safePosition = this.sanitizePosition(position);
    if (!safePosition) return null;
    try {
      return this.placementSystem.placePrefab(prefabId, { position: safePosition, source });
    } catch (error) {
      console.error('[ItemSpawnService] Prefab spawn failed; keeping placement error visible', {
        prefabId,
        position: safePosition,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  isValidWorldPosition(position: Vector3): boolean {
    return this.sanitizePosition(position) !== null;
  }

  private sanitizePosition(position: Vector3): Vector3 | null {
    if (![position.x, position.y, position.z].every((value) => Number.isFinite(value))) return null;
    if (Math.max(Math.abs(position.x), Math.abs(position.y), Math.abs(position.z)) > MAX_VALID_WORLD_COORDINATE) return null;
    return { x: position.x, y: position.y, z: position.z };
  }
}
