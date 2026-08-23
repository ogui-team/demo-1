import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { getCameraStateAdapter } from '../../../2-systems/camera/CameraStateAdapter';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';

const CAMERA_SYNC_RECONCILE_PATHS = new Set(['engine.appState', 'mode']);

export interface CameraSyncContext {
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
  localStandCameraOffset: number;
  localCrouchCameraOffset: number;
}

export interface CameraSyncReconciliationContext extends CameraSyncContext {
  isLocalPlayerActualized: () => boolean;
  requestRestoreLocalGameplay?: (reason: string) => void;
  syncPlayControllerToLocalRotation: () => void;
  syncCameraToLocalPlayerEntity: () => void;
}

interface StateMutationPayload {
  path?: string;
  paths?: string[];
}

function getStateMutationPaths(payload: StateMutationPayload): string[] {
  const paths = typeof payload.path === 'string' ? [payload.path] : [];
  for (const path of payload.paths ?? []) {
    if (typeof path === 'string') {
      paths.push(path);
    }
  }
  return paths;
}

export function isGameplayCameraSyncReady(context: CameraSyncContext): boolean {
  return Engine.getEngineMode() === 'play' && context.engineController.is('in_game');
}

export function shouldReconcileGameplayCamera(payload: StateMutationPayload): boolean {
  return getStateMutationPaths(payload).some((path) => CAMERA_SYNC_RECONCILE_PATHS.has(path));
}

export function createCameraSyncReconciler(context: CameraSyncReconciliationContext): () => void {
  let pendingReconcile = context.isLocalPlayerActualized();

  const attemptReconcile = (reason: string): void => {
    if (!pendingReconcile) {
      return;
    }
    if (!context.isLocalPlayerActualized()) {
      pendingReconcile = false;
      return;
    }
    if (!isGameplayCameraSyncReady(context)) {
      return;
    }

    pendingReconcile = false;
    context.requestRestoreLocalGameplay?.(`camera-sync-reconcile:${reason}`);
    context.syncPlayControllerToLocalRotation();
    context.syncCameraToLocalPlayerEntity();
  };

  const disposeActualizedListener = gameBus.on('LOCAL_PLAYER_ACTUALIZED', () => {
    pendingReconcile = true;
    attemptReconcile('local-player-actualized');
  });
  const disposeStateMutationListener = gameBus.on('stateMutation', (payload) => {
    if (!shouldReconcileGameplayCamera(payload)) {
      return;
    }
    attemptReconcile('state-commit');
  });

  attemptReconcile('initial');

  return () => {
    disposeActualizedListener();
    disposeStateMutationListener();
  };
}

export function syncCameraToLocalPlayerEntity(context: CameraSyncContext): void {
  if (!isGameplayCameraSyncReady(context)) {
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

  const snapshot = {
    position: {
      x: localTransform.position.x,
      y: localTransform.position.y + cameraHeightOffset,
      z: localTransform.position.z,
    },
    rotation: viewRotation,
  };

  const applied = cameraAdapter.applySnapshot(snapshot, 'game');
  if (applied) {
    return;
  }

  // Recover from stale camera authority (for example lingering menu authority).
  const engineController = Engine.getEngineController?.();
  engineController?.setCameraAuthority?.('game');
  cameraAdapter.applySnapshot(snapshot, 'game');
}

export function syncPlayControllerToLocalRotation(context: CameraSyncContext): void {
  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  if (!localTransform) return;
  Engine.getPlayController()?.setViewRotation(localTransform.rotation);
}
