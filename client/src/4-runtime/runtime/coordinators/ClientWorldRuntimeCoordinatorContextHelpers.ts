import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/InventorySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/WeaponSystem';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/AdaptiveRuntimeLayer';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { StateManager } from '../../../0-foundation/foundation/state/StateManager';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/PathfindingSystem';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/DummyEnemySystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/SpawnSystem';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { DebugActionContext } from './ClientWorldRuntimeCoordinatorDebugActions';
import type { PlayerRuntimeStateContext } from './ClientWorldRuntimeCoordinatorPlayerRuntime';

interface KernelBridgeAdapter {
  getPlayerHandle(playerId: string): number | null;
  syncPlayerVitals(playerId: string, vitals: { hp?: number; maxHp?: number }): boolean;
  bindEntityMesh(entityId: string, handle: number, mesh: any): void;
  getMeshBindingTable(): { hasMeshForHandle(handle: number): boolean };
}

export interface PlayerRuntimeStateContextParams {
  mpClientConnected: boolean;
  mpClientPlayerId: string | null;
  localFreeplayPlayerId: string;
  getActiveRuntimePlayerId: () => string | null;
  gameHUD: HUDSystem;
  inventorySystem: InventorySystem;
  weaponSystem: WeaponSystem;
  gasBridge: GASBridge;
  engineGameModes: GameModeSystem;
  abilitySystem: AbilitySystem;
  adaptiveRuntime: AdaptiveRuntimeLayer;
  gameModeManager: GameModeManager;
  stateManager: StateManager;
  healthSystem: HealthSystem;
  kernelBridge: KernelBridgeAdapter | null;
}

export function createPlayerRuntimeStateContext(
  params: PlayerRuntimeStateContextParams,
): PlayerRuntimeStateContext {
  return {
    mpClientConnected: params.mpClientConnected,
    mpClientPlayerId: params.mpClientPlayerId,
    localFreeplayPlayerId: params.localFreeplayPlayerId,
    getActiveRuntimePlayerId: params.getActiveRuntimePlayerId,
    gameHUD: params.gameHUD,
    inventorySystem: params.inventorySystem,
    weaponSystem: params.weaponSystem,
    gasBridge: params.gasBridge,
    engineGameModes: params.engineGameModes,
    abilitySystem: params.abilitySystem,
    adaptiveRuntime: params.adaptiveRuntime,
    gameModeManager: params.gameModeManager,
    stateManager: params.stateManager,
    healthSystem: params.healthSystem,
    kernelBridge: params.kernelBridge,
  };
}

export interface DebugActionContextParams {
  getLocalPlayerEntity: () => any;
  getActiveRuntimePlayerId: () => string | null;
  abilitySystem: AbilitySystem;
  pathfindingSystem: PathfindingSystem;
  dummyEnemySystem: DummyEnemySystem;
  spawnSystem: SpawnSystem;
  networkSyncSystem: NetworkSyncSystem;
  updateDebugStatus: (message: string) => void;
  grantPlayerFireball: (playerId: string) => void;
  getCurrentDebugWeaponEntityId: () => string | null;
}

export function createDebugActionContext(
  params: DebugActionContextParams,
): DebugActionContext {
  return {
    getLocalPlayerEntity: params.getLocalPlayerEntity,
    getActiveRuntimePlayerId: params.getActiveRuntimePlayerId,
    abilitySystem: params.abilitySystem,
    pathfindingSystem: params.pathfindingSystem,
    dummyEnemySystem: params.dummyEnemySystem,
    spawnSystem: params.spawnSystem,
    networkSyncSystem: params.networkSyncSystem,
    updateDebugStatus: params.updateDebugStatus,
    grantPlayerFireball: params.grantPlayerFireball,
    getCurrentDebugWeaponEntityId: params.getCurrentDebugWeaponEntityId,
  };
}
