import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { markBootstrapComplete } from '@engine/1-kernel/core/public-api';
import type { GameLaunchCoordinator } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { RegistryAdminPort, RegistryPort } from '@engine/1-kernel/core/public-api';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { EditorAuthorityCoordinator } from '../EditorAuthorityCoordinator';
import type { RuntimeAuxiliaryAssembly } from '../RuntimeAuxiliaryAssembly';
import type { MultiplayerRuntimeCoordinator } from '../coordinators/MultiplayerRuntimeCoordinator';
import type { SessionLifecycleCoordinator } from '../../../2-systems/gameplay/game/SessionLifecycleCoordinator';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { KernelMovementIntegration } from './KernelMovementIntegration';
import { getBoundFeelCoordinator } from './phase3-gameplay';
import { wireRuntimeAssemblies } from './wireRuntimeAssemblies';
// Import the phase implementations directly rather than through `./phases`:
// that barrel re-exports THIS module, so going through it closes a
// phase6 → phases → phase6 value cycle (the cycle report's group 2).
import type { BootstrapPhaseContext } from './phase1-core';
import { type PhaseResult, Phase3_GameplayRuntime } from './phase3-gameplay';
import { Phase4_NetworkingRuntime } from './phase4-networking';
import { Phase5_UIRuntime } from './phase5-ui';

interface Phase6CoordinatorWiringOptions {
  gameLaunchCoordinator: GameLaunchCoordinator;
  multiplayerRuntime: MultiplayerRuntimeCoordinator;
  prefabSystem: PrefabSystem;
  inventorySystem: InventorySystem;
  phaseResults: Map<string, PhaseResult>;
  phaseCtx: BootstrapPhaseContext;
  systemRegistry: RegistryAdminPort | null;
  healthSystem: HealthSystem;
  weaponSystem: WeaponSystem;
  mpClient: MultiplayerClient;
  gameHUD: HUDSystem;
  gasBridge: GASBridge;
  sessionLifecycleCoordinator: SessionLifecycleCoordinator;
  editorAuthorityCoordinator: EditorAuthorityCoordinator;
  auxiliaryAssembly: RuntimeAuxiliaryAssembly;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  kernelMovementIntegration: KernelMovementIntegration;
}

/** Typed shape of the debug globals mounted on `window` by Phase 6 coordinator wiring. */
interface BootstrapWindowGlobals {
  __gameLaunchCoordinator?: GameLaunchCoordinator;
  __multiplayerRuntime?: MultiplayerRuntimeCoordinator;
  __PrefabSystem?: PrefabSystem;
  __InventorySystem?: InventorySystem;
  __bootstrapState?: {
    phaseResults: Map<string, PhaseResult>;
    phaseCtx: BootstrapPhaseContext;
  systemRegistry: RegistryAdminPort | null;
    systems: {
      healthSystem: HealthSystem;
      weaponSystem: WeaponSystem;
      prefabSystem: PrefabSystem;
      mpClient: MultiplayerClient;
    };
    refs: {
      gameHUD: HUDSystem;
      inventorySystem: InventorySystem;
      gasBridge: GASBridge;
    };
  };
  __reloadAllPhases?: () => Promise<void>;
  __reloadPhase?: (phaseId: string) => Promise<void>;
}

function getBootstrapGlobals(): BootstrapWindowGlobals {
  return window as unknown as BootstrapWindowGlobals;
}

/**
 * Phase 6 is NOT callback spaghetti to be bus-ified (2026-12-12 audit): its
 * three jobs are (1) window debug/HMR globals, (2) `bindCombatPosture` — a
 * LATE BIND of kernel storage (hitstop/poise) onto whichever FeelCoordinator
 * phase 3 built, which is a storage hand-off, not an event — and (3)
 * `wireRuntimeAssemblies`. Frame-path notifications that ARE events
 * (combat:hit, mode:changed, graphics:settingsChanged, quest:updated) travel
 * on the typed AppEventBus (0-foundation) with unsubscribe-on-teardown;
 * phase6 keeps the binds that must happen exactly once, in boot order.
 */
