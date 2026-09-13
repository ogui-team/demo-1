import * as THREE from 'three';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { createAudioListenerComponent } from '../../../2-systems/gameplay/game/components/AudioListenerComponent';
import { createInteractableComponent } from '../../../2-systems/gameplay/systems/components/InteractableComponent';

export interface DebugActionContext {
  getLocalPlayerEntity: () => Entity | null;
  getActiveRuntimePlayerId: () => string | null;
  abilitySystem: AbilitySystem;
  pathfindingSystem: PathfindingSystem;
  dummyEnemySystem: DummyEnemySystem;
  spawnSystem: SpawnSystem;
  networkSyncSystem: NetworkSyncSystem;
  updateDebugStatus: (message: string) => void;
  grantPlayerFireball: (playerId: string) => void;
  getCurrentDebugWeaponEntityId: () => string | null;
  setCurrentDebugWeaponEntityId: (id: string | null) => void;
}

export function ensureLocalPlayerAudioListener(context: DebugActionContext): void {
  const entity = context.getLocalPlayerEntity();
  if (!entity) {
    context.updateDebugStatus('No local player entity to attach audio listener.');
    return;
  }

  if (!entity.hasComponent('audioListener')) {
    entity.addComponent({
      name: 'audioListener',
      data: createAudioListenerComponent(),
    });
    context.updateDebugStatus('Audio listener attached to local player.');
  }
}

export function equipDebugFireball(context: DebugActionContext): void {
  const playerId = context.getActiveRuntimePlayerId();
  if (!playerId) {
    context.updateDebugStatus('No active runtime player available.');
    return;
  }

  context.grantPlayerFireball(playerId);
  context.updateDebugStatus('Fireball equipped. Press F to cast.');
}

export function dropDebugFireball(context: DebugActionContext): void {
  const playerId = context.getActiveRuntimePlayerId();
  if (!playerId) {
    context.updateDebugStatus('No active runtime player available.');
    return;
  }

  const currentWeaponId = context.getCurrentDebugWeaponEntityId();
  if (currentWeaponId) {
    Engine.getEntityManager()?.destroyEntity(currentWeaponId);
  }

  context.abilitySystem.removeConditionTag(playerId, 'HasFireball');
  context.updateDebugStatus('Fireball dropped.');
}

export function runDebugBootSequence(context: DebugActionContext): void {
  const playerEntity = context.getLocalPlayerEntity();
  const playerId = context.getActiveRuntimePlayerId();
  if (!playerEntity || !playerId) {
    context.updateDebugStatus('Debug boot failed: local player is not ready.');
    return;
  }

  ensureLocalPlayerAudioListener(context);
  context.grantPlayerFireball(playerId);
  context.pathfindingSystem.rebuildNavMesh();

  const playerPosition = playerEntity.getPosition();
  const spawnOrigin = findDebugDummySpawnOrigin(playerPosition, 2.75);

  context.dummyEnemySystem.setIdleBobActive(false);
  const maskSpacing = 2.75;
  const handles = [
    context.spawnSystem.spawnEnemy({
      enemyType: 'flyingMask',
      position: { x: spawnOrigin.x, y: spawnOrigin.y + 1.2, z: spawnOrigin.z },
    }),
    context.spawnSystem.spawnEnemy({
      enemyType: 'flyingMask',
      position: { x: spawnOrigin.x + maskSpacing, y: spawnOrigin.y + 1.2, z: spawnOrigin.z },
    }),
    context.spawnSystem.spawnEnemy({
      enemyType: 'flyingMask',
      position: { x: spawnOrigin.x, y: spawnOrigin.y + 1.2, z: spawnOrigin.z + maskSpacing },
    }),
  ].filter((handle): handle is NonNullable<typeof handle> => handle !== null);

  context.updateDebugStatus(`Debug boot ready: Fireball granted, ${handles.length} masks spawned. Press F to cast. Press L again to respawn them.`);
}

export function findDebugDummySpawnOrigin(
  playerPosition: { x: number; y: number; z: number },
  spacing: number,
): { x: number; y: number; z: number } {
  const candidateOffsets = [
    { x: 8, z: 0 },
    { x: -8, z: 0 },
    { x: 0, z: 8 },
    { x: 0, z: -8 },
    { x: 8, z: 8 },
    { x: -8, z: 8 },
    { x: 8, z: -8 },
    { x: -8, z: -8 },
    { x: 12, z: 0 },
    { x: 0, z: 12 },
  ];

  const candidateSteps = [
    { x: 0, z: 0 },
    { x: spacing, z: 0 },
    { x: 0, z: spacing },
  ];

  for (const offset of candidateOffsets) {
    const origin = {
      x: playerPosition.x + offset.x,
      y: Math.max(1, playerPosition.y),
      z: playerPosition.z + offset.z,
    };

    const allWalkable = candidateSteps.every((step) =>
      true,
    );

    if (allWalkable) {
      return origin;
    }
  }

  return {
    x: playerPosition.x + 8,
    y: Math.max(1, playerPosition.y),
    z: playerPosition.z,
  };
}

export function spawnDebugFireballWeapon(context: DebugActionContext): string | null {
  const localPlayerEntity = context.getLocalPlayerEntity();
  if (!localPlayerEntity) {
    context.updateDebugStatus('Local player entity is not ready.');
    return null;
  }

  const camera = Engine.getEngineCamera();
  const direction = new THREE.Vector3();
  if (camera) {
    camera.getWorldDirection(direction);
  } else {
    direction.set(0, 0, -1);
  }

  const playerPos = localPlayerEntity.getPosition();
  const spawnPos = {
    x: playerPos.x + direction.x * 1.5,
    y: playerPos.y + 1.2,
    z: playerPos.z + direction.z * 1.5,
  };

  const entity = Engine.getEntityManager()?.createEntity('DebugFireballWeapon', {
    position: spawnPos,
    rotation: { x: 0, y: 0, z: 0 },
  });
  if (!entity) {
    context.updateDebugStatus('Failed to spawn Fireball Weapon entity.');
    return null;
  }

  entity.addComponent({
    name: 'render',
    data: {
      meshType: 'sphere',
      color: 0xff8800,
      emissive: 0xff4400,
      emissiveIntensity: 2.0,
      flatShading: true,
      geometry: { radius: 0.24, segments: 12 },
    },
  });
  entity.addComponent({
    name: 'interactable',
    data: createInteractableComponent({
      interactionType: 'item',
      pickupable: true,
      highlightable: true,
      itemId: 'debug_fireball',
      prompt: 'Fireball Tome',
      quantity: 1,
      highlightColor: 0xff8800,
    }),
  });

  Engine.getEntityRenderer()?.syncEntity(entity);

  const currentId = context.getCurrentDebugWeaponEntityId();
  if (currentId) {
    Engine.getEntityManager()?.destroyEntity(currentId);
  }

  context.updateDebugStatus(`Spawned fireball weapon: ${entity.id}`);
  return entity.id;
}
