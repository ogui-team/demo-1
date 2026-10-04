import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { Entity } from '../../../1-kernel/core/Entity';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { LocalPlayerAuthorityCoordinator } from '../../../2-systems/gameplay/game/LocalPlayerAuthorityCoordinator';
import {
  LocalPlayerBootstrapCoordinator,
  type LocalPlayerBootstrapCoordinatorConfig,
  type AuthoritativeSnapshotSummaryPayload,
} from '../../../2-systems/gameplay/game/LocalPlayerBootstrapCoordinator';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { Camera2DSystem } from '../../../2-systems/gameplay/systems/2d/Camera2DSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import {
  bindDebugFireballHotkey as bindDebugFireballHotkeyHelper,
  bindDebugBootHotkey as bindDebugBootHotkeyHelper,
  bindHordeStartHotkey as bindHordeStartHotkeyHelper,
} from './ClientWorldRuntimeCoordinatorDebugHotkeys';
import {
  logSpawnDiagnostic,
  warnSpawnDiagnostic,
} from './ClientWorldRuntimeCoordinatorSpawnDiagnostics';

interface KernelBridgeAdapter {
  getPlayerHandle(playerId: string): number | null;
  syncPlayerVitals(playerId: string, vitals: { hp?: number; maxHp?: number }): boolean;
  bindEntityMesh(entityId: string, handle: number, mesh: THREE.Mesh): void;
  getMeshBindingTable(): { hasMeshForHandle(handle: number): boolean };
}

interface LocalPlayerAuthorityCoordinatorContext {
  getExistingLocalPlayerEntity: () => Entity | null;
  spawnSystem: SpawnSystem;
  networkSyncSystem: NetworkSyncSystem;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  mpClient: MultiplayerClient;
  camera2DSystem: Camera2DSystem;
  playerModelSystem: PlayerModelSystem;
  kernelBridge: KernelBridgeAdapter | null;
  resolveEntityMesh: (entityId: string) => THREE.Mesh | null;
  setLocalPlayerDebugVisualVisible: (visible: boolean, reason: string) => void;
  spawnDiagnosticLogTimes: Map<string, number>;
}

interface LocalPlayerBootstrapCoordinatorContext {
  authorityCoordinator: LocalPlayerAuthorityCoordinator;
  mpClient: MultiplayerClient;
  networkSyncSystem: NetworkSyncSystem;
  engineController: { is(state: string): boolean };
  getActiveRuntimePlayerId: () => string | null;
  getLocalPlayerEntity: () => Entity | null;
  getLocalBindingStatus: LocalPlayerBootstrapCoordinatorConfig['getLocalBindingStatus'];
  getLocalTransform: LocalPlayerBootstrapCoordinatorConfig['getLocalTransform'];
  getLastLocalSnapshotTick: () => number | null;
  getLastAppliedSnapshotTick: () => number | null;
  resetPlayController: () => void;
  stopInputSending: () => void;
  logDiagnostic: (message: string, details?: Record<string, unknown>) => void;
  emitActualized: LocalPlayerBootstrapCoordinatorConfig['emitActualized'];
}

interface RuntimeDisposersContext {
  mpClient: MultiplayerClient;
  getLastPrefabRecoveryRequestAt: () => number;
  setLastPrefabRecoveryRequestAt: (value: number) => void;
  spawnDiagnosticLogTimes: Map<string, number>;
  engineController: { is(state: string): boolean };
  runDebugBootSequence: () => void;
  tryStartHordeEncounter: () => boolean;
  networkSyncSystem: NetworkSyncSystem;
  getLocalPlayerEntity: () => Entity | null;
  getActiveRuntimePlayerId: () => string | null;
  abilitySystem: AbilitySystem;
  onHordeModeStarted: () => void;
  onHordeModeEnded: () => void;
}

