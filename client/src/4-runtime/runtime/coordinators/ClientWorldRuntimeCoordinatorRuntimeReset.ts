import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { LocalPlayerBootstrapCoordinator } from '../../../2-systems/gameplay/game/LocalPlayerBootstrapCoordinator';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { VFXMaker } from '../../../2-systems/gameplay/systems/rendering/VFXMaker';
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
  vfxMaker?: Pick<VFXMaker, 'clear'>;
  gameBus: GameBusPublish;
}

export type RuntimeCleanupContext = RuntimeResetContext | EditorTransitionRuntimeResetContext;

/**
 * @param options.preserveWorld the caller has ALREADY built and mounted the
 *   world it is about to spawn into. The world-teardown steps below
 *   (`clearActiveLevel`, generated-map cleanup, spawn-point clear) would tear
 *   that world out of the scene — correct for a host/join started from the
 *   MENU, where no world exists yet, and fatal for a launch that connects
 *   AFTER its build. Everything that is NOT the world (player, entities,
 *   input, network, inventory) is still reset: a launch that preserves the
 *   world still needs a clean player to spawn into it. The caller that owns
 *   the world says so; this function does not infer it from engine state.
 */
export function hardResetRuntimeStateHelper(
  context: RuntimeResetContext,
  reason: string,
  options?: { preserveWorld?: boolean },
): void {
  const preserveWorld = options?.preserveWorld === true;
  context.stopInputSending();
  context.localPlayerBootstrapCoordinator.reset();
  context.playerModelSystem.setLocalPlayerId('');
  context.playerModelSystem.bindLocalPlayerEntity(null);
  context.globalWorldLightManager.clearFallbackLights();
  context.setPendingPlayLightingFallbackRequired(false);
  if (!preserveWorld) {
    context.clearActiveLevel();
    context.cleanupGeneratedMapArtifacts(`hard_reset:${reason}`);
    context.spawnSystem.clearSpawnPoints();
  }
  context.vfxMaker.clear();
  // VFXSystem owns a SECOND emitter pool (its own VFXMaker instance). Reset
  // used to clear only the bootstrap pool above, so emitters created through
  // VFXSystem survived every reset and stacked across editor cycles. Both
  // pools are pumped every frame (RuntimeAuxiliaryAssembly.updateVfx); both
  // are cleared here.
  Engine.getSystemRegistry?.()?.getSystem<{ clear?: () => void }>('vfxSystem')?.clear?.();
  context.worldObjectAuthorityService.clear();
  context.playerModelSystem.clearAll();
  context.characterActorSystem.clearRuntimeState();
  context.abilitySystem.clearRuntimeState();
  context.dummyEnemySystem.clearAll();
  context.weaponSystem.clearAll();
  context.inventorySystem.clearAll();
  context.healthSystem.clearAll();
  Engine.getSystemRegistry?.()?.getSystem<{ clear?: () => void }>('physicsSystem')?.clear?.();
  Engine.getSystemRegistry?.()?.getSystem<{ stopAll?: () => void }>('audioSystem')?.stopAll?.();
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
  context.setCorridor2DTestSceneBootstrapped(false);
  context.gameBus.emit('RUNTIME_RESET', {});
}

export function cleanupEditorTransitionRuntimeStateHelper(context: RuntimeCleanupContext): void {
  context.stopInputSending();
  context.cleanupGeneratedMapArtifacts('editor_transition');
  context.vfxMaker?.clear();
  Engine.getSystemRegistry?.()?.getSystem<{ clear?: () => void }>('physicsSystem')?.clear?.();
  Engine.getSystemRegistry?.()?.getSystem<{ stopAll?: () => void }>('audioSystem')?.stopAll?.();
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
