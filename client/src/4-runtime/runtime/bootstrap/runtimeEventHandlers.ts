import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { ReplaySystem } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import { readFrontierItemMetadata } from '../../../2-systems/gameplay/systems/frontier/FrontierLootContract';
import { resolveCombatWeaponKey } from '../../../2-systems/gameplay/systems/combat/WeaponContracts';
import type { RuntimeOverlayCoordinator } from '../coordinators/RuntimeOverlayCoordinator';

/**
 * Grid item id → combat definition key.
 *
 * The alias table and the id vocabulary live in the shared contracts, next to
 * `WEAPON_PRESETS` itself, so the toolbar and this bridge can never disagree
 * about which item maps to which weapon.
 */
function resolveEquippedCombatItemId(itemId: string | undefined): string | null {
  return resolveCombatWeaponKey(itemId);
}

export interface BootstrapRuntimeEventHandlersOptions {
  worldRuntime: ClientWorldRuntimeCoordinator;
  weaponSystem: WeaponSystem;
  stateManager: {
    get: (key: string) => unknown;
    set: (key: string, value: unknown) => void;
  };
  networkSyncSystem: unknown;
  mpClient: MultiplayerClient;
  gameModeManager: GameModeManager;
  replaySystem: ReplaySystem;
  debugManager: unknown;
  runtimeOverlayCoordinator: RuntimeOverlayCoordinator;
  gasBridge: {
    onPickup: (playerId: string, itemId: string, quantity: number) => void;
  };
}

/**
 * Bootstrap all runtime event listeners (gameBus, mpClient, gameModeManager)
 */
export function bootstrapRuntimeEventHandlers(options: BootstrapRuntimeEventHandlersOptions): void {
  const {
    worldRuntime,
    weaponSystem,
    stateManager,
    networkSyncSystem,
    mpClient,
    gameModeManager,
    replaySystem,
    debugManager,
    runtimeOverlayCoordinator,
    gasBridge,
  } = options;

  // ────────────────────────────────────────────────────────────────────
  // GAS/Inventory Event Listeners
  // ────────────────────────────────────────────────────────────────────

  gameBus.on('itemPicked', ({ itemId, quantity }) => {
    const playerId = worldRuntime.getActiveRuntimePlayerId() ?? worldRuntime.getLocalFreeplayPlayerId();
    if (!playerId) return;
    if (itemId === 'debug_fireball') {
      worldRuntime.grantFireball(playerId);
      gasBridge.onPickup(playerId, itemId, quantity);
      worldRuntime.syncHealthChannelsFromGAS(playerId);
      return;
    }
    gasBridge.onPickup(playerId, itemId, quantity);
    worldRuntime.syncHealthChannelsFromGAS(playerId);
  });

  // ────────────────────────────────────────────────────────────────────
  // Player Initialization Contract
  // ────────────────────────────────────────────────────────────────────
  // INVENTORY_READY fires after InventoryGridManager.init() fully resolves.
  // Bridge the equipped weapon and mark the 'inventory' phase on EntityManager
  // so NetworkSyncSystem can open its commandSink gate once all four phases
  // are confirmed (via the subsequent PLAYER_INIT_COMPLETE event).

  gameBus.on('INVENTORY_READY', ({ playerId, equippedWeapon, equippedArmor, items }) => {
    // Register EVERY grid weapon as a combat instance and carry its plus level
    // across.
    //
    // The grid inventory has been instance-based all along, and the combat
    // layer was not, so this handler is where the two identities finally meet.
    // It is also the ONLY place `GridItem.metadata` (which is where the smith
    // stores enhancementLevel) reaches the shot that consumes it — a bag item
    // that was upgraded to +7 used to shoot with flat base damage.
    let equippedInstanceId: string | null = null;

    for (const item of items ?? []) {
      const instanceId = (item as { instanceId?: unknown })?.instanceId;
      if (typeof instanceId !== 'string' || !instanceId) continue;
      const itemId = (item as { itemId?: unknown }).itemId;
      const combatId = resolveEquippedCombatItemId(typeof itemId === 'string' ? itemId : undefined);
      if (!combatId) continue;
      if (!weaponSystem.registerInstance(playerId, instanceId, combatId)) continue;

      const metadata = readFrontierItemMetadata((item as { metadata?: unknown }).metadata);
      if (metadata) {
        weaponSystem.setEnhancement(playerId, instanceId, metadata.enhancementLevel, metadata.isCorrupted);
      }
      if (instanceId === equippedWeapon) equippedInstanceId = instanceId;
    }

    if (equippedInstanceId) {
      weaponSystem.equipInstance(playerId, equippedInstanceId);
    }

    stateManager.set(`player.${playerId}.inventory`, { items, equippedWeapon, equippedArmor });
    Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'inventory');
  });

  // PLAYER_INIT_COMPLETE fires from EntityManager once all required phases
  // have been marked. Open the NetworkSyncSystem commandSink gate so input
  // commands can flow to the server.
  const openInitGate = (playerId: string): void => {
    const activePlayerId = worldRuntime.getActiveRuntimePlayerId();
    if (playerId === activePlayerId) {
      (networkSyncSystem as any).setPlayerInitReady(true);
    }
  };
  gameBus.on('PLAYER_INIT_COMPLETE', ({ playerId }) => openInitGate(playerId));
  // Ordering catch-up: the player may complete all init phases BEFORE this
  // handler is registered (actualization marks phases during gameplay bootstrap,
  // runtime event handlers attach later in sequence). In that case the emit
  // already happened and no listener existed — re-check readiness at
  // registration time so the gate opens idempotently.
  {
    const activePlayerId = worldRuntime.getActiveRuntimePlayerId();
    if (activePlayerId && Engine.getEntityManager()?.isPlayerReady(activePlayerId)) {
      openInitGate(activePlayerId);
    }
  }

  // ────────────────────────────────────────────────────────────────────
  // Game Mode Events
  // ────────────────────────────────────────────────────────────────────

  gameBus.on('gameModeStarted', ({ modeName }) => {
    if (!mpClient.connected) return;
    mpClient.sendLobbyAction('GAME_MODE_SET', { mode: modeName });
  });

  // ────────────────────────────────────────────────────────────────────
  // Multiplayer Client Events
  // ────────────────────────────────────────────────────────────────────

  mpClient.on('authoritative_snapshot', (payload: any) => {
    replaySystem.recordEvent('authoritative_snapshot', { entityCount: payload.entities.length });
  });

  // ────────────────────────────────────────────────────────────────────
  // Game Mode Manager Events
  // ────────────────────────────────────────────────────────────────────

  gameModeManager.on('round_start', () => {
    (debugManager as any).refreshUI?.();
  });

  gameModeManager.on('score_update', () => {
    (debugManager as any).refreshUI?.();
  });

  // ────────────────────────────────────────────────────────────────────
  // Page Lifecycle
  // ────────────────────────────────────────────────────────────────────

  window.addEventListener('beforeunload', () => {
    gameModeManager.destroy();
    runtimeOverlayCoordinator.destroy();
  });
}

/**
 * Bootstrap debug test entities if enabled via URL query parameter
 */
export function bootstrapDebugTestEntitiesIfEnabled(): void {
  const enableBootstrapTestEntities = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('debugBootstrapPrimitives') === '1';

  if (!enableBootstrapTestEntities) {
    return;
  }

  void import('../../diagnostics/debug/bootstrapTestEntities')
    .then(({ bootstrapTestEntities }) => {
      bootstrapTestEntities();
    })
    .catch((error) => {
      console.warn('[App] Failed to bootstrap test entities', error);
    });
}