export function createLocalPlayerAuthorityCoordinator(
  context: LocalPlayerAuthorityCoordinatorContext,
): LocalPlayerAuthorityCoordinator {
  // TELL THE SPAWN SYSTEM WHERE A PLAYER BELONGS, ONCE, AT CONSTRUCTION.
  //
  // The local player is spawned below with no position at all, and `SpawnSystem`
  // responded to that by falling back to the world origin — which on Aurelia is
  // the geometric centre of the map, inside the Crownspire keep, at a constant
  // `y: 1` that knows nothing about the courtyard floor. Both symptoms arrived
  // together and read as one bug: "spawned in the castle, underground".
  //
  // Passing a position directly was not available — this coordinator does not
  // know the spawn zone, and importing the shared-contracts zone table here would
  // make the world builder a dependency of the runtime coordinator. The resolver
  // is the seam: the spawn system asks, and whoever knows the world answers.
  context.spawnSystem.setPlayerSpawnResolver(() => {
    const spawn = Engine.getAureliaSpawnResolver?.();
    return spawn === null || spawn === undefined ? null : { ...spawn };
  });

  return new LocalPlayerAuthorityCoordinator({
    getLocalPlayerEntity: context.getExistingLocalPlayerEntity,
    createLocalPlayerEntity: (playerId, color) => {
      const existing = context.getExistingLocalPlayerEntity();
      if (existing) {
        return existing;
      }
      const entity = context.spawnSystem.spawnPlayer(playerId, 'player_v1', {
        localControlled: true,
        networkEntityId: playerId,
      });
      if (!entity.hasComponent('render')) {
        Engine.createLocalPlayerEntity(color);
        return context.getExistingLocalPlayerEntity();
      }
      Engine.getEntityRenderer()?.syncEntity(entity);
      return entity;
    },
    networkSyncSystem: context.networkSyncSystem,
    collisionAuthority: context.collisionAuthoritySystem,
    sendMovementCommand: (command) => context.mpClient.sendMovementCommand(command),
    bindPlayController: (entityId) => Engine.getPlayController()?.bind(entityId),
    emitForceRebind: ({ playerId, entityId, cause }) => {
      gameBus.emit('FORCE_REBIND_INPUT', { playerId, entityId, cause });
    },
    setCameraFollowEntity: (entityId) => context.camera2DSystem.setFollowEntity(entityId),
    bindLocalPlayerModel: (playerId, entity) => {
      context.playerModelSystem.setLocalPlayerId(playerId);
      context.playerModelSystem.bindLocalPlayerEntity(entity);
    },
    setLocalPlayerDebugVisualVisible: context.setLocalPlayerDebugVisualVisible,
    resolveKernelHandleByPlayerId: (playerId) => context.kernelBridge?.getPlayerHandle(playerId) ?? null,
    ensureMeshBindingForHandle: (entityId, handle) => {
      const mesh = context.resolveEntityMesh(entityId);
      if (!mesh || !context.kernelBridge) {
        return false;
      }
      context.kernelBridge.bindEntityMesh(entityId, handle, mesh);
      return true;
    },
    hasMeshBindingForHandle: (handle) => context.kernelBridge?.getMeshBindingTable().hasMeshForHandle(handle) ?? false,
    canEnableInputForPlayer: (playerId) => {
      const localHandle = context.kernelBridge?.getPlayerHandle(playerId);
      if (localHandle == null) {
        return false;
      }
      return context.kernelBridge?.getMeshBindingTable().hasMeshForHandle(localHandle) ?? false;
    },
    onEntityCreated: (localPlayerEntity) => {
      if (typeof logSpawnDiagnostic === 'function') {
        logSpawnDiagnostic({ spawnDiagnosticLogTimes: context.spawnDiagnosticLogTimes }, 'ENTITY CREATED', {
          source: 'local_player_placeholder',
          entityId: localPlayerEntity.id,
          entityType: localPlayerEntity.type,
        });
      } else {
        console.log('[SpawnDiagnostics] ENTITY CREATED', {
          source: 'local_player_placeholder',
          entityId: localPlayerEntity.id,
          entityType: localPlayerEntity.type,
        });
      }
    },
  });
}

