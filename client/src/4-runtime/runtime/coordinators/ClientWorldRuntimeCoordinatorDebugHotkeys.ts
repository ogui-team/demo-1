import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';

export interface DebugHotkeyContext {
  getLocalPlayerEntity: () => Entity | null;
  getActiveRuntimePlayerId: () => string | null;
  abilitySystem: AbilitySystem;
  runDebugBootSequence: () => void;
  tryStartHordeEncounter: () => boolean;
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
}

export function bindDebugFireballHotkey(context: DebugHotkeyContext): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 'f' || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    const playerEntity = context.getLocalPlayerEntity();
    if (!playerEntity) {
      console.warn('[ClientWorldRuntimeCoordinator] F pressed but local player entity is not ready');
      return;
    }

    const playerPosition = playerEntity.getComponent('position')?.data as { x: number; y: number; z: number } | undefined;
    const camera = Engine.getEngineCamera();
    const worldOrigin = camera ? camera.getWorldPosition(new THREE.Vector3()) : null;
    const origin = worldOrigin
      ? { x: worldOrigin.x, y: worldOrigin.y, z: worldOrigin.z }
      : {
        x: playerPosition?.x ?? 0,
        y: playerPosition?.y ?? 0,
        z: playerPosition?.z ?? 0,
      };

    const direction = new THREE.Vector3();
    if (camera) {
      camera.getWorldDirection(direction);
    } else {
      direction.set(0, 0, -1);
    }

    const playerId = context.getActiveRuntimePlayerId();
    if (!playerId) {
      console.warn('[ClientWorldRuntimeCoordinator] F pressed but no active runtime player ID exists');
      return;
    }

    console.log('[ClientWorldRuntimeCoordinator] F key pressed - casting Fireball');
    context.abilitySystem.activateAbility(
      playerId,
      'ability_fireball',
      origin,
      { x: direction.x, y: direction.y, z: direction.z },
    );
    event.preventDefault();
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

export function bindDebugBootHotkey(context: DebugHotkeyContext): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 'l' || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    context.runDebugBootSequence();
    event.preventDefault();
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}

export function bindHordeStartHotkey(context: DebugHotkeyContext): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== 'z' || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (!context.engineController.is('in_game')) return;
    if (!context.tryStartHordeEncounter()) return;
    event.preventDefault();
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
