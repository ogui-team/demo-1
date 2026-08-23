import { gameBus } from '../../../1-kernel/core/EventBus';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { StateHydrationGuard, SCHEMA_PATHS, STATE_LOADING } from '../../../0-foundation/foundation/state/hydrateStateManager';
import type { TeardownRegistry } from '../../../1-kernel/core/TeardownRegistry';
import type { VFXSystem } from '../../../2-systems/gameplay/systems/VFXSystem';
import type { GameHUD } from '../../../2-systems/gameplay/systems/HUDSystem';

export interface EventWiringContext {
  readonly runtimeTeardownRegistry: TeardownRegistry;
  readonly stateHydrationGuard: StateHydrationGuard;
  readonly vfxSystem: VFXSystem;
  readonly gameHUD: GameHUD;
  readonly applyLocalArchetypeSelection: (rawArchetypeId: unknown) => string;
  readonly applyArchetypePresentation: (archetypeId: string, options?: { announce?: boolean }) => void;
  readonly selectedArchetypeId: { current: string };
  readonly stateManager: {
    getRaw: (path: string) => unknown;
    set: (path: string, value: unknown) => void;
  };
  readonly cloneTropicalHorrorArchetypeAppearance: (archetypeId: string) => unknown;
}

export function wireRuntimeEvents(context: EventWiringContext): void {
  const { runtimeTeardownRegistry, stateHydrationGuard, vfxSystem, applyLocalArchetypeSelection, applyArchetypePresentation, selectedArchetypeId, stateManager, cloneTropicalHorrorArchetypeAppearance } = context;

  runtimeTeardownRegistry.register(
    gameBus.on(
      'ABILITY_PROJECTILE_SPAWNED',
      (payload: { abilityId?: string; position?: { x: number; y: number; z: number } }) => {
        if (payload.abilityId !== 'ability_fireball' || !payload.position) {
          return;
        }
        vfxSystem.playPreset('spawnBurst', payload.position);
      },
    ),
  );

  runtimeTeardownRegistry.register(
    gameBus.on(
      'ABILITY_PROJECTILE_IMPACT',
      (payload: { abilityId?: string; position?: { x: number; y: number; z: number } }) => {
        if (payload.abilityId !== 'ability_fireball' || !payload.position) {
          return;
        }
        vfxSystem.playPreset('fireballImpactBurst', payload.position);
      },
    ),
  );

  runtimeTeardownRegistry.register(
    gameBus.on('LIFECYCLE_CHANGED', ({ to }: { to: string }) => {
      if (to !== 'PLAY_ACTIVE' && to !== 'LOBBY') {
        return;
      }

      const isLobbyRefresh = to === 'LOBBY';
      const runtimeLocalPlayerId = (window as any).__lifecycleLocalPlayerId ?? null;
      const scopedPath = runtimeLocalPlayerId ? SCHEMA_PATHS.playerAppearance(runtimeLocalPlayerId) : null;
      const scopedAppearance = scopedPath ? stateHydrationGuard.read(scopedPath) : undefined;
      const localAppearance = stateHydrationGuard.read(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE);

      if (localAppearance === STATE_LOADING || scopedAppearance === STATE_LOADING) {
        if (!isLobbyRefresh) {
          Engine.getEngineController()?.setHudMode('loading', 'state-loading');
          Engine.getEngineController()?.setHudVisible(false, 'state-loading');
        }
        return;
      }

      selectedArchetypeId.current = applyLocalArchetypeSelection(stateManager.getRaw(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE));
      applyArchetypePresentation(selectedArchetypeId.current, { announce: true });
      const resolvedAppearance = (localAppearance ?? scopedAppearance ?? cloneTropicalHorrorArchetypeAppearance(selectedArchetypeId.current)) as unknown;
      if (resolvedAppearance !== undefined && resolvedAppearance !== null) {
        stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_APPEARANCE, resolvedAppearance);
        stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE, resolvedAppearance);
        if (!isLobbyRefresh) {
          Engine.getEngineController()?.setHudMode('play', 'state-ready');
        }
      } else {
        gameBus.emit('LOG_STATE_MISSING_WARNING', {
          path: SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE,
          usedSchemaDefault: false,
          recoveryValue: null,
          timestamp: Engine.time.now(),
        });
        console.warn('[BootstrapRuntime] RECOVERY_WARNING: player.local.appearance missing at PLAY_ACTIVE.', {
          playerId: runtimeLocalPlayerId,
          scopedPath,
          phase: to,
        });
      }
    }),
  );

  runtimeTeardownRegistry.register(
    gameBus.on('UI_LOADING_STATE', ({ reason, path }: { reason: string; path: string }) => {
      Engine.getEngineController()?.setHudMode('loading', 'state-loading');
      Engine.getEngineController()?.setHudVisible(false, 'state-loading');
      console.warn('[StateHydrationGuard] UI in loading state', { reason, path });
    }),
  );

  runtimeTeardownRegistry.register(
    gameBus.on('LIFECYCLE_PLAY_ACTIVE', ({ playerId, entityId, timestamp }: { playerId: string | null; entityId?: string; timestamp?: number }) => {
      console.log('[LifecycleTrace] PLAY_ACTIVE reached', {
        playerId,
        entityId,
        eventTimestamp: timestamp,
        receivedAt: Engine.time.now(),
        perfNow: typeof performance !== 'undefined' ? performance.now() : null,
      });

      if (playerId) {
        const inventoryManager = Engine.getInventoryGridManager();
        if (inventoryManager && !inventoryManager.isInitialized()) {
          console.log('[LifecycleTrace] PLAY_ACTIVE: inventory not initialized, issuing deferred init for', playerId);
          void inventoryManager.init(playerId);
        }
      }
    }),
  );
}