export function createLocalPlayerBootstrapCoordinator(
  context: LocalPlayerBootstrapCoordinatorContext,
): LocalPlayerBootstrapCoordinator {
  return new LocalPlayerBootstrapCoordinator({
    authorityCoordinator: context.authorityCoordinator,
    getMultiplayerState: () => ({
      connected: context.mpClient.connected,
      playerId: context.mpClient.playerId,
      lastSnapshot: context.mpClient.getLastAuthoritativeSnapshot() as AuthoritativeSnapshotSummaryPayload | null,
    }),
    getActiveRuntimePlayerId: context.getActiveRuntimePlayerId,
    getLocalPlayerEntity: context.getLocalPlayerEntity,
    getLocalBindingStatus: context.getLocalBindingStatus,
    getLocalTransform: context.getLocalTransform,
    getLastLocalSnapshotTick: context.getLastLocalSnapshotTick,
    getLastAppliedSnapshotTick: context.getLastAppliedSnapshotTick,
    resetPlayController: context.resetPlayController,
    stopInputSending: context.stopInputSending,
    logDiagnostic: context.logDiagnostic,
    emitActualized: context.emitActualized,
  });
}

export function createClientWorldRuntimeCoordinatorRuntimeDisposers(
  context: RuntimeDisposersContext,
): Array<() => void> {
  const disposers: Array<() => void> = [];

  disposers.push(gameBus.on('STALE_SNAPSHOT_ENTITY_DROPPED', ({ netId, entityType, timestamp }) => {
    if (!context.mpClient.connected) {
      return;
    }

    const now = Engine.time.now();
    if (now - context.getLastPrefabRecoveryRequestAt() < 750) {
      return;
    }

    context.setLastPrefabRecoveryRequestAt(now);
    if (typeof warnSpawnDiagnostic === 'function') {
      warnSpawnDiagnostic({ spawnDiagnosticLogTimes: context.spawnDiagnosticLogTimes }, 'RECOVERY REQUEST QUEUED', {
        source: 'stale_snapshot_entity_dropped',
        netId,
        entityType,
        droppedAt: timestamp,
        requestedAt: now,
      });
    } else {
      console.warn('[SpawnDiagnostics] RECOVERY REQUEST QUEUED', {
        source: 'stale_snapshot_entity_dropped',
        netId,
        entityType,
        droppedAt: timestamp,
        requestedAt: now,
      });
    }
    context.mpClient.requestFullSync();
  }));

  disposers.push(bindDebugFireballHotkeyHelper({
    getLocalPlayerEntity: context.getLocalPlayerEntity,
    getActiveRuntimePlayerId: context.getActiveRuntimePlayerId,
    abilitySystem: context.abilitySystem,
    runDebugBootSequence: context.runDebugBootSequence,
    tryStartHordeEncounter: context.tryStartHordeEncounter,
    engineController: context.engineController,
    networkSyncSystem: context.networkSyncSystem,
  }));

  disposers.push(bindDebugBootHotkeyHelper({
    getLocalPlayerEntity: context.getLocalPlayerEntity,
    getActiveRuntimePlayerId: context.getActiveRuntimePlayerId,
    abilitySystem: context.abilitySystem,
    runDebugBootSequence: context.runDebugBootSequence,
    tryStartHordeEncounter: context.tryStartHordeEncounter,
    engineController: context.engineController,
    networkSyncSystem: context.networkSyncSystem,
  }));

  disposers.push(bindHordeStartHotkeyHelper({
    getLocalPlayerEntity: context.getLocalPlayerEntity,
    getActiveRuntimePlayerId: context.getActiveRuntimePlayerId,
    abilitySystem: context.abilitySystem,
    runDebugBootSequence: context.runDebugBootSequence,
    tryStartHordeEncounter: context.tryStartHordeEncounter,
    engineController: context.engineController,
    networkSyncSystem: context.networkSyncSystem,
  }));

  disposers.push(gameBus.on('gameModeStarted', (payload: any) => {
    if (payload?.modeName === 'horde') {
      context.onHordeModeStarted();
    }
  }));

  disposers.push(gameBus.on('gameModeEnded', (payload: any) => {
    if (payload?.modeName === 'horde') {
      context.onHordeModeEnded();
    }
  }));

  return disposers;
}