export function completePhase6CoordinatorWiring(options: Phase6CoordinatorWiringOptions): void {
  // C2: explicit corridor lifecycle flag — replaces the corridor's global
  // __bootstrapState sniffing. Set AFTER all coordinator wiring below so
  // "registration complete" means the full boot sequence finished.
  // Expose to window for bootloader access (freeplay auto-start)
  getBootstrapGlobals().__gameLaunchCoordinator = options.gameLaunchCoordinator;

  // Expose multiplayerRuntime for auto-transitioning to lobby on multiplayer mode start
  getBootstrapGlobals().__multiplayerRuntime = options.multiplayerRuntime;

  // Expose prefab/inventory systems for debug menu helpers
  getBootstrapGlobals().__PrefabSystem = options.prefabSystem;
  getBootstrapGlobals().__InventorySystem = options.inventorySystem;

  // Expose bootstrap state for reload/idempotency tools
  getBootstrapGlobals().__bootstrapState = {
    phaseResults: options.phaseResults,
    phaseCtx: options.phaseCtx,
    systemRegistry: options.systemRegistry,
    systems: {
      healthSystem: options.healthSystem,
      weaponSystem: options.weaponSystem,
      prefabSystem: options.prefabSystem,
      mpClient: options.mpClient,
    },
    refs: {
      gameHUD: options.gameHUD,
      inventorySystem: options.inventorySystem,
      gasBridge: options.gasBridge,
    },
  };

  /**
   * Late-bind hitstop and poise onto whatever the CURRENT feel coordinator is.
   *
   * A FUNCTION rather than a block of statements, for one reason that is the
   * whole reason it exists: the coordinator is replaceable.
   * `__reloadPhase('phase3')` below disposes the gameplay phase and builds a new
   * one, and `getBoundFeelCoordinator()` then answers with a DIFFERENT object.
   * A binding written once as a statement is therefore silently lost the first
   * time a developer hot-reloads phase 3 — no error, no warning, poise simply
   * stops being spent and every mob goes back to being interruptible on every
   * hit. That is §3 of AGENTS.md in its purest form. Called from both the live
   * path and the reload path so the re-attached coordinator gets its storage
   * back.
   *
   * Both attached HERE, and together, for three further reasons:
   *
   *  1. TIMING. The coordinator is constructed in Phase 3 (line ~775 of
   *     `bootstrapClientRuntime`), and the kernel does not exist until
   *     `KernelMovementIntegration` is created afterwards (~1045). Neither
   *     storage can be handed to the constructor, so both are late-bound —
   *     exactly like the audio ducking bound in `systemRegistration`.
   *
   *  2. ONE RESOLVER, TWO CONSUMERS. `attachPoise` deliberately takes no
   *     resolver: it reuses the one `attachHitstop` installs, and
   *     `FeelCoordinator.publishImpact` gates the whole poise branch on
   *     `this.poise && this.resolveDenseIndex`. Attaching poise alone is
   *     therefore a no-op that LOOKS wired — which is why the two calls are
   *     adjacent here rather than discovered independently by two features.
   *
   *  3. THE RESOLVER IS WHY THE CALLER WAS MISSING. `DenseIndexResolver` maps
   *     an entity ID to a dense kernel index, and the engine has no live
   *     id→handle table to build one from (`EntityLifetimeRegistry.entityIdToHandle`
   *     exists and has never been instantiated). The lookup that DOES exist on
   *     the live route is `DummyEnemySystem.getHandleForVisualEntityId`, and it
   *     resolves exactly the set `DummyEnemySystem.onEntityHit` acts on — it is
   *     the same `findDummyByVisualEntityId` under the hood. That identity is
   *     load-bearing: the tier written here is consumed there, so both ends have
   *     to agree on the index or the stagger fires on the wrong mob.
   *
   * Without this call `PoiseStorage` is populated by `DummyEnemyVisualSync` and
   * never spent — a budget with no spender. `test/client/gameplay/PoiseWiring.guard.test.ts`
   * scans for both attachments and fails if either goes missing.
   */
  const bindCombatPosture = (): void => {
    const feelCoordinator = getBoundFeelCoordinator();
    if (!feelCoordinator) {
      return;
    }
    const kernel = options.kernelMovementIntegration.getKernel();
    const dummyEnemySystem = options.kernelMovementIntegration.getDummyEnemySystem();
    feelCoordinator.attachHitstop(kernel.hitstops, (entityId: string) => {
      const handle = dummyEnemySystem.getHandleForVisualEntityId(entityId);
      return handle === null ? -1 : kernel.entities.getDenseIndex(handle);
    });
    feelCoordinator.attachPoise(kernel.poise);
  };

  // Expose hot reload for idempotency validation.
  // Expose a full in-place reload of all runtime phases (dev HMR boundary).
  // Order: phase5 (UI), phase3 (gameplay), phase4 (networking).
  getBootstrapGlobals().__reloadAllPhases = async function() {
    try {
      const state = getBootstrapGlobals().__bootstrapState;
      if (!state) {
        console.error('[HMR] Bootstrap state not available');
        return;
      }
      const reloadPhase = getBootstrapGlobals().__reloadPhase;
      if (typeof reloadPhase !== 'function') {
        console.error('[HMR] __reloadPhase not available');
        return;
      }
      console.log('[HMR] Reloading all runtime phases...');
      await reloadPhase('phase5');
      await reloadPhase('phase3');
      await reloadPhase('phase4');
      console.log('[HMR] runtime phases reloaded');
    } catch (error) {
      console.error('[HMR] ERROR:', error);
    }
  };

  getBootstrapGlobals().__reloadPhase = async function(phaseId: string) {
    try {
      const state = getBootstrapGlobals().__bootstrapState;
      if (!state) {
        console.error('[Hot Reload] Bootstrap state not available');
        return;
      }

      console.log(`[Hot Reload] Reloading ${phaseId}...`);
      const oldResult = state.phaseResults.get(phaseId);
      if (!oldResult) {
        console.error(`[Hot Reload] Phase ${phaseId} not found in registry`);
        return;
      }

      oldResult.dispose?.();
      console.log(`[Hot Reload] ${phaseId} disposed`);

      let newResult: PhaseResult | undefined;
      if (phaseId === 'phase5') {
        newResult = Phase5_UIRuntime(state.phaseCtx, state.systems.healthSystem, state.systems.weaponSystem, state.systems.prefabSystem);
      } else if (phaseId === 'phase3') {
        newResult = Phase3_GameplayRuntime(state.phaseCtx, state.systems.mpClient);
      } else if (phaseId === 'phase4') {
        newResult = Phase4_NetworkingRuntime(state.phaseCtx);
      } else {
        console.error(`[Hot Reload] Unknown phase: ${phaseId}`);
        return;
      }

      if (state.systemRegistry && newResult.systems) {
        state.systemRegistry.removePhase(phaseId);
        Object.entries(newResult.systems).forEach(([id, system]) => {
          Engine.registerRuntimeSystem(id, system as never, phaseId);
        });
      }

      if (phaseId === 'phase3' && newResult.systems) {
        state.systems.healthSystem = newResult.systems.health;
        state.systems.weaponSystem = newResult.systems.weapon;
        state.systems.prefabSystem = newResult.systems.prefab;
        // A NEW FeelCoordinator is now bound. Re-attach hitstop and poise to it,
        // or the reloaded phase owns a poise budget nobody spends — poise stops
        // interrupting anything and the only symptom is that combat feels
        // floatier than it did five seconds ago.
        bindCombatPosture();
      }

      if (phaseId === 'phase4' && newResult.systems) {
        state.systems.mpClient = newResult.systems.multiplayerClient;
      }

      if (phaseId === 'phase5' && newResult.systems) {
        state.refs.gameHUD = newResult.systems.hud;
        state.refs.inventorySystem = newResult.systems.inventory;
      }

      state.phaseResults.set(phaseId, newResult);
      console.log(`[Hot Reload] ${phaseId} reloaded successfully`);
    } catch (error) {
      console.error('[Hot Reload] ERROR:', error);
    }
  };

  console.log('[Titan Engine] __reloadPhase exposed to window');

  // Live path: attach to the coordinator Phase 3 bound. The reload path above
  // calls the same function, so the two can never drift apart.
  bindCombatPosture();

  wireRuntimeAssemblies({
    multiplayerRuntime: options.multiplayerRuntime,
    sessionLifecycleCoordinator: options.sessionLifecycleCoordinator,
    gameLaunchCoordinator: options.gameLaunchCoordinator,
    editorAuthorityCoordinator: options.editorAuthorityCoordinator,
    auxiliaryAssembly: options.auxiliaryAssembly,
    worldObjectAuthorityService: options.worldObjectAuthorityService,
    mpClient: options.mpClient,
    kernelMovementIntegration: options.kernelMovementIntegration,
  });

  // Registration of all coordinator assemblies finished — corridor warn
  // heuristics may now key off the explicit flag instead of global scope.
  markBootstrapComplete();
}

/**
 * Phase 6: Coordinator Wiring Bootstrap Function
 * 
 * Wrapper for completing Phase 6 coordinator wiring with PhaseResult interface.
 * Called during bootstrap to finalize all runtime assemblies.
 */
export function bootstrapPhase6_CoordinatorWiring(
  _ctx: BootstrapPhaseContext,
  systems: Record<string, unknown>,
  wire: () => void,
): PhaseResult {
  wire();
  console.log(`[Phase 6] ✓ Coordinator wiring complete (${Object.keys(systems).length} assemblies)`);

  return {
    systems,
    dispose: () => {
      Object.values(systems).forEach((sys) => {
        (sys as { dispose?: () => void })?.dispose?.();
      });
    },
  };
}
