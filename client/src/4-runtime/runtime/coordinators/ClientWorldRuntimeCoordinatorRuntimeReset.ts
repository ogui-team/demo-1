import * as Engine from '../../../0-foundation/foundation/Engine';
import { setSystemHealthTransitioning } from '@engine/1-kernel/core/SystemHealthCorridor';
import type { LocalPlayerBootstrapCoordinator } from '../../../2-systems/gameplay/game/LocalPlayerBootstrapCoordinator';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/DummyEnemySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/WeaponSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/InventorySystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/PrefabSystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/SpawnSystem';
import type { VFXMaker } from '../../../2-systems/gameplay/systems/VFXMaker';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { GlobalWorldLightManager } from '../GlobalWorldLightManager';

export interface GameBusPublish {
  emit(event: string, payload: unknown): void;
}

export interface RuntimeResetContext {
  stopInputSending: () => void;
  localPlayerBootstrapCoordinator: LocalPlayerBootstrapCoordinator;
  playerModelSystem: {
    setLocalPlayerId(playerId: string): void;
    bindLocalPlayerEntity(entity: any): void;
    setLocalAvatarVisible(visible: boolean): void;
    clearAll(): void;
  };
  globalWorldLightManager: GlobalWorldLightManager;
  setPendingPlayLightingFallbackRequired: (value: boolean) => void;
  clearActiveLevel: () => void;
  vfxMaker: VFXMaker;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  cleanupGeneratedMapArtifacts: (reason: string) => void;
  characterActorSystem: CharacterActorSystem;
  abilitySystem: AbilitySystem;
  dummyEnemySystem: DummyEnemySystem;
  weaponSystem: WeaponSystem;
  inventorySystem: InventorySystem;
  healthSystem: HealthSystem;
  gameModeManager: GameModeManager;
  prefabSystem: PrefabSystem;
  networkSyncSystem: NetworkSyncSystem;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  spawnSystem: SpawnSystem;
  setCorridor2DTestSceneBootstrapped: (value: boolean) => void;
  gameBus: GameBusPublish;
}

export interface EditorTransitionRuntimeResetContext {
  stopInputSending: () => void;
  localPlayerBootstrapCoordinator: LocalPlayerBootstrapCoordinator;
  playerModelSystem: {
    setLocalPlayerId(playerId: string): void;
    bindLocalPlayerEntity(entity: any): void;
    setLocalAvatarVisible(visible: boolean): void;
    clearAll(): void;
  };
  globalWorldLightManager: GlobalWorldLightManager;
  setPendingPlayLightingFallbackRequired: (value: boolean) => void;
  cleanupGeneratedMapArtifacts: (reason: string) => void;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  networkSyncSystem: NetworkSyncSystem;
  gameBus: GameBusPublish;
}

export type RuntimeCleanupContext = RuntimeResetContext | EditorTransitionRuntimeResetContext;

export function hardResetRuntimeStateHelper(context: RuntimeResetContext, reason: string): void {
  setSystemHealthTransitioning(true);
  Engine.getToolbarSystem()?.disable();
  Engine.getToolbarSystem()?.clearPhysGunSlot?.();
  Engine.getPhysGunSystem()?.deactivate();
  Engine.getPhysGunSystem()?.disable();
  Engine.getInventoryGridUI()?.disable();
  Engine.getEditorToolCoordinator()?.reset('hard_reset');
  context.gameBus.emit('ENGINE_RESET', { reason: `hard_reset:${reason}` });

  try {
    context.stopInputSending();
    context.localPlayerBootstrapCoordinator.reset();
    context.playerModelSystem.setLocalPlayerId('');
    context.playerModelSystem.bindLocalPlayerEntity(null);
    context.globalWorldLightManager.clearFallbackLights();
    context.setPendingPlayLightingFallbackRequired(false);
    context.clearActiveLevel();
    context.vfxMaker.clear();
    context.worldObjectAuthorityService.clear();
    context.cleanupGeneratedMapArtifacts(`hard_reset:${reason}`);
    context.playerModelSystem.clearAll();
    context.characterActorSystem.clearRuntimeState();
    context.abilitySystem.clearRuntimeState();
    context.dummyEnemySystem.clearAll();
    context.weaponSystem.clearAll();
    context.inventorySystem.clearAll();
    context.healthSystem.clearAll();
    Engine.getGasEffectSystem()?.clearAll();
    Engine.getGasItemSystem()?.clearAll();
    Engine.getGasAttributeStore()?.clearAll();
    context.gameModeManager.resetSessionState(reason);
    Engine.getPlayController()?.reset();
    Engine.getPlayController()?.bind(null);
    Engine.setRuntimePlayerId(null);
    Engine.getEntityManager()?.clear();
    context.prefabSystem.rebuildFromEntityManager();
    context.networkSyncSystem.resetRuntimeState();
    context.collisionAuthoritySystem.clearDynamicColliders();
    context.spawnSystem.clearSpawnPoints();
    context.setCorridor2DTestSceneBootstrapped(false);
    context.gameBus.emit('RUNTIME_RESET', {});
  } finally {
    setSystemHealthTransitioning(false);
  }
}

export function cleanupEditorTransitionRuntimeStateHelper(context: RuntimeCleanupContext): void {
  context.stopInputSending();
  context.cleanupGeneratedMapArtifacts('editor_transition');
  context.collisionAuthoritySystem.clearDynamicColliders();
  context.collisionAuthoritySystem.clearStaticLayout('editor_transition');
  context.localPlayerBootstrapCoordinator.reset();
  context.globalWorldLightManager.clearFallbackLights();
  context.setPendingPlayLightingFallbackRequired(false);
  context.playerModelSystem.setLocalAvatarVisible(false);
  context.playerModelSystem.setLocalPlayerId('');
  context.playerModelSystem.bindLocalPlayerEntity(null);
  context.playerModelSystem.clearAll();
  Engine.getPlayController()?.bind(null);
  Engine.getPlayController()?.reset();
  Engine.setRuntimePlayerId(null);
  context.networkSyncSystem.resetRuntimeState();
  context.gameBus.emit('RUNTIME_RESET', {});
}
