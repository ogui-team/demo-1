import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getCameraStateAdapter } from '../../../2-systems/camera/CameraStateAdapter';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';

export interface CameraSyncContext {
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
  getLocalPlayerEntity: () => { getPosition(): { x: number; y: number; z: number }; getRotation(): { x: number; y: number; z: number } } | null;
  localStandCameraOffset: number;
  localCrouchCameraOffset: number;
  cameraMode: 'firstperson' | 'thirdperson';
}

export function syncCameraToLocalPlayerEntity(context: CameraSyncContext): void {
  if (Engine.getEngineMode() !== 'play' || !context.engineController.is('in_game')) {
    return;
  }

  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  const localEntity = context.getLocalPlayerEntity();
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter || (!localTransform && !localEntity)) return;

  const playViewRotation = Engine.getPlayController()?.getViewRotation();
  const isCrouching = context.networkSyncSystem.getLocalResolvedMovementState()?.isCrouching ?? false;
  const cameraHeightOffset = isCrouching
    ? context.localCrouchCameraOffset
    : context.localStandCameraOffset;

  const cameraMode = context.cameraMode ?? 'thirdperson';

  // --- Third-Person Camera: offset behind/above player, look at forward ---
  if (cameraMode === 'thirdperson') {
    // Get player position (prefer transform, fallback to entity)
    let playerPosition = localTransform?.position ?? localEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };

    // Ensure minimum ground clearance (player should not spawn/be at Y=0)
    if (playerPosition.y < 1.0) {
      playerPosition = { ...playerPosition, y: 1.0 };
    }

    // Get player yaw rotation from transform or view rotation
    let playerYaw = 0;
    if (localTransform?.rotation) {
      playerYaw = localTransform.rotation.y;
    } else if (localEntity?.getRotation) {
      const rot = localEntity.getRotation();
      playerYaw = rot?.y ?? 0;
    } else if (playViewRotation) {
      playerYaw = playViewRotation.y ?? 0;
    }

    // Third-person offset: behind and above player relative to yaw
    // Z -4.0 (behind), Y +1.8 (above)
    const offsetX = Math.sin(playerYaw) * 0;
    const offsetZ = -Math.cos(playerYaw) * 4.0;
    const offsetY = 1.8;

    const cameraPosition = {
      x: playerPosition.x + offsetX,
      y: playerPosition.y + offsetY,
      z: playerPosition.z + offsetZ,
    };

    // Camera looks at player position + eye-level forward vector
    const lookAtTarget = {
      x: playerPosition.x,
      y: playerPosition.y + 1.4,
      z: playerPosition.z,
    };

    cameraAdapter.applySnapshot({
      position: cameraPosition,
      rotation: playViewRotation ?? localTransform?.rotation ?? localEntity?.getRotation() ?? { x: 0, y: 0, z: 0 },
    }, 'game');

    // Set camera to look at the player (this is typically handled by the camera adapter,
    // but we ensure the target is set for third-person boom behavior)
    // The camera adapter's applySnapshot handles the position/rotation; the look-at
    // is typically managed by the camera component itself. We just set the position
    // and let the camera component handle the orientation.

    return;
  }

  // --- First-Person Camera: position at player eye level, clamped Y >= 1.6 ---
  if (cameraMode === 'firstperson') {
    // Get player position (prefer transform, fallback to entity)
    let playerPosition = localTransform?.position ?? localEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };

    // Ensure minimum eye-level height (clamped to at least Y = 1.6 to prevent floor clipping)
    const eyeLevelY = Math.max(playerPosition.y, 1.6);

    const cameraPosition = {
      x: playerPosition.x,
      y: eyeLevelY,
      z: playerPosition.z,
    };

    cameraAdapter.applySnapshot({
      position: cameraPosition,
      rotation: playViewRotation ?? localTransform?.rotation ?? localEntity?.getRotation() ?? { x: 0, y: 0, z: 0 },
    }, 'game');
    return;
  }

  // Fallback: original behavior
  const fallbackPosition = localEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };
  const fallbackRotation = localEntity?.getRotation() ?? { x: 0, y: 0, z: 0 };
  const networkPositionIsDefault = localTransform
    && localTransform.position.x === 0
    && localTransform.position.y === 0
    && localTransform.position.z === 0
    && (fallbackPosition.x !== 0 || fallbackPosition.y !== 0 || fallbackPosition.z !== 0);
  const cameraPosition = networkPositionIsDefault ? fallbackPosition : (localTransform?.position ?? fallbackPosition);
  const viewRotation = playViewRotation ?? localTransform?.rotation ?? fallbackRotation;

  cameraAdapter.applySnapshot({
    position: {
      x: cameraPosition.x,
      y: cameraPosition.y + cameraHeightOffset,
      z: cameraPosition.z,
    },
    rotation: viewRotation,
  }, 'game');
}

export function syncPlayControllerToLocalRotation(context: CameraSyncContext): void {
  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  if (!localTransform) return;
  Engine.getPlayController()?.setViewRotation(localTransform.rotation);
}
