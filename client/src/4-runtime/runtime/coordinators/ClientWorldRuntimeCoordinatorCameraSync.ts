import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { getCameraStateAdapter } from '../../../2-systems/camera/CameraStateAdapter';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';

export interface CameraSyncContext {
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
  localStandCameraOffset: number;
  localCrouchCameraOffset: number;
}

export function syncCameraToLocalPlayerEntity(context: CameraSyncContext): void {
  if (Engine.getEngineMode() !== 'play' || !context.engineController.is('in_game')) {
    return;
  }

  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter || !localTransform) return;

  const playViewRotation = Engine.getPlayController()?.getViewRotation();
  const viewRotation = playViewRotation ?? localTransform.rotation;
  const isCrouching = context.networkSyncSystem.getLocalResolvedMovementState()?.isCrouching ?? false;
  const cameraHeightOffset = isCrouching
    ? context.localCrouchCameraOffset
    : context.localStandCameraOffset;

  cameraAdapter.applySnapshot({
    position: {
      x: localTransform.position.x,
      y: localTransform.position.y + cameraHeightOffset,
      z: localTransform.position.z,
    },
    rotation: viewRotation,
  }, 'game');
}

export function syncPlayControllerToLocalRotation(context: CameraSyncContext): void {
  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  if (!localTransform) return;
  Engine.getPlayController()?.setViewRotation(localTransform.rotation);
}
