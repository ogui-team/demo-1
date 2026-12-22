import * as THREE from 'three';
import { getMountedSpeedMultiplier } from '@shared/contracts';
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { advanceCrosshairSpread, createCrosshairSpreadState } from '@engine/2-systems/gameplay/systems/feel/CrosshairSpread';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import type { MultiplayerClient } from '../../3-network/network/MultiplayerClient';
import type { MovementAuthorityDebugState, NetworkMovementIntent, NetworkSyncSystem } from '../../3-network/network/NetworkSyncSystem';
import { DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG, type MovementFeelDebugConfig, type ResolvedMovementTuningConfig } from '../../3-network/network/MovementTuningConfig';
import type { GameModeManager } from '../../2-systems/gameplay/game/GameModeManager';
import type { GameModeSystem } from '../../2-systems/gameplay/game/GameModeSystem';
import type { PlayerModelSystem } from '../../2-systems/gameplay/game/PlayerModelSystem';
import type { ViewModelSystem } from '../../2-systems/gameplay/game/ViewModelSystem';
import type { WeaponPresentationSystem } from '../../2-systems/gameplay/game/WeaponPresentationSystem';
import type { CharacterActorSystem } from '../../2-systems/gameplay/game/CharacterActorSystem';
import { resolveEntityHitLocation } from './coordinators/EntityHitLocation';
import type { RuntimeDiagnosticsCoordinator } from '../diagnostics/debug/RuntimeDiagnosticsCoordinator';
import type { RuntimeMetricsReporter } from '../diagnostics/debug/RuntimeMetricsReporter';
import type { HUDSystem } from '../../2-systems/gameplay/systems/HUDSystem';
import type { HealthSystem } from '../../2-systems/gameplay/systems/HealthSystem';
import type { WeaponSystem } from '../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { InventorySystem } from '../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { PrefabSystem } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { AdaptiveRuntimeLayer } from '../../2-systems/gameplay/systems/world/AdaptiveRuntimeLayer';
import type { GameAudioManager } from '../../2-systems/gameplay/systems/audio/GameAudioManager';
import type { AudioSystem } from '../../2-systems/gameplay/systems/audio/AudioSystem';
import type { HordeSystem } from '../../2-systems/gameplay/systems/spawning/HordeSystem';
import type { PathfindingSystem } from '../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { ObjectBehaviorRuntimeSystem } from '../../2-systems/gameplay/systems/world/ObjectBehaviorRuntimeSystem';
import type { DoorRuntimeSystem } from '../../2-systems/gameplay/systems/world/DoorRuntimeSystem';
import type { WallOpeningSystem } from '../../2-systems/gameplay/systems/world/WallOpeningSystem';
import type { VFXSystem } from '../../2-systems/gameplay/systems/rendering/VFXSystem';
import type { VFXMaker } from '../../2-systems/gameplay/systems/rendering/VFXMaker';
import type { AbilityMovementIntent, AbilitySystem } from '../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import { resolveCombatWeaponKey } from '../../2-systems/gameplay/systems/combat/WeaponContracts';
import type { ReplaySystem } from '../../1-kernel/core/ReplaySystem';
import type { SpatialGridSystem } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { VisibilitySystem } from '../../2-systems/gameplay/systems/rendering/VisibilitySystem';
import type { ClientWorldRuntimeCoordinator } from './coordinators/ClientWorldRuntimeCoordinator';
import type { MultiplayerRuntimeCoordinator } from './coordinators/MultiplayerRuntimeCoordinator';
import type {
  HitFeedbackBridge,
  MovementFeelDebugState,
  NetGraphBridge,
  ResolvedDebugMovementState,
  RuntimeAuxiliaryAssemblyConfig,
  RuntimeIssueInspectorBridge,
  StatusMovementDebugConfig,
  StatusMovementDebugState,
  StatusMovementDebugSourceState,
  UpdatableBridge,
} from './RuntimeAuxiliaryAssemblyTypes';
import type { StatusMovementModifier } from '../../3-network/network/MovementModifierContracts';
import type { TitanContentPipeline } from '../content/TitanContentPipeline';
import { RuntimeEventQueue } from './RuntimeEventQueue';
import { RuntimeSimulationDirector } from './RuntimeSimulationDirector';
import { HordeEncounterRuntime } from './HordeEncounterRuntime';
import { DriftBombLocalController } from '../gameplay/modes/DriftBombLocalController';
import { RuntimeDeterminismTrace } from './RuntimeDeterminismTrace';
import type { IChunkRuntimeView, ISpatialRuntimeView } from './RuntimeSimulationContracts';

export type { ResolvedDebugMovementState, StatusMovementDebugState } from './RuntimeAuxiliaryAssemblyTypes';

const OFFLINE_LOCAL_PLAYER_ID = 'local_freeplay_player';

export class RuntimeAuxiliaryAssembly {
  private readonly engineController: { registerSystems(systems: unknown): void };
  private readonly stateManager: StateManager;
  private readonly mpClient: MultiplayerClient;
  private readonly networkSyncSystem: NetworkSyncSystem;
  private readonly gameHUD: HUDSystem;
  private readonly gameModeManager: GameModeManager;
  private readonly engineGameModes: GameModeSystem;
  private readonly playerModelSystem: PlayerModelSystem;
  private readonly viewModelSystem: ViewModelSystem;
  private readonly weaponPresentationSystem: WeaponPresentationSystem;
  private readonly characterActorSystem: CharacterActorSystem;
  private readonly runtimeDiagnosticsCoordinator: RuntimeDiagnosticsCoordinator;
  private readonly worldRuntime: ClientWorldRuntimeCoordinator;
  private readonly multiplayerRuntime: MultiplayerRuntimeCoordinator;
  private readonly healthSystem: HealthSystem;
  private readonly weaponSystem: WeaponSystem;
  /**
   * The one spread state for the frame. The HUD draws its gap and the weapon
   * fires its cone from this; two states would let the reticle and the bullet
   * disagree the first time either side was tuned.
   */
  private readonly crosshairSpreadState = createCrosshairSpreadState();
  private readonly inventorySystem: InventorySystem;
  private readonly prefabSystem: PrefabSystem;
  private readonly adaptiveRuntime: AdaptiveRuntimeLayer;
  private readonly audioManager: GameAudioManager;
  private readonly audioSystem: AudioSystem;
  private readonly vfxMaker: VFXMaker;
  private readonly vfxSystem: VFXSystem;
  private readonly abilitySystem: AbilitySystem;
  private readonly mountSystem: RuntimeAuxiliaryAssemblyConfig['mountSystem'];
  private readonly hordeSystem: HordeSystem;
  private readonly pathfindingSystem: PathfindingSystem;
  private readonly objectBehaviorSystem: ObjectBehaviorRuntimeSystem;
  private readonly doorRuntimeSystem: DoorRuntimeSystem;
  private readonly wallOpeningSystem: WallOpeningSystem;
  private readonly runtimeEventQueue: RuntimeEventQueue;
  private readonly runtimeSimulationDirector: RuntimeSimulationDirector;
  private readonly runtimeDeterminismTrace: RuntimeDeterminismTrace;
  private readonly netGraphBridge: NetGraphBridge;
  private readonly hitFeedbackBridge: HitFeedbackBridge;
  private readonly runtimeIssueInspectorBridge: RuntimeIssueInspectorBridge;
  private readonly runtimeMetricsReporterRef: () => RuntimeMetricsReporter | null;
  private readonly worldObjectAuthorityDiagnostics: () => Record<string, unknown>;
  private readonly spriteSystems: Record<string, UpdatableBridge>;

  private driftBombController: DriftBombLocalController | null = null;
  private combatEnabled = false;
  private gameplayRuntimeActive = false;
  private autoHealthChannelSync = true;
  private gameplayDiagnosticsAccumulator = 0;
  private lastWeaponDiagnosticsWriteAt = 0;
  private audioUpdateAccumulator = 0;
  private hudSyncAccumulator = 0;
  private lastHudEntityCount = -1;
  private serverStatusAccumulator = 0;
  private offlineRespawnTimeoutId: number | null = null;
  private readonly statusMovementDebugConfig: StatusMovementDebugConfig = {
    rooted: false,
    chilled: false,
    electrocuted: false,
    speedMultiplier: 0.5,
    impulseMagnitude: 0,
    feelSpeedMultiplier: DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.speedMultiplier,
    feelAccelerationMultiplier: DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.accelerationMultiplier,
    feelFrictionMultiplier: DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.frictionMultiplier,
    feelFloatiness: DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.floatiness,
    feelAirControlEnabled: DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.airControlEnabled,
    networkSimulation: false,
    logEachFrame: true,
  };
  private statusMovementTrackedPlayerId: string | null = null;
  private statusMovementDebugLastNetworkSignature: string | null = null;
  private statusMovementDebugSnapshot: StatusMovementDebugState = this.createEmptyStatusMovementDebugState();
  private readonly statusMovementDebugLastPositions = new Map<string, { x: number; y: number; z: number }>();

  // ── Reusable per-frame collections (avoid GC pressure) ────────────────
  private readonly _entityPositions = new Map<string, { x: number; y: number; z: number }>();
  private readonly _playerIds = new Set<string>();
  private readonly _hudPlayerScratch: Array<{ name: string; hp: number }> = [];
  private readonly _audioEntityPositions = new Map<string, { x: number; y: number; z: number }>();

  constructor(config: RuntimeAuxiliaryAssemblyConfig) {
    this.engineController = config.engineController;
    this.stateManager = config.stateManager;
    this.mpClient = config.mpClient;
    this.networkSyncSystem = config.networkSyncSystem;
    this.gameHUD = config.gameHUD;
    this.gameModeManager = config.gameModeManager;
    this.engineGameModes = config.engineGameModes;
    this.playerModelSystem = config.playerModelSystem;
    this.viewModelSystem = config.viewModelSystem;
    this.weaponPresentationSystem = config.weaponPresentationSystem;
    this.characterActorSystem = config.characterActorSystem;
    this.runtimeDiagnosticsCoordinator = config.runtimeDiagnosticsCoordinator;
    this.worldRuntime = config.worldRuntime;
    this.multiplayerRuntime = config.multiplayerRuntime;
    this.healthSystem = config.healthSystem;
    this.weaponSystem = config.weaponSystem;
    this.inventorySystem = config.inventorySystem;
    this.prefabSystem = config.prefabSystem;
    this.adaptiveRuntime = config.adaptiveRuntime;
    this.audioManager = config.audioManager;
    this.audioSystem = config.audioSystem;
    this.vfxMaker = config.vfxMaker;
    this.vfxSystem = config.vfxSystem;
    this.abilitySystem = config.abilitySystem;
    // Optional: the mount system is constructed inert in phase 3 and re-bound by the
    // frontier director, so it may be absent in a non-frontier mode.
    this.mountSystem = config.mountSystem;
    this.hordeSystem = config.hordeSystem;
    this.pathfindingSystem = config.pathfindingSystem;
    this.objectBehaviorSystem = config.objectBehaviorSystem;
    this.doorRuntimeSystem = config.doorRuntimeSystem;
    this.wallOpeningSystem = config.wallOpeningSystem;
    this.runtimeEventQueue = new RuntimeEventQueue();
    this.runtimeDeterminismTrace = new RuntimeDeterminismTrace(config.replaySystem);
    const spatialRuntimeView: ISpatialRuntimeView = {
      getFocusPosition: () => {
        const focusPosition = config.getFocusPosition();
        return focusPosition ? { x: focusPosition.x, y: focusPosition.y, z: focusPosition.z } : null;
      },
      getFocusCellId: () => {
        const focusPosition = config.getFocusPosition();
        return focusPosition
          ? config.spatialGridSystem.getCellFromWorldPosition(focusPosition.x, focusPosition.z)
          : null;
      },
      forEachCell: (visitor) => {
        for (const cell of config.spatialGridSystem.getCells()) {
          visitor({
            id: cell.id,
            bounds: cell.bounds,
            visible: cell.visible,
            active: cell.active,
          });
        }
      },
    };
    const chunkRuntimeView = (config.contentPipeline as IChunkRuntimeView | null) ?? null;
    this.runtimeSimulationDirector = new RuntimeSimulationDirector({
      spatialRuntimeView,
      chunkRuntimeView,
      encounterRuntime: new HordeEncounterRuntime(config.hordeSystem),
      runtimeEventSink: this.runtimeEventQueue,
      runtimeTrace: this.runtimeDeterminismTrace,
    });
    config.contentPipeline?.setRuntimeEventSink(this.runtimeEventQueue);
    config.contentPipeline?.setRuntimeDeterminismTraceSink(this.runtimeDeterminismTrace);
    this.netGraphBridge = config.netGraphBridge;
    this.hitFeedbackBridge = config.hitFeedbackBridge;
    this.runtimeIssueInspectorBridge = config.runtimeIssueInspectorBridge;
    this.runtimeMetricsReporterRef = config.runtimeMetricsReporterRef;
    this.worldObjectAuthorityDiagnostics = config.worldObjectAuthorityDiagnostics;
    this.spriteSystems = config.spriteSystems;

    this.configureOfflineDeathFlow();
      this.driftBombController = new DriftBombLocalController({
        engineGameModes: config.engineGameModes,
        stateManager: config.stateManager,
        gameHUD: config.gameHUD,
        localPlayerId: OFFLINE_LOCAL_PLAYER_ID,
      });
  }

  getAutoHealthChannelSync(): boolean {
    return this.autoHealthChannelSync;
  }

  setAutoHealthChannelSync(enabled: boolean): void {
    this.autoHealthChannelSync = enabled;
  }

  setStatusMovementDebugConfig(patch: Partial<StatusMovementDebugConfig>): StatusMovementDebugState {
    if (typeof patch.rooted === 'boolean') this.statusMovementDebugConfig.rooted = patch.rooted;
    if (typeof patch.chilled === 'boolean') this.statusMovementDebugConfig.chilled = patch.chilled;
    if (typeof patch.electrocuted === 'boolean') this.statusMovementDebugConfig.electrocuted = patch.electrocuted;
    if (typeof patch.networkSimulation === 'boolean') this.statusMovementDebugConfig.networkSimulation = patch.networkSimulation;
    if (typeof patch.logEachFrame === 'boolean') this.statusMovementDebugConfig.logEachFrame = patch.logEachFrame;
    if (typeof patch.speedMultiplier === 'number' && Number.isFinite(patch.speedMultiplier)) {
      this.statusMovementDebugConfig.speedMultiplier = THREE.MathUtils.clamp(patch.speedMultiplier, 0, 1);
    }
    if (typeof patch.impulseMagnitude === 'number' && Number.isFinite(patch.impulseMagnitude)) {
      this.statusMovementDebugConfig.impulseMagnitude = Math.max(0, patch.impulseMagnitude);
    }
    if (typeof patch.feelSpeedMultiplier === 'number' && Number.isFinite(patch.feelSpeedMultiplier)) {
      this.statusMovementDebugConfig.feelSpeedMultiplier = patch.feelSpeedMultiplier;
    }
    if (typeof patch.feelAccelerationMultiplier === 'number' && Number.isFinite(patch.feelAccelerationMultiplier)) {
      this.statusMovementDebugConfig.feelAccelerationMultiplier = patch.feelAccelerationMultiplier;
    }
    if (typeof patch.feelFrictionMultiplier === 'number' && Number.isFinite(patch.feelFrictionMultiplier)) {
      this.statusMovementDebugConfig.feelFrictionMultiplier = patch.feelFrictionMultiplier;
    }
    if (typeof patch.feelFloatiness === 'number' && Number.isFinite(patch.feelFloatiness)) {
      this.statusMovementDebugConfig.feelFloatiness = patch.feelFloatiness;
    }
    if (typeof patch.feelAirControlEnabled === 'boolean') {
      this.statusMovementDebugConfig.feelAirControlEnabled = patch.feelAirControlEnabled;
    }
    this.flushStatusMovementDebugState();
    return this.getStatusMovementDebugState();
  }

  resetStatusMovementDebugConfig(): StatusMovementDebugState {
    this.statusMovementDebugConfig.rooted = false;
    this.statusMovementDebugConfig.chilled = false;
    this.statusMovementDebugConfig.electrocuted = false;
    this.statusMovementDebugConfig.speedMultiplier = 0.5;
    this.statusMovementDebugConfig.impulseMagnitude = 0;
    this.statusMovementDebugConfig.feelSpeedMultiplier = DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.speedMultiplier;
    this.statusMovementDebugConfig.feelAccelerationMultiplier = DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.accelerationMultiplier;
    this.statusMovementDebugConfig.feelFrictionMultiplier = DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.frictionMultiplier;
    this.statusMovementDebugConfig.feelFloatiness = DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.floatiness;
    this.statusMovementDebugConfig.feelAirControlEnabled = DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.airControlEnabled;
    this.statusMovementDebugConfig.networkSimulation = false;
    this.statusMovementDebugConfig.logEachFrame = true;
    this.flushStatusMovementDebugState();
    return this.getStatusMovementDebugState();
  }

  getStatusMovementDebugState(): StatusMovementDebugState {
    if (!this.statusMovementDebugSnapshot) {
      this.statusMovementDebugSnapshot = this.buildStatusMovementDebugState(this.worldRuntime.getActiveRuntimePlayerId());
    }
    return this.statusMovementDebugSnapshot;
  }

  syncHealthChannels(): void {
    this.worldRuntime.syncActiveHealthChannels();
  }

  // `enableCombat()`/`disableCombat()` removed 2026-12-11: they only logged a
  // deprecation warning and set `combatEnabled`, and no production caller
  // remained (the combat system's own enable/disable, registered with the
  // InputRouter in `register()`, is the live path EngineController drives).

  enableGameplayRuntime(): void {
    this.gameplayRuntimeActive = true;
  }

  disableGameplayRuntime(): void {
    this.gameplayRuntimeActive = false;
    this.runtimeSimulationDirector.resetRuntimeState();
  }

  register(kernelMovementIntegration: any): void {
    this.configureWeaponPresentation();
    this.configureToolbar();
    this.configureCombatResolvers();
    this.configureAbilityMovementIntegration();

    const systemContext = Engine.getSystemContext();
    if (systemContext) {
      this.runtimeEventQueue.setSystemContext(systemContext);
      this.runtimeSimulationDirector.setSystemContext(systemContext);
    }

    const combatSystem = this.createCombatSystem();
    Engine.getInputRouter()?.setCombatSystem(combatSystem);

    this.engineController.registerSystems({
      gameplayRuntime: {
        enable: () => this.enableGameplayRuntime(),
        disable: () => this.disableGameplayRuntime(),
        update: (dt: number) => this.updateGameplaySystems(dt),
      },
      gameModeSystem: this.engineGameModes,
      // NAMESPACE NOTE: auxiliarySystems keys are EngineController TICK names,
      // not SystemRegistry ids. Several deliberately reuse registry ids
      // (pathfindingSystem, vfxSystem, audioSystem, ...) because the adapters
      // forward to those very instances and diagnosability wants one name —
      // but the two namespaces never write each other: corridor registrations
      // do not replace tick targets, and tick targets are invisible to
      // registry readers. (Registry spelling aliases live in the registry;
      // tick names here are exact-match.)
      auxiliarySystems: {
        runtimeEventQueue: {
          update: (dt: number) => this.runtimeEventQueue.update(dt),
          getDebugState: () => this.runtimeEventQueue.getDebugState(),
        },
        runtimeSimulationDirector: {
          update: () => undefined,
          getDebugState: () => this.runtimeSimulationDirector.getDebugState(),
        },
        runtimeDeterminismTrace: {
          update: () => undefined,
          getDebugState: () => this.runtimeDeterminismTrace.getDebugState(),
        },
        // ─ v0.1.5: DOD Kernel integration - advance kernel simulation each frame ─
        kernelTick: { update: (dt: number) => {
          kernelMovementIntegration.tick(dt);
          kernelMovementIntegration.syncMeshes();
        } },
        // NetworkSyncSystem owns the fixed-step tick (prediction, reconciliation,
        // authoritative input application). The minimal kernel bootstrap never
        // registers it with EngineController, so its update() never ran: tick stayed
        // 0, live-input prediction never fired, and queued inputs were never
        // acknowledged (multiplayer movement was dead). Tick it here, every frame,
        // in all app states — snapshots/input are internally gated by authorityMode.
        networkSyncTick: { update: (dt: number) => this.networkSyncSystem.update(dt) },
        pathfindingSystem: { update: (dt: number) => this.pathfindingSystem.update(dt) },
        // Exposes `getTrackedObjectCount` as well as `update`, so the registry entry
        // is diagnosable. Registering only `update` produced an opaque adapter
        // whose derived capabilities looked like a completely different class
        // had been registered — which sent debugging down the wrong path for
        // several rounds. The extra method costs nothing and answers the only
        // question that matters when a behaviour "does nothing":
        // "is this system tracking my object at all?"
        objectBehaviorSystem: {
          update: (dt: number) => this.objectBehaviorSystem.update(dt),
          getTrackedObjectCount: () => this.objectBehaviorSystem.getTrackedObjectCount(),
        },
        doorRuntimeSystem: {
          update: (dt: number) => this.doorRuntimeSystem.update(dt),
          getDebugState: () => this.doorRuntimeSystem.getDebugState(),
        },
        wallOpeningSystem: {
          update: (dt: number) => this.wallOpeningSystem.update(dt),
          getDebugState: () => this.wallOpeningSystem.getDebugState(),
        },
        // Enemy spawners and dummy simulation are PLAY-mode only.
        // EngineController ticks every auxiliary system in EVERY app state
        // (including `play_in_editor` and `menu`), so without this gate the
        // `enemySpawner`/`enemySpawnPoint` entities left behind in the editor
        // scene keep spawning enemies and the count ratchets up on every P
        // cycle. Gating on runtime mode is what makes the editor editor-only.
        dummyEnemySystem: {
          update: (dt: number) => {
            if (!Engine.isEngineInPlayMode()) return;
            kernelMovementIntegration.getDummyEnemySystem().update(dt);
          },
        },
        weaponOversight: { update: () => this.updateWeaponOversight() },
        playerModelSystem: { update: (dt: number) => this.updatePlayerModelSystem(dt) },
        serverStatusMonitor: { update: (dt: number) => this.updateServerStatusMonitor(dt) },
        characterActorSystem: { update: (dt: number) => this.updateCharacterSystems(dt) },
        hudSystem: { update: (dt: number) => this.updateHud(dt) },
        /**
         * Toolbar cooldowns.
         *
         * WITHOUT THIS THE METERS NEVER MOVED. `ToolbarSystem.update` existed the
         * whole time, but nothing in the live build ever called it: the toolbar is
         * constructed by `bootstrapInventoryStack`, which does not register with
         * `EngineController`, and neither `bootstrapClientRuntime` nor this class
         * listed it among the auxiliary systems — only the never-called
         * `EngineBootstrapper` did. So the bar repainted on events (loadout,
         * selection, pointer) and a cooldown fraction, which comes from the
         * ability system's clock and moves on no event at all, sat frozen at
         * whatever value the last repaint happened to read.
         *
         * A THUNK rather than the instance, matching `netGraph` above: this object
         * is constructed before or after the gameplay inventory stack is bound,
         * and a thunk resolves the system at tick time instead of capturing
         * whatever happened to exist at registration.
         *
         * Placement is with the HUD because that is what it draws. It must not
         * move below `localCamera` — the two viewmodel systems below are ordered
         * after the camera write on purpose, and a HUD element has no business
         * being squeezed between a camera commit and the models that read it.
         */
        toolbarSystem: { update: (dt: number) => Engine.getToolbarSystem()?.update(dt) },
        hitFeedback: this.hitFeedbackBridge,
        netGraph: { update: () => { if (this.netGraphBridge.isVisible()) this.netGraphBridge.update(0); } },
        multiplayerInput: { update: (dt: number) => this.multiplayerRuntime.updateInput(dt) },
        runtimeIssueInspector: { update: () => { if (getRuntimePerformanceMode() === RuntimePerformanceMode.DEV) this.runtimeIssueInspectorBridge.update(); } },
        // DELIBERATELY NOT `vfxMaker: this.vfxMaker` — the raw registration
        // that used to sit here is what ticked the emitter pool, and a tick with
        // no owner is how the emitters stacked instead of despawning. The emitter
        // lifetime now belongs to `vfxSystem.update`'s implementation
        // (`updateVfx`), which names it in one place. Two tickers would also
        // have aged every particle twice per frame and halved every lifetime.
        vfxSystem: { update: (dt: number) => this.updateVfx(dt) },
        audioSystem: { update: (dt: number) => this.audioSystem.update(dt) },
        gameAudio: { update: (dt: number) => this.updateAudio(dt) },
        // MILESTONE 3: Camera sync, after kernel physics update completes, so the
        // camera reads the latest position from the kernel WriteBuffer.
        localCamera: { update: () => this.updateLocalCamera() },
        // ── Interaction + pickup ──
        //
        // IMMEDIATELY AFTER THE CAMERA WRITE, and that placement is load-bearing.
        // `InteractionManager` measures proximity from `camera.position` and
        // raycasts along its forward vector, so ticking it before `localCamera`
        // would detect against the PREVIOUS frame's camera — invisible at rest,
        // and a pickup radius that lags behind the player while they move.
        //
        // THUNKS, matching `toolbarSystem` above: both systems are constructed by
        // `bootstrapGameplayInteractionStack`, a different bootstrap phase.
        //
        // WITHOUT THIS TICK NOTHING INTERACTS AT ALL. Both systems were fully
        // implemented and neither had a single call site outside the unreachable
        // `EngineBootstrapper`. A proximity target is a per-frame answer computed
        // by `ProximityInteraction.update`; a system that is never updated has no
        // target, so `PickupSystem.handleKeyDown` reads `null` and E does nothing
        // however correct the handler is. This is the second of three independent
        // breaks behind "E doesn't pick things up" — constructing the systems
        // without ticking them would have produced a working pickup system that
        // was asked a question nobody ever answered.
        //
        // GATED ON PLAY MODE, like `dummyEnemySystem` above: the editor must not
        // grow proximity highlights and a pickup prompt over its own scene.
        // `PhysGunSystem` ticks IMMEDIATELY BEFORE `interactionManager`: its
        // header requires that order (the physgun registers its held/hover
        // override, then the manager resolves priorities against it), and
        // like the manager it must read the camera committed by `localCamera`
        // above. Without this tick the physgun — constructed and bound in the
        // bootstrap — never updated: held objects never followed the camera,
        // hover never refreshed, and the grab-target list was frozen at
        // activation (the "constructed is not wired, wired is not ticked"
        // shape, third instance). The system's own `_enabled` latch gates the
        // work, so unlike the interaction tick this needs no play-mode check
        // here; `update()` returns immediately while disabled.
        physgunSystem: {
          update: (dt: number) => Engine.getPhysGunSystem()?.update(dt),
          getDebugState: () => Engine.getPhysGunSystem()?.getDebugState() ?? null,
        },
        interactionManager: {
          update: (dt: number) => {
            if (!Engine.isEngineInPlayMode()) return;
            Engine.getInteractionManager()?.update(dt);
          },
          getDebugState: () => Engine.getInteractionManager()?.getDebugState() ?? null,
        },
        // `ResourceManager` is the client's RESIDENCY authority: what is
        // resident, what was evicted, and how many GPU bytes are held. It was
        // constructed by `EngineBootstrapCore` and registered with the system
        // registry, and then nothing ever ticked it — which is the
        // "constructed is not wired" shape: a system nobody ticks has no
        // answers, so its garbage collector never ran and the byte budget it
        // holds was a number on a field.
        //
        // `update(dt)` is SYNCHRONOUS on purpose. The engine's per-frame
        // system list calls `update` and catches what it throws; a method
        // that returned a promise would turn any failure inside it into an
        // unhandled rejection — invisible to the tick and fatal to the
        // session.
        resourceManager: {
          update: (dt: number) => Engine.getResourceManager()?.update(dt),
          getDebugState: () => Engine.getResourceManager()?.getDiagnostics() ?? null,
        },
        pickupSystem: {
          update: (dt: number) => Engine.getPickupSystem()?.update(dt),
          getDebugState: () => Engine.getPickupSystem()?.getDebugState() ?? null,
        },
        // Viewmodels LAST, immediately after the camera write.
        //
        // Both viewmodel systems derive their world transform from the camera
        // every frame. Registered any earlier, they consumed the camera transform
        // written at the end of the PREVIOUS tick while this tick's render used
        // the new one — a one-frame (≈16 ms) lag that reads as weapon swim during
        // fast turns. The camera must therefore be committed before they read it.
        // Object literal order is the tick order (EngineController caches
        // `Object.entries` of this map and iterates it verbatim).
        fireballViewModel: { update: (dt: number) => this.viewModelSystem.update(dt) },
        weaponPresentation: { update: (dt: number) => this.weaponPresentationSystem.update(dt) },
        ...this.spriteSystems,
      },
      combatSystem,
    });
  }

  private configureOfflineDeathFlow(): void {
    // "RESPAWN WAVE 1" is horde-mode vocabulary. Aurelia Frontier is a
    // persistent open world with no waves, so the death overlay must not offer
    // wave respawn there; it should auto-respawn instead. Evaluated per death,
    // not once at init, because the active game mode is not known yet here.
    this.hitFeedbackBridge.setDeathActions({
      onRespawnWaveOne: () => this.handleOfflineRespawnWaveOneRequest(),
      onMainMenu: () => this.handleOfflineReturnToMainMenuRequest(),
    });

    this.healthSystem.onDeath((event) => {
      this.handleOfflineLocalPlayerDeath(event);
    });

    (gameBus as any).on('LOCAL_PLAYER_ACTUALIZED', ({ playerId }: { playerId?: string | null }) => {
      const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!playerId || !runtimePlayerId || playerId !== runtimePlayerId) {
        return;
      }

      if (this.offlineRespawnTimeoutId !== null) {
        window.clearTimeout(this.offlineRespawnTimeoutId);
        this.offlineRespawnTimeoutId = null;
      }

      this.hitFeedbackBridge.hideDeathScreen();
      this.multiplayerRuntime.startInputSending();
    });
  }

  private handleOfflineLocalPlayerDeath(event: { entityId: string; killedBy?: string }): void {
    if (this.mpClient.connected) {
      return;
    }

    const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
    if (!runtimePlayerId || event.entityId !== runtimePlayerId) {
      return;
    }

    const bootstrap = this.worldRuntime.getLocalPlayerBootstrapCoordinator();
    if (bootstrap.isLocalPlayerDead()) {
      return;
    }

    bootstrap.setLocalPlayerDead(true);
    this.multiplayerRuntime.stopInputSending();
    Engine.getPlayController()?.reset();
    Engine.getPlayController()?.bind(null);

    // "RESPAWN WAVE 1" is horde-mode vocabulary. Aurelia Frontier is a
    // persistent open world with no waves, so the overlay must not offer it
    // there. Resolved per death, because the active game mode is only known
    // once a session is running.
    const activeMode = this.stateManager.getRaw('game.mode') ?? null;
    const isWaveMode = activeMode === 'horde' || activeMode === null;
    this.hitFeedbackBridge.setDeathActionsSuppressed(!isWaveMode);
    // Likewise, "THE HORDE" is the horde killer label. In Aurelia the player is
    // killed by a named zone enemy, so the fallback text should name the world
    // rather than credit a mode the player is not in.
    const fallbackKiller = activeMode === 'aurelia_frontier' ? 'THE FRONTIER' : 'THE HORDE';
    this.hitFeedbackBridge.showDeathScreen(event.killedBy ?? fallbackKiller);

    // Drift Bomb's death rule is elimination for the round, and its mode owns
    // that state. Tell it immediately: the freeplay-only timer below is no
    // longer the caller, and Drift must not be respawned by the auxiliary.
    if (activeMode === 'drift_bomb') {
      this.engineGameModes.notifyPlayerDeath(runtimePlayerId, event.killedBy ?? fallbackKiller);
    }

    // Only freeplay has no respawn owner. Horde owns the wave-1 button, Drift
    // Bomb owns round elimination, and the Frontier world owns its director
    // revive. A timer for those would clear `localPlayerDead` and re-enable
    // input without restoring HP (Frontier) or undo the round elimination
    // (Drift). The overlay still fades for them; the owner does the respawn.
    const autoRespawnsOffline = activeMode === 'freeplay';
    if (autoRespawnsOffline) {
      this.offlineRespawnTimeoutId = window.setTimeout(() => {
        this.offlineRespawnTimeoutId = null;
        this.handleOfflineRespawnWaveOneRequest();
      }, 2000);
    }
  }
  private handleOfflineRespawnWaveOneRequest(): void {
    if (this.mpClient.connected) {
      return;
    }

    const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
    if (!runtimePlayerId) {
      return;
    }

    if (this.offlineRespawnTimeoutId !== null) {
      window.clearTimeout(this.offlineRespawnTimeoutId);
      this.offlineRespawnTimeoutId = null;
    }

    if (this.stateManager.getRaw('game.mode') === 'horde') {
      this.hordeSystem.restartFromWaveOne();
    }

    this.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead(false);
    this.hitFeedbackBridge.hideDeathScreen();
    // Horde respawns by notifying the mode of a join (not a death).
    // The mode's onPlayerJoin will call ctx.spawnPlayer which restores HP and loadout.
    // Freeplay and other modes use the auto-respawn timer which calls notifyPlayerDeath.
    if (this.stateManager.getRaw('game.mode') === 'horde') {
      this.engineGameModes.notifyPlayerJoin(runtimePlayerId);
    } else {
      this.engineGameModes.notifyPlayerDeath(runtimePlayerId, 'THE HORDE');
    }
    this.multiplayerRuntime.startInputSending();
  }

  private handleOfflineReturnToMainMenuRequest(): void {
    if (this.mpClient.connected) {
      return;
    }

    if (this.offlineRespawnTimeoutId !== null) {
      window.clearTimeout(this.offlineRespawnTimeoutId);
      this.offlineRespawnTimeoutId = null;
    }

    this.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead(false);
    this.hitFeedbackBridge.hideDeathScreen();
    this.multiplayerRuntime.stopInputSending();
    (gameBus as any).emit('offline_return_to_main_menu_requested');
  }

  private configureWeaponPresentation(): void {
    this.weaponSystem.onFire((event) => {
      this.weaponPresentationSystem.handleFire(event);
    });

    // The animation sink.
    //
    // `WeaponSystem.emitAnimation` has been firing `equipClip` / `fireClip` /
    // `reloadClip` for every shot, reload and swap since those fields were
    // added to `WEAPON_PRESETS` — and every one of them was dropped, because
    // `emitAnimation` short-circuits when `animationSink` is null and nothing
    // ever set it. So the viewmodel held one static pose through a full reload.
    //
    // Bound here, next to the fire/hit subscriptions that already make this the
    // place where the presentation system is attached to the combat system.
    this.weaponSystem.setAnimationSink((playerId, weaponId, clip) => {
      this.weaponPresentationSystem.handleAnimationClip(playerId, weaponId, clip);
    });

    // The ABILITY animation sink, which was never set.
    //
    // `AbilitySystem.setAnimationSink` has existed as long as the
    // `animationSink` field, and all 40 ability templates declare an `animClip`
    // (`tome_cast`, `tome_summon`, `dash`, `roll`…). The sink was `null` the
    // whole time, so `if (ability.animClip && this.animationSink)` was false on
    // every cast and not one clip played. This is the same bug the weapon sink
    // above documents — `emitAnimation` short-circuiting on a null sink — on the
    // ability path, where it was never fixed because the sink was never reachable.
    //
    // The sink is set here, next to the weapon one, because this is the place
    // where the presentation system is attached to the combat systems. It goes
    // to `handleAbilityClip` rather than `handleAnimationClip` because that
    // method filters on the equipped WEAPON and an ability has no weapon.
    this.abilitySystem.setAnimationSink((casterId, _abilityId, clip) => {
      this.weaponPresentationSystem.handleAbilityClip(casterId, clip);
    });

    this.healthSystem.onDamage((event) => {
      const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!runtimePlayerId || event.targetId !== runtimePlayerId) {
        return;
      }

      const sourcePosition = this.resolveDamageSourcePosition(event.sourceId);
      const direction = sourcePosition ? this.resolveDamageDirection(sourcePosition) : null;
      this.hitFeedbackBridge.showDamageTaken(event.effectiveDamage, { direction });
    });

    this.weaponSystem.onHit((event) => {
      this.weaponPresentationSystem.handleImpact(event);
      if (event.damage <= 0) {
        return;
      }
      const targetPlayer = this.gameModeManager.getPlayer(event.targetId);
      if (targetPlayer && event.targetId !== this.worldRuntime.getActiveRuntimePlayerId() && this.mpClient.connected) {
        this.hitFeedbackBridge.showHitMarker(false);
      } else if (!targetPlayer && event.targetId) {
        // Hit an NPC/enemy — show hit marker in offline/horde mode too.
        this.hitFeedbackBridge.showHitMarker(false);
      }
    });

    // Show kill confirm when a dummy enemy is destroyed (pistol / shotgun kills in horde).
    (gameBus as any).on('DUMMY_DIED', (event: any) => {
      this.hitFeedbackBridge.showKillConfirm(event?.handle?.toString?.() ?? 'enemy');
    });

    (gameBus as any).on('ENTITY_HIT', (event: any) => {
      if (event?.abilityId !== 'ability_fireball') {
        return;
      }
      if (event.sourceId !== this.worldRuntime.getActiveRuntimePlayerId()) {
        return;
      }
      this.hitFeedbackBridge.showHitMarker(Boolean(event.killed));
    });

    (gameBus as any).on('ENTITY_KILLED', (event: any) => {
      if (event?.abilityId !== 'ability_fireball') {
        return;
      }
      if (event.killedBy !== this.worldRuntime.getActiveRuntimePlayerId()) {
        return;
      }
      this.hitFeedbackBridge.showKillConfirm(event.targetId);
    });
  }

  private configureToolbar(): void {
    const toolbarSystem = Engine.getToolbarSystem();
    if (!toolbarSystem) return;

    toolbarSystem.onActiveSlotChange((slot) => {
      const runtimeId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!runtimeId) return;
      if (this.mpClient.connected) {
        this.mpClient.sendLobbyAction('HELD_ITEM_SELECT', { itemId: slot.itemId ?? '' });
      }
      const combatKey = this.resolveToolbarCombatKey(slot.itemId);
      if (!combatKey) return;
      // Prefer the EXACT grid instance. The slot carries one, and with two
      // rifles in the bag only the instance-precise path equips the copy that
      // was actually smithed to +12. The definition-keyed fallback covers a
      // slot that has no instance yet (a freshly minted spawn weapon).
      if (slot.instanceId && this.weaponSystem.equipInstance(runtimeId, slot.instanceId, true, true)) {
        this.playerModelSystem.equipLocalAvatar(slot.itemId);
        return;
      }

      this.weaponSystem.equip(runtimeId, combatKey);
      this.playerModelSystem.equipLocalAvatar(slot.itemId);
    });

    /**
     * Toolbar cooldown overlay.
     *
     * WAS `slot.itemId === 'debug_fireball'` and nothing else, which meant the
     * developer tool was the only thing in the game that ever showed a cooldown.
     *
     * It now asks the ability system what is ARMED on the primary slot, which is
     * a deliberately different question from the one the fire path asks. The fire
     * path calls `resolveInput`, which SKIPS anything that cannot activate right
     * now — so an ability on cooldown returns "nothing is armed", and a provider
     * built on it could never draw the meter it exists to draw. The two questions
     * are separate on purpose and conflating them is what produced the original
     * bug.
     *
     * And it no longer names an equipment slot. It asked the item system for the
     * Spellbook's ability directly, which is the one lookup the data-driven
     * input path exists to remove — and it would have been wrong twice over,
     * because the armed map is the only place that knows what a PRESS would
     * actually do.
     *
     * Reported against EVERY toolbar slot while something is armed, because the
     * GAS slot is not in the toolbar at all — `ToolbarSystem` is fed exclusively
     * by the grid and cannot show a GAS item, so the toolbar is the only place
     * on screen where "something is on cooldown right now" could appear.
     */
    toolbarSystem.setCooldownProvider(() => {
      const runtimeId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!runtimeId) return 0;
      const armed = this.abilitySystem.getArmedAbilityId(runtimeId, 'primary');
      if (armed === null) return 0;
      return this.abilitySystem.getCooldownFraction(runtimeId, armed);
    });

    // Satchel fill bar above the toolbar: reads backpack fill from the GAS item
    // system, same source the HUD's satchel bar reads. Thunk discipline — 2-systems
    // stays below GAS, so the provider is called at tick time.
    toolbarSystem.setSatchelProvider(() => {
      const gasItems = Engine.getGasItemSystem();
      if (!gasItems) return null;
      const pid = Engine.getRuntimePlayerId();
      if (!pid) return null;
      const inv = gasItems.getInventory(pid);
      if (!inv) return null;
      return {
        fill:   inv.maxBackpackSize > 0 ? inv.backpack.length / inv.maxBackpackSize : 0,
        count:  inv.backpack.length,
        capacity: inv.maxBackpackSize,
      };
    });

    this.bindGrantRefresh();
    this.bindDropReconciliation();
  }

  /**
   * Makes the combat layer forget a weapon the grid has actually dropped.
   *
   * WHY THIS IS NEEDED — DROPPING THE LAST WEAPON LEFT IT IN HAND
   * ──────────────────────────────────────────────────────────────
   * `WeaponSystem` keeps its own `equippedInstanceId`, and nothing on any path
   * cleared it when an item left the bag. `InventoryGridManager.dropItem` spliced
   * the item out, pruned `equipment`, and called `_notify()`; `_notify` reaches
   * the toolbar, which rebuilt its slots and cleared the active one — but
   * `ToolbarSystem._activateSlot` REFUSES an empty slot (it warns "Cannot select
   * empty slot" and returns), so `activeSlotCallbacks` never fired, so the combat
   * layer was never told.
   *
   * The consequence was not cosmetic. `WeaponPresentationSystem.resolveHeldModelKey`
   * fell through to `weaponSystem.getEquipped()`, which still returned the dropped
   * pistol, so the view model stayed visible — and the player could still FIRE it,
   * because `WeaponSystem` still owned the instance, its ammo and its reserve.
   *
   * `WeaponSystem.removeWeapon` already exists for exactly this and already
   * handles the awkward part (if the removed weapon was held, equip a replacement
   * through `equipInstance` so the HUD and the view model agree, and so the
   * replacement owes the player its equip animation and network sync). It had
   * zero call sites — a correct function, never reached.
   *
   * BOUND TO `onDropCommitted`, NOT `onChange`. `dropItem` removes optimistically
   * and restores the previous inventory if the server refuses, calling `_notify()`
   * on the way out. Acting on `onChange` would unequip a weapon on a drop that was
   * rejected, and the revert cannot put it back because the consumer already acted.
   */
  private bindDropReconciliation(): void {
    const manager = Engine.getInventoryGridManager();
    if (!manager) return;

    manager.onDropCommitted((instanceId) => {
      const runtimeId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!runtimeId) return;

      // Only the HELD instance matters. `removeWeapon` already no-ops when the key
      // is not one it owns and re-equips a survivor when it is, so this is safe to
      // call for any committed drop — a gold coin does not disturb the loadout.
      if (this.weaponSystem.getEquippedInstance(runtimeId) !== instanceId) return;
      this.weaponSystem.removeWeapon(runtimeId, instanceId);
    });
  }

  /**
   * Re-derives the item→ability grant map whenever the GAS inventory changes what
   * is worn.
   *
   * WITHOUT THIS, EQUIPPING A SIGIL APPEARS TO WORK AND SILENTLY DOES NOT LAST.
   * The grant map is what stamps `sourceItemId` onto every projectile a cast
   * creates; a map that is stale simply stamps nothing, the ability still fires,
   * and the only thing the player discovers is that unequipping leaves the
   * orbiting wards behind. The zero-leak guarantee is not "sometimes".
   *
   * BOTH THE GRANT AND THE ORPHAN SWEEP LIVE INSIDE `syncItemGrants`, because
   * only the ability system can answer "which of these world objects were owned by
   * an item that is no longer worn" — it is the only thing that holds the
   * ownership keys. Doing the sweep here would mean re-deriving that map in a
   * second place, which is the duplication this whole layer exists to remove.
   *
   * Bound to `equipCallbacks` because that is the channel the item system already
   * publishes on, in BOTH directions — `equip` and `unequip` both fire it. A
   * subscription to equip alone would leave a map that revokes nothing.
   */
  private bindGrantRefresh(): void {
    const gasItems = Engine.getGasItemSystem();
    if (gasItems === null) return;
    gasItems.onEquipChange(({ playerId }) => {
      this.abilitySystem.syncItemGrants(playerId);
    });
  }

  private configureCombatResolvers(): void {
    this.weaponSystem.setFireContextResolver((playerId) => {
      if (playerId !== this.worldRuntime.getActiveRuntimePlayerId()) return null;
      const camera = Engine.getEngineCamera();
      if (!camera) return null;
      const forward = camera.getWorldDirection(new THREE.Vector3()).normalize();
      const localPlayer = this.worldRuntime.getLocalPlayerEntity();
      const playerPosition = localPlayer?.getPosition?.();
      const fireOrigin = playerPosition
        ? {
            x: playerPosition.x,
            y: playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
            z: playerPosition.z,
          }
        : { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      return {
        origin: fireOrigin,
        direction: { x: forward.x, y: forward.y, z: forward.z },
        // `'enemy'` was missing, and it is not an optional extra.
        //
        // This mask is threaded into `WeaponSystem.fire` and handed to BOTH
        // damage paths. The mesh raycast ignores it, so today the omission is
        // invisible — but the physics fallback in `fireHitscan` uses exactly
        // this list when no mesh resolver is installed, and with no `'enemy'` it
        // would sweep past every mob in the world and report a clean miss. The
        // list the fallback would have substituted on its own
        // (`?? ['enemy', 'player', 'environment']`) is dead code, because this
        // mask is always non-null.
        //
        // Every dummy registers a physics body with `layer: 'enemy'` and radius
        // 0.42 precisely so that a bullet can find it
        // (`DummyEnemySystem.createVisualEntity`). So `'enemy'` is not a
        // guess: it is the layer the codebase already gives every mob, and the
        // one that would let a shot hit a mob whose mesh is not in the scene
        // graph.
        layerMask: ['enemy', 'player', 'world', 'environment'],
      };
    });

    this.weaponSystem.setHitscanResolver((playerId, _weaponId, origin, direction, range) => {
      if (playerId !== this.worldRuntime.getActiveRuntimePlayerId()) return null;

      const raycaster = new THREE.Raycaster(
        new THREE.Vector3(origin.x, origin.y, origin.z),
        new THREE.Vector3(direction.x, direction.y, direction.z).normalize(),
        0,
        range,
      );

      const targets: THREE.Object3D[] = [];
      Engine.getEngineScene()?.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        const stampedPlayerId = object.userData.playerId ?? object.parent?.userData?.playerId;
        if (stampedPlayerId === this.worldRuntime.getActiveRuntimePlayerId()) return;
        targets.push(object);
      });

      // Non-recursive: `targets` already holds every mesh in the scene, so
      // testing them directly covers every shootable without descending
      // into sprite children (which need `raycaster.camera` set).
      const intersections = raycaster.intersectObjects(targets, false);
      for (const hit of intersections) {
        const entityId = this.resolveCombatTargetId(hit.object);
        if (!entityId || entityId === this.worldRuntime.getActiveRuntimePlayerId()) continue;
        if (!this.isValidCombatTarget(entityId)) continue;
        return {
          entityId,
          point: { x: hit.point.x, y: hit.point.y, z: hit.point.z },
        };
      }

      return null;
    });

    // Zone resolution for the world path. The engine's own zones need hurt-boxes,
    // which only the arena registers; out here the target's rendered bounds are
    // the only honest answer, and they are read from the same `entity_<id>` root
    // the renderer rebinds against.
    this.weaponSystem.setHitLocationResolver((entityId, point) =>
      resolveEntityHitLocation(Engine.getEngineScene(), entityId, point),
    );
  }

  private isValidCombatTarget(entityId: string): boolean {
    if (entityId === this.worldRuntime.getActiveRuntimePlayerId()) return false;
    return !!this.healthSystem.get(entityId);
  }

  private createCombatSystem() {
    return {
      enable: () => {
        this.combatEnabled = true;
      },
      disable: () => {
        this.combatEnabled = false;
      },
      update: () => {},
      handlePointerDown: (event: MouseEvent): boolean => {
        const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
        console.log('[CombatSystem] handlePointerDown', {
          button: event.button,
          combatEnabled: this.combatEnabled,
          runtimePlayerId,
          isDead: this.worldRuntime.getLocalPlayerBootstrapCoordinator().isLocalPlayerDead(),
        });
        if (event.button !== 0 || !this.combatEnabled || !runtimePlayerId || this.worldRuntime.getLocalPlayerBootstrapCoordinator().isLocalPlayerDead()) {
          console.log('[CombatSystem] Early return from handlePointerDown');
          return false;
        }
        const camera = Engine.getEngineCamera();

        // ── What this press does ───────────────────────────────────────────
        //
        // NO BRANCHES. The handler asks the ability system which slot the press
        // belongs to and what the highest-priority armable thing on it is, and
        // acts on the answer. It does not know that spells exist, that a
        // "spellbook" exists, or what priority either of them has.
        //
        // It used to, and the shape of the old code is why the next item was
        // expensive to add: `const gasAbilityId = ...getActiveAbilityId(id,
        // 'Spellbook')`, then a hardcoded cast, then the weapon. Four more
        // categories — passive trinket, sprint, bound consumable, secondary on the
        // same button — meant four more branches in the file that routes every
        // click in the game.
        //
        // `resolveInput` also decides the FALLTHROUGH, and that is the part worth
        // having here rather than at the call site: when the best thing on the
        // slot cannot activate right now, it answers "weapon". So an ability on
        // a twelve-second cooldown does not eat the gunshot, and that is a
        // property of one function instead of a rule the caller has to remember.
        const resolution = this.abilitySystem.resolveInput(runtimePlayerId, 'primary');

        if (resolution.kind === 'ability') {
          if (camera === null) return false;
          const direction = new THREE.Vector3();
          camera.getWorldDirection(direction);
          const cast = this.abilitySystem.activateAbility(
            runtimePlayerId,
            resolution.abilityId,
            { x: camera.position.x, y: camera.position.y, z: camera.position.z },
            { x: direction.x, y: direction.y, z: direction.z },
            ['player', 'world', 'environment'],
          );
          if (cast) return true;
          // A REFUSED cast falls through rather than swallowing the click. It
          // should be unreachable — `resolveInput` just checked the same gates —
          // and it is handled anyway because the alternative is a click that does
          // nothing at all, which reads as a dropped input rather than as a rule.
        }

        const toolbarSystem = Engine.getToolbarSystem();
        const activeSlot = toolbarSystem?.getActiveSlot();
        if (activeSlot?.itemId === 'debug_fireball') {
          if (!camera) return false;
          const direction = new THREE.Vector3();
          camera.getWorldDirection(direction);
          console.log('[CombatSystem] Firing fireball');
          return this.abilitySystem.activateAbility(
            runtimePlayerId,
            'ability_fireball',
            { x: camera.position.x, y: camera.position.y, z: camera.position.z },
            { x: direction.x, y: direction.y, z: direction.z },
            ['player', 'world', 'environment'],
          );
        }
        if (!this.syncToolbarWeaponSelection(runtimePlayerId)) {
          return false;
        }
        console.log('[CombatSystem] Firing weapon');
        return this.weaponSystem.fire(runtimePlayerId);
      },
      handleKeyDown: (event: KeyboardEvent): boolean => {
        const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
        if (!this.combatEnabled || !runtimePlayerId) return false;
        // Continuous zoom. Each press (and each key-repeat while held) nudges the
        // boom; the settings value is persisted by the coordinator.
        if (isActionBindingActive(event, 'camera_zoom_in')) {
          this.worldRuntime.adjustCameraBoom(0.5);
          return true;
        }
        if (isActionBindingActive(event, 'camera_zoom_out')) {
          this.worldRuntime.adjustCameraBoom(-0.5);
          return true;
        }
        if (isActionBindingActive(event, 'reload')) {
          return this.tryManualReload(runtimePlayerId);
        }
        for (let slot = 1; slot <= 9; slot += 1) {
          if (isActionBindingActive(event, `slot_${slot}`)) {
            return this.inventorySystem.equipSlot(runtimePlayerId, slot - 1);
          }
        }
        return false;
      },
      handleWheel: (event: WheelEvent): boolean => {
        const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
        if (!this.combatEnabled || !runtimePlayerId) return false;
        const direction = event.deltaY > 0 ? 1 : -1;
        return this.inventorySystem.quickSwap(runtimePlayerId, direction);
      },
    };
  }

  private updateServerStatusMonitor(dt: number): void {
    const mode = getRuntimePerformanceMode();
    if (mode === RuntimePerformanceMode.RELEASE) return;
    this.serverStatusAccumulator += dt;
    const interval = mode === RuntimePerformanceMode.DEV ? 0 : 2;
    if (this.serverStatusAccumulator < interval) return;
    this.serverStatusAccumulator = 0;
    this.runtimeDiagnosticsCoordinator.update(dt);
  }

  private updateWeaponOversight(): void {
    const mode = getRuntimePerformanceMode();
    if (mode === RuntimePerformanceMode.RELEASE) return;
    const now = performance.now();
    const interval = mode === RuntimePerformanceMode.DEV ? 250 : 1000;
    if (now - this.lastWeaponDiagnosticsWriteAt < interval) return;
    this.lastWeaponDiagnosticsWriteAt = now;
    this.stateManager.set('diagnostics.weapons', {
      ...this.weaponSystem.getDiagnostics(),
      presentation: this.weaponPresentationSystem.getDiagnostics(),
    });
  }

  private configureAbilityMovementIntegration(): void {
    this.abilitySystem.setMovementIntentSink((casterId, _abilityId, intent) => {
      const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
      if (!runtimePlayerId || casterId !== runtimePlayerId) return;
      if (this.mpClient.connected && this.multiplayerRuntime.isGameplaySessionActive()) return;
      this.networkSyncSystem.queueMovementIntent(casterId, this.toNetworkMovementIntent(intent));
    });
  }

  private toNetworkMovementIntent(intent: AbilityMovementIntent) {
    return {
      horizontalImpulse: intent.horizontalImpulse,
      direction: {
        x: intent.direction.x,
        y: 0,
        z: intent.direction.z,
      },
      jump: false,
      crouch: false,
    };
  }

  private updateCharacterSystems(dt: number): void {
    try {
      this.characterActorSystem.update(dt);
    } catch (error) {
      console.error('[RuntimeAuxiliaryAssembly] Character actor update bridge failed', error);
    }

    try {
      this.runtimeMetricsReporterRef()?.update(dt);
    } catch (error) {
      console.error('[RuntimeAuxiliaryAssembly] Character runtime metrics update failed', error);
    }

    const mode = getRuntimePerformanceMode();
    if (mode === RuntimePerformanceMode.RELEASE) return;
    const interval = mode === RuntimePerformanceMode.DEV ? 0.25 : 1.0;
    this.gameplayDiagnosticsAccumulator += dt;
    if (this.gameplayDiagnosticsAccumulator >= interval) {
      this.gameplayDiagnosticsAccumulator = 0;
      try {
        this.stateManager.set('diagnostics.characters', {
          actorRuntime: this.characterActorSystem.getDiagnostics(),
          worldObjectAuthority: this.worldObjectAuthorityDiagnostics(),
          runtimeMetrics: this.runtimeMetricsReporterRef()?.getLastSample() ?? null,
        });
      } catch (error) {
        console.error('[RuntimeAuxiliaryAssembly] Character diagnostics update failed', error);
      }
    }
  }

  private updatePlayerModelSystem(dt: number): void {
    try {
      this.playerModelSystem.update(dt);
    } catch (error) {
      console.error('[RuntimeAuxiliaryAssembly] Player model update bridge failed', error);
    }
  }

  private updateHud(dt: number): void {
    const mode = getRuntimePerformanceMode();
    const hudInterval = mode === RuntimePerformanceMode.DEV ? 0.1 : 0.2;
    this.hudSyncAccumulator += dt;
    if (this.multiplayerRuntime.isGameplaySessionActive()) {
      if (this.hudSyncAccumulator >= hudInterval) {
        this.hudSyncAccumulator = 0;
        const activeGameMode = this.getActiveGameModeName();
        if (this.shouldRenderGenericRoundHud(activeGameMode)) {
          const round = this.gameModeManager.getRound();
          const local = this.gameModeManager.getPlayer(this.worldRuntime.getActiveRuntimePlayerId() ?? '');
          this.gameHUD.setRoundState(
            round.timeRemainingMs,
            round.killLimit,
            local?.kills ?? 0,
            local?.deaths ?? 0,
            round.roundNumber,
          );
        } else {
          this.gameHUD.setRoundState(0, 0, 0, 0, 0);
        }

        // Reuse scratch array to avoid per-update allocation
        const players = this.gameModeManager.getPlayers();
        const scratch = this._hudPlayerScratch;
        scratch.length = players.length;
        for (let i = 0; i < players.length; i++) {
          const p = players[i];
          const displayName = this.getHudDisplayName(p.id, p.name, activeGameMode);
          if (scratch[i]) {
            scratch[i].name = displayName;
            scratch[i].hp = p.health;
          } else {
            scratch[i] = { name: displayName, hp: p.health };
          }
        }
        this.gameHUD.setPlayerList(scratch);
      }
    }

    if (this.stateManager.getRaw('ui.hud.mode') === 'editor') {
      const entityCount = Engine.getEntityManager()?.getEntityCount() ?? 0;
      if (entityCount !== this.lastHudEntityCount) {
        this.lastHudEntityCount = entityCount;
        this.gameHUD.setEntityCount(entityCount);
      }
    }

    // ── Crosshair spread: one state, two consumers ───────────────────────────
    // The HUD does not import movement or weapon state (two more owners of each
    // number); the runtime owns the one state and publishes the gap to the
    // reticle and the cone to the weapon. Speed comes from the same resolved
    // movement state the prediction uses, and the fire signal is the weapon's
    // own recoil impulse.
    const movementState = this.networkSyncSystem.getLocalResolvedMovementState();
    const planarSpeed = movementState
      ? Math.hypot(movementState.velocity.x, movementState.velocity.z)
      : 0;
    const spread = advanceCrosshairSpread(this.crosshairSpreadState, {
      planarSpeed01: planarSpeed / Math.max(0.001, PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED),
      firing: this.weaponPresentationSystem.getRecoil01(),
      ads: this.weaponPresentationSystem.isAdsActive(),
      airborne: movementState?.isAirborne ?? false,
      dt,
    });
    this.gameHUD.setCrosshairGapPx(spread.gapPx);
    this.weaponSystem.setDynamicSpread(spread.spreadRadians);

    this.gameHUD.update(dt);
    this.driftBombController?.update(dt);
  }

  private updateGameplaySystems(dt: number): void {
    if (!this.gameplayRuntimeActive) {
      return;
    }
    this.worldRuntime.update(dt);
    this.runtimeSimulationDirector.beginFrame(dt);
    // Reuse collections instead of allocating fresh Map / Set every frame
    const entityPositions = this._entityPositions;
    const playerIds = this._playerIds;
    entityPositions.clear();
    playerIds.clear();

    const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
    const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
    if (localTransform && runtimePlayerId) {
      const existing = entityPositions.get(runtimePlayerId);
      if (existing) {
        existing.x = localTransform.position.x;
        existing.y = localTransform.position.y;
        existing.z = localTransform.position.z;
      } else {
        entityPositions.set(runtimePlayerId, {
          x: localTransform.position.x,
          y: localTransform.position.y,
          z: localTransform.position.z,
        });
      }
      playerIds.add(runtimePlayerId);
    }

    const entityManager = Engine.getEntityManager();
    for (const entity of entityManager?.getEntities() ?? []) {
      entityPositions.set(entity.id, entity.getPosition());
    }

    for (const playerId of this.playerModelSystem.getPlayerIds()) {
      const group = this.playerModelSystem.getGroup(playerId);
      if (group) {
        const existing = entityPositions.get(playerId);
        if (existing) {
          existing.x = group.position.x;
          existing.y = group.position.y;
          existing.z = group.position.z;
        } else {
          entityPositions.set(playerId, { x: group.position.x, y: group.position.y, z: group.position.z });
        }
        playerIds.add(playerId);
      }
    }

    this.healthSystem.update(dt);
    this.weaponSystem.update(dt, entityPositions);
    this.abilitySystem.update(dt, entityPositions);
    // THE EFFECT SYSTEM TICK.
    //
    // This call did not exist, and nothing else called it either. `EffectSystem`
    // was constructed, registered, applied-to and READ from — every one of the
    // four things that make a system look alive — while the one call that makes
    // it do its job was never made, so every Duration effect in the game was
    // permanent and no DoT ever dealt a tick:
    //
    //   · `status_burning` (−5 hp / 0.5 s / 4 s) never dealt anything. The
    //     damage was `_fireTick`'s, and `_fireTick` runs from `update`.
    //   · `status_rooted` rooted FOREVER. That is not a missing feature, it is a
    //     soft-lock: `buildLocalStatusMovementModifier` reads the same effect to
    //     decide whether the player may move, and one root effect made the player
    //     unable to move for the rest of the session, with no error anywhere.
    //   · `buff_shielded` (+80 shield / 10 s) was a permanent +80 shield.
    //
    // AFTER the ability system, not before: effects applied by THIS frame's cast
    // should not lose a tick to it, and `expireCallbacks` reading state the cast
    // is still writing is the other order's bug.
    //
    // Guarded with `?.` because the effect system is optional in the engine
    // registry — a headless or partial bootstrap has no gas effect system, and
    // "not present" must not take the frame down with it.
    Engine.getGasEffectSystem()?.update(dt);
    this.updateStatusMovementAuthority(runtimePlayerId);
    this.inventorySystem.update(dt, entityPositions, playerIds);
    this.prefabSystem.update(dt);
    this.runtimeSimulationDirector.drainQueuedWork();

    if (runtimePlayerId && this.autoHealthChannelSync && !this.mpClient.connected) {
      this.worldRuntime.syncGasVitalsFromHealth(runtimePlayerId);
    }

    if (runtimePlayerId) {
      this.syncAdaptiveRuntimeState(runtimePlayerId);
    }
  }

  private syncAdaptiveRuntimeState(playerId: string): void {
    const vitals = this.healthSystem.get(playerId);
    const health = vitals?.hp ?? 100;
    const maxHealth = vitals?.maxHp ?? 100;
    const shield = vitals?.shield ?? 0;
    const activeGameMode = this.getActiveGameModeName() ?? 'freeplay';
    this.adaptiveRuntime.syncRuntimeState({
      playerId,
      health,
      maxHealth,
      shield,
      activeGameMode,
    });
  }

  private getActiveGameModeName(): string | null {
    const activeGameMode = this.stateManager.getRaw('game.mode');
    return typeof activeGameMode === 'string' && activeGameMode.length > 0 ? activeGameMode : null;
  }

  private shouldRenderGenericRoundHud(activeGameMode: string | null): boolean {
    return activeGameMode === 'ffa' || activeGameMode === 'round';
  }

  private getHudDisplayName(playerId: string, fallbackName: string, activeGameMode: string | null): string {
    if (playerId !== OFFLINE_LOCAL_PLAYER_ID) {
      return fallbackName;
    }

    switch (activeGameMode) {
      case 'drift_bomb':
        return 'Drift Bomb';
      case 'sandbox':
        return 'Sandbox';
      case 'horde':
        return 'Horde';
      case 'freeplay':
        return 'Freeplay';
      default:
        return fallbackName;
    }
  }

  private updateStatusMovementAuthority(runtimePlayerId: string | null): void {
    if (this.statusMovementTrackedPlayerId && this.statusMovementTrackedPlayerId !== runtimePlayerId) {
      this.networkSyncSystem.setDerivedStatusMovementModifier(this.statusMovementTrackedPlayerId, null);
      this.networkSyncSystem.setDebugStatusMovementModifier(this.statusMovementTrackedPlayerId, null);
    }
    this.statusMovementTrackedPlayerId = runtimePlayerId;
    if (!runtimePlayerId) {
      if (this.statusMovementTrackedPlayerId) {
        this.networkSyncSystem.setMovementFeelDebugConfig(this.statusMovementTrackedPlayerId, null);
      }
      this.statusMovementDebugSnapshot = this.buildStatusMovementDebugState(null);
      return;
    }

    this.syncMovementFeelDebugOverride(runtimePlayerId);

    const gameplayActive = this.multiplayerRuntime.isGameplaySessionActive();
    if (this.mpClient.connected && gameplayActive) {
      this.networkSyncSystem.setDerivedStatusMovementModifier(runtimePlayerId, null);
      this.syncNetworkStatusMovementDebugOverride(runtimePlayerId);
    } else {
      this.syncLocalDerivedStatusMovementModifier(runtimePlayerId);
      this.syncLocalDebugStatusMovementOverride(runtimePlayerId);
      this.clearNetworkStatusMovementDebugOverride();
    }

    this.statusMovementDebugSnapshot = this.buildStatusMovementDebugState(runtimePlayerId);
    this.logStatusMovementDebugFrame(runtimePlayerId);
  }

  private flushStatusMovementDebugState(): void {
    const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
    if (!runtimePlayerId) {
      if (this.statusMovementTrackedPlayerId) {
        this.networkSyncSystem.setMovementFeelDebugConfig(this.statusMovementTrackedPlayerId, null);
      }
      this.statusMovementDebugSnapshot = this.buildStatusMovementDebugState(null);
      return;
    }

    this.syncMovementFeelDebugOverride(runtimePlayerId);

    const gameplayActive = this.multiplayerRuntime.isGameplaySessionActive();
    if (this.mpClient.connected && gameplayActive) {
      this.networkSyncSystem.setDerivedStatusMovementModifier(runtimePlayerId, null);
      this.syncNetworkStatusMovementDebugOverride(runtimePlayerId);
    } else {
      this.syncLocalDerivedStatusMovementModifier(runtimePlayerId);
      this.syncLocalDebugStatusMovementOverride(runtimePlayerId);
      this.clearNetworkStatusMovementDebugOverride();
    }

    this.statusMovementDebugSnapshot = this.buildStatusMovementDebugState(runtimePlayerId);
    this.logStatusMovementDebugFrame(runtimePlayerId);
  }

  private syncLocalDerivedStatusMovementModifier(runtimePlayerId: string): void {
    const statusModifier = this.buildLocalStatusMovementModifier(runtimePlayerId);
    const mountMultiplier = this.buildMountSpeedMultiplier();

    // No mount: the status modifier stands on its own, exactly as before.
    if (mountMultiplier === null) {
      this.networkSyncSystem.setDerivedStatusMovementModifier(runtimePlayerId, statusModifier);
      return;
    }

    // Mounted. The two are COMPOSED, not min-ed: a status is a reduction and a
    // mount is a multiplier, and `min(0.5, 2.5)` would make a mount stop working
    // the moment anyone chilled you. Composing them here rather than folding them
    // into `buildLocalStatusMovementModifier` keeps that rule visible instead of
    // buried in the status switch.
    const combined = {
      blockMovement: statusModifier?.blockMovement,
      // A root is still a root: a rooted rider cannot ride out of it. The block
      // survives the mount because the mount multiplies SPEED, not the block —
      // which is the same rule the server composes by, and the two agreeing is
      // what stops the prediction from drifting.
      speedMultiplier: (statusModifier?.speedMultiplier ?? 1) * mountMultiplier,
    };

    // Publish when EITHER half changed anything, and "changed" is a band around
    // 1 rather than a floor. A floor reads correctly for a reduction (chilled at
    // 0.5 < 0.999 → publish) and silently drops every multiplier above 1, which
    // is exactly what a mount is: the client would predict a strider's 2.5×
    // speed as no modifier at all, and the server's 2.5× would read as a
    // rubber-band. The server's `buildStatusMovementModifier` composes the same
    // band for the same reason — the two sides had the identical bug, in
    // opposite directions, at the same time.
    const speedChanged = Math.abs(combined.speedMultiplier - 1) >= 0.001;
    this.networkSyncSystem.setDerivedStatusMovementModifier(
      runtimePlayerId,
      combined.blockMovement !== undefined || speedChanged ? combined : null,
    );
  }

  private syncLocalDebugStatusMovementOverride(runtimePlayerId: string): void {
    this.networkSyncSystem.setDebugStatusMovementModifier(
      runtimePlayerId,
      this.buildDebugStatusMovementModifier(runtimePlayerId),
    );
  }

  private syncNetworkStatusMovementDebugOverride(runtimePlayerId: string): void {
    this.networkSyncSystem.setDebugStatusMovementModifier(runtimePlayerId, null);

    if (!this.shouldUseAuthoritativeStatusMovementDebugMode()) {
      this.clearNetworkStatusMovementDebugOverride();
      return;
    }

    const payload = {
      rooted: this.statusMovementDebugConfig.rooted,
      chilled: this.statusMovementDebugConfig.chilled,
      electrocuted: this.statusMovementDebugConfig.electrocuted,
      speedMultiplier: this.statusMovementDebugConfig.speedMultiplier,
      impulseMagnitude: this.statusMovementDebugConfig.impulseMagnitude,
    };
    const signature = JSON.stringify(payload);
    if (signature === this.statusMovementDebugLastNetworkSignature) {
      return;
    }

    this.mpClient.sendGameplayCommand('debug_set_status_movement', payload);
    this.statusMovementDebugLastNetworkSignature = signature;
  }

  private clearNetworkStatusMovementDebugOverride(): void {
    if (!this.statusMovementDebugLastNetworkSignature || !this.mpClient.connected) {
      this.statusMovementDebugLastNetworkSignature = null;
      return;
    }

    this.mpClient.sendGameplayCommand('debug_set_status_movement', {
      rooted: false,
      chilled: false,
      electrocuted: false,
      speedMultiplier: this.statusMovementDebugConfig.speedMultiplier,
      impulseMagnitude: 0,
    });
    this.statusMovementDebugLastNetworkSignature = null;
  }

  private buildLocalStatusMovementModifier(runtimePlayerId: string): StatusMovementModifier | null {
    const effectSystem = Engine.getGasEffectSystem();
    if (!effectSystem) return null;

    let blockMovement = false;
    let speedMultiplier = 1;
    for (const effect of effectSystem.getActiveEffects(runtimePlayerId)) {
      switch (effect.templateId) {
        case 'status_rooted':
          blockMovement = true;
          speedMultiplier = 0;
          break;
        case 'status_chilled':
          speedMultiplier = Math.min(speedMultiplier, 0.5);
          break;
        case 'status_electrocuted':
          blockMovement = true;
          speedMultiplier = 0;
          break;
        default:
          break;
      }
    }

    if (!blockMovement && speedMultiplier >= 0.999) {
      return null;
    }

    return {
      blockMovement: blockMovement || undefined,
      speedMultiplier,
    };
  }

  /**
   * The riding speed multiplier, or null when the player is not mounted.
   *
   * THE SAME READ THE SERVER MAKES
   * ------------------------------
   * `getMountedSpeedMultiplier` is shared-contracts for exactly this: the server
   * composes the mount's `baseSpeedMult` into its own authoritative modifier, and
   * this is the client's prediction of the same composition. Two runtimes reading
   * one table is the only way the two agree, and a disagreement here is a player
   * who is rubber-banded on every step they take while mounted.
   *
   * Returned SEPARATELY from the status modifier rather than folded in, because
   * the composition rule differs: a status is a reduction (`min`), a mount is a
   * multiplier (`×`). Folding them into one loop would make a chilled strider
   * the speed of a chilled pedestrian instead of the speed of a chilled mount.
   */
  private buildMountSpeedMultiplier(): number | null {
    const mountSystem = this.mountSystem;
    if (!mountSystem || !mountSystem.isMounted()) return null;

    const multiplier = getMountedSpeedMultiplier(mountSystem.getVariant());
    // A null multiplier means "no mount" to the caller. A mount that resolves to
    // 1 (an unknown variant) is deliberately returned as null too: composing a ×1
    // would change nothing and would allocate a modifier object per frame for a
    // player riding something this build cannot describe.
    return multiplier > 1 ? multiplier : null;
  }

  private buildDebugStatusMovementModifier(runtimePlayerId: string): StatusMovementModifier | null {
    if (!this.hasAnyStatusMovementDebugFlags() || !this.isStatusMovementDebugRuntimeAllowed()) {
      return null;
    }

    const modifier: StatusMovementModifier = {};
    if (this.statusMovementDebugConfig.rooted) {
      modifier.blockMovement = true;
      modifier.speedMultiplier = 0;
    }
    if (this.statusMovementDebugConfig.chilled) {
      modifier.speedMultiplier = modifier.speedMultiplier === undefined
        ? this.statusMovementDebugConfig.speedMultiplier
        : Math.min(modifier.speedMultiplier, this.statusMovementDebugConfig.speedMultiplier);
    }
    if (this.statusMovementDebugConfig.electrocuted) {
      modifier.blockMovement = true;
      modifier.speedMultiplier = 0;
      if (this.statusMovementDebugConfig.impulseMagnitude > 0) {
        modifier.impulseOverride = this.buildDebugImpulseOverride(runtimePlayerId, this.statusMovementDebugConfig.impulseMagnitude);
      }
    }

    return modifier.blockMovement || modifier.speedMultiplier !== undefined || modifier.impulseOverride
      ? modifier
      : null;
  }

  private buildDebugImpulseOverride(runtimePlayerId: string, magnitude: number) {
    const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
    const fallbackRotation = this.worldRuntime.getLocalPlayerEntity()?.getRotation();
    const yaw = runtimePlayerId === this.worldRuntime.getActiveRuntimePlayerId()
      ? localTransform?.rotation.y ?? fallbackRotation?.y ?? 0
      : fallbackRotation?.y ?? 0;
    return {
      x: Math.sin(yaw) * magnitude,
      y: 0,
      z: Math.cos(yaw) * magnitude,
    };
  }

  private shouldUseAuthoritativeStatusMovementDebugMode(): boolean {
    return this.statusMovementDebugConfig.networkSimulation
      && this.hasAnyStatusMovementDebugFlags()
      && this.isStatusMovementDebugRuntimeAllowed()
      && this.mpClient.connected
      && this.multiplayerRuntime.isGameplaySessionActive();
  }

  private getStatusMovementDebugMode(): 'disabled' | 'local' | 'authoritative' {
    if (!this.hasAnyStatusMovementDebugFlags() || !this.isStatusMovementDebugRuntimeAllowed()) {
      return 'disabled';
    }
    return this.shouldUseAuthoritativeStatusMovementDebugMode() ? 'authoritative' : 'local';
  }

  private hasAnyStatusMovementDebugFlags(): boolean {
    return this.statusMovementDebugConfig.rooted
      || this.statusMovementDebugConfig.chilled
      || this.statusMovementDebugConfig.electrocuted;
  }

  private isStatusMovementDebugRuntimeAllowed(): boolean {
    const mode = getRuntimePerformanceMode();
    return mode !== RuntimePerformanceMode.RELEASE && mode !== RuntimePerformanceMode.CAPTURE;
  }

  private logStatusMovementDebugFrame(runtimePlayerId: string): void {
    if (!this.statusMovementDebugConfig.logEachFrame || !this.isStatusMovementDebugRuntimeAllowed()) return;

    const snapshot = this.statusMovementDebugSnapshot ?? this.buildStatusMovementDebugState(runtimePlayerId);

    for (const playerState of snapshot.players) {
      if (!this.hasAnyStatusMovementDebugFlags()
        && !playerState.hasResolved
        && !playerState.hasMovementIntent) {
        continue;
      }

      console.log([
        '[MovementDebug]',
        `player=${playerState.playerId}`,
        `entity=${playerState.entityId || 'n/a'}`,
        `network=${playerState.networkEntityId || 'n/a'}`,
        `movementDelta=${playerState.hasMovementDelta ? playerState.movementDelta.toFixed(3) : 'initial'}`,
        `mode=${snapshot.mode}`,
        `hasAuthoritative=${playerState.hasAuthoritative}`,
        `hasLocal=${playerState.hasLocal}`,
        `hasDebug=${playerState.hasDebug}`,
        `hasResolved=${playerState.hasResolved}`,
        `Authoritative Snapshot=${JSON.stringify(playerState.authoritative)}`,
        `Local Derived=${JSON.stringify(playerState.local)}`,
        `Debug Override=${JSON.stringify(playerState.debug)}`,
        `Resolved Output=${JSON.stringify(playerState.resolved)}`,
        `movementIntent=${JSON.stringify(playerState.movementIntent)}`,
      ].join('\n'));
    }
  }

  private collectStatusMovementDebugSourceStates(runtimePlayerId: string | null): StatusMovementDebugSourceState[] {
    const localStates = this.networkSyncSystem.getAllMovementAuthorityDebugStates();
    const seenPlayerIds = new Set(localStates.map((state) => state.playerId).filter((playerId): playerId is string => typeof playerId === 'string'));
    const remoteStates = this.playerModelSystem.getMovementDebugStates()
      .filter((state) => !seenPlayerIds.has(state.playerId));
    return [...localStates, ...remoteStates].sort((left, right) => {
      if (left.playerId === runtimePlayerId) return -1;
      if (right.playerId === runtimePlayerId) return 1;
      return String(left.playerId ?? '').localeCompare(String(right.playerId ?? ''));
    });
  }

  private buildStatusMovementDebugState(runtimePlayerId: string | null): StatusMovementDebugState {
    const sourceStates = this.collectStatusMovementDebugSourceStates(runtimePlayerId);
    const players = sourceStates
      .map((state) => this.toResolvedDebugMovementState(state, this.computeMovementDelta(state)));
    this.recordMovementDeltaPositions(sourceStates);
    return {
      config: { ...this.statusMovementDebugConfig },
      mode: this.getStatusMovementDebugMode(),
      connected: this.mpClient.connected,
      gameplayActive: this.multiplayerRuntime.isGameplaySessionActive(),
      selectedPlayerId: players.find((player) => player.playerId === (runtimePlayerId ?? ''))?.playerId
        ?? players[0]?.playerId
        ?? '',
      movementFeel: this.buildMovementFeelDebugState(runtimePlayerId),
      players,
    };
  }

  private syncMovementFeelDebugOverride(runtimePlayerId: string): void {
    this.networkSyncSystem.setMovementFeelDebugConfig(runtimePlayerId, this.buildMovementFeelDebugConfig());
  }

  private buildMovementFeelDebugConfig(): MovementFeelDebugConfig | null {
    const config: MovementFeelDebugConfig = {
      speedMultiplier: this.statusMovementDebugConfig.feelSpeedMultiplier,
      accelerationMultiplier: this.statusMovementDebugConfig.feelAccelerationMultiplier,
      frictionMultiplier: this.statusMovementDebugConfig.feelFrictionMultiplier,
      floatiness: this.statusMovementDebugConfig.feelFloatiness,
      airControlEnabled: this.statusMovementDebugConfig.feelAirControlEnabled,
    };

    return config.speedMultiplier === DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.speedMultiplier
      && config.accelerationMultiplier === DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.accelerationMultiplier
      && config.frictionMultiplier === DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.frictionMultiplier
      && config.floatiness === DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.floatiness
      && config.airControlEnabled === DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG.airControlEnabled
      ? null
      : config;
  }

  private buildMovementFeelDebugState(runtimePlayerId: string | null): MovementFeelDebugState {
    const tuningState = this.networkSyncSystem.getMovementTuningDebugState(runtimePlayerId ?? undefined);
    const nonAuthoritative = this.mpClient.connected && this.multiplayerRuntime.isGameplaySessionActive();
    return {
      authorityLabel: tuningState.hasDebugOverride
        ? (nonAuthoritative ? 'local debug override [non-authoritative multiplayer preview]' : 'local debug override [authoritative local runtime]')
        : 'locked baseline [authoritative defaults]',
      live: tuningState.live,
      hasDebugOverride: tuningState.hasDebugOverride,
      hooks: tuningState.hooks,
    };
  }

  private toResolvedDebugMovementState(
    state: StatusMovementDebugSourceState,
    movementDelta: { value: number; active: boolean },
  ): ResolvedDebugMovementState {
    const authoritative = this.normalizeDebugModifier(state.statusMovementModifier);
    const local = this.normalizeDebugModifier(state.derivedStatusMovementModifier);
    const debug = this.normalizeDebugModifier(state.debugStatusMovementModifier);
    const resolved = this.normalizeDebugModifier(state.effectiveStatusMovementModifier);
    return {
      playerId: state.playerId ?? '',
      entityId: state.entityId ?? '',
      networkEntityId: state.networkEntityId ?? '',
      movementDelta: movementDelta.value,
      hasMovementDelta: movementDelta.active,
      authoritative,
      local,
      debug,
      resolved,
      hasAuthoritative: this.hasModifierValues(authoritative),
      hasLocal: this.hasModifierValues(local),
      hasDebug: this.hasModifierValues(debug),
      hasResolved: this.hasModifierValues(resolved),
      movementIntent: this.normalizeDebugMovementIntent(state.movementIntent),
      hasMovementIntent: this.hasMovementIntentValues(state.movementIntent),
    };
  }

  private computeMovementDelta(state: StatusMovementDebugSourceState): { value: number; active: boolean } {
    if (!state.playerId || !state.currentPosition) {
      return { value: 0, active: false };
    }

    const previous = this.statusMovementDebugLastPositions.get(state.playerId);
    if (!previous) {
      return { value: 0, active: false };
    }

    return {
      value: Math.hypot(
        state.currentPosition.x - previous.x,
        state.currentPosition.z - previous.z,
      ),
      active: true,
    };
  }

  private recordMovementDeltaPositions(sourceStates: StatusMovementDebugSourceState[]): void {
    const livePlayerIds = new Set<string>();
    for (const state of sourceStates) {
      if (!state.playerId || !state.currentPosition) continue;
      livePlayerIds.add(state.playerId);
      this.statusMovementDebugLastPositions.set(state.playerId, {
        x: state.currentPosition.x,
        y: state.currentPosition.y,
        z: state.currentPosition.z,
      });
    }

    for (const playerId of [...this.statusMovementDebugLastPositions.keys()]) {
      if (!livePlayerIds.has(playerId)) {
        this.statusMovementDebugLastPositions.delete(playerId);
      }
    }
  }

  private normalizeDebugModifier(modifier: StatusMovementModifier | null | undefined): StatusMovementModifier {
    if (!modifier) return {};
    return {
      ...(typeof modifier.speedMultiplier === 'number' ? { speedMultiplier: modifier.speedMultiplier } : {}),
      ...(modifier.blockMovement === true ? { blockMovement: true } : {}),
      ...(modifier.impulseOverride
        ? {
            impulseOverride: {
              x: modifier.impulseOverride.x,
              y: modifier.impulseOverride.y,
              z: modifier.impulseOverride.z,
            },
          }
        : {}),
    };
  }

  private hasModifierValues(modifier: StatusMovementModifier): boolean {
    return Object.keys(modifier).length > 0;
  }

  private normalizeDebugMovementIntent(movementIntent: NetworkMovementIntent | null): NetworkMovementIntent | Record<string, never> {
    if (!movementIntent) return {};
    return {
      horizontalImpulse: movementIntent.horizontalImpulse,
      direction: {
        x: movementIntent.direction.x,
        y: movementIntent.direction.y,
        z: movementIntent.direction.z,
      },
      jump: movementIntent.jump === true,
      crouch: movementIntent.crouch === true,
      ...(typeof movementIntent.verticalImpulse === 'number'
        ? { verticalImpulse: movementIntent.verticalImpulse }
        : {}),
    };
  }

  private hasMovementIntentValues(movementIntent: NetworkMovementIntent | null): boolean {
    return !!movementIntent
      && (movementIntent.horizontalImpulse > 0
        || movementIntent.jump === true
        || movementIntent.crouch === true);
  }

  private createEmptyStatusMovementDebugState(): StatusMovementDebugState {
    return {
      config: { ...this.statusMovementDebugConfig },
      mode: 'disabled',
      connected: false,
      gameplayActive: false,
      selectedPlayerId: '',
      movementFeel: {
        authorityLabel: 'locked baseline [authoritative defaults]',
        live: null,
        hasDebugOverride: false,
        hooks: null,
      },
      players: [],
    };
  }

  private updateLocalCamera(): void {
    if (!this.multiplayerRuntime.isGameplaySessionActive()) return;
    this.playerModelSystem.setLocalPresentationMovementState(this.networkSyncSystem.getLocalResolvedMovementState());
    // Camera sync is already performed by multiplayerInput (which runs before
    // this in the aux list) — calling it again here doubled the per-frame
    // cost (each call re-applies the camera snapshot + writes state).
  }

  private updateVfx(dt: number): void {
    const camera = Engine.getEngineCamera();
    this.vfxMaker.setCamera(camera);
    // EVERY emitter's lifetime, advanced HERE, by name.
    //
    // `VFXMaker.update` is what retires a non-loop emitter: it ages the
    // particles and removes the mesh, disposing its geometry and material, when
    // the last one dies. Until now the ONLY thing ticking it was a raw instance
    // registration — the bare object joined onto the aux instance list, which
    // joins the pre-existing raw entries rather than the typed systems. That
    // made the despawn PASSIVE: no test drove it, no update function named it,
    // and losing or reordering one raw entry would have stacked one ghost
    // emitter and its InstancedMesh per cast for as long as the session ran.
    //
    // The cast path itself was always correct — see `spawnFlash`, which is what
    // the spirit staff's cast calls.
    this.vfxMaker.update(dt);
    this.vfxSystem.setCamera(camera);
    this.vfxSystem.update(dt);
  }

  private updateAudio(dt: number): void {
    const camera = Engine.getEngineCamera();
    this.audioManager.attachCamera(camera);
    this.audioUpdateAccumulator += dt;
    const updateInterval = this.runtimeSimulationDirector.getRecommendedAudioInterval();
    if (this.audioUpdateAccumulator < updateInterval) return;

    // Get entity positions for spatial audio
    const entityPositions = this._audioEntityPositions;
    entityPositions.clear();
    const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
    if (localTransform?.position) {
      const playerId = this.worldRuntime.getActiveRuntimePlayerId();
      if (playerId) {
        entityPositions.set(playerId, localTransform.position);
      }
    }

    this.audioManager.update(this.audioUpdateAccumulator, entityPositions);
    this.audioUpdateAccumulator = 0;
  }

  private getSelectedToolbarWeaponKey(): string | null {
    const toolbarSystem = Engine.getToolbarSystem();
    const slot = toolbarSystem?.getActiveSlot();
    if (!slot) return null;
    return this.resolveToolbarCombatKey(slot.itemId);
  }

  private resolveToolbarCombatKey(itemId: string | null | undefined): string | null {
    // Shared with the INVENTORY_READY bridge so the toolbar and the combat
    // layer can never disagree about which bag item is which weapon.
    return resolveCombatWeaponKey(itemId);
  }

  private syncToolbarWeaponSelection(playerId: string): string | null {
    const weaponKey = this.getSelectedToolbarWeaponKey();
    if (!weaponKey) return null;
    if (this.weaponSystem.getEquipped(playerId) !== weaponKey) {
      this.weaponSystem.equip(playerId, weaponKey);
    }
    return weaponKey;
  }

  private tryManualReload(playerId: string): boolean {
    const weaponKey = this.syncToolbarWeaponSelection(playerId);
    if (weaponKey) {
      return this.weaponSystem.reload(playerId);
    }

    const slot = Engine.getToolbarSystem()?.getActiveSlot();
    if (!slot?.itemId) {
      return false;
    }

    gameBus.emit('manual_reload_requested', {
      playerId,
      itemId: slot.itemId,
      instanceId: slot.instanceId,
    });
    return true;
  }

  private resolveCombatTargetId(object: THREE.Object3D | null): string | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (typeof current.userData.playerId === 'string') return current.userData.playerId as string;
      if (typeof current.userData.entityId === 'string') return current.userData.entityId as string;
      current = current.parent;
    }
    return null;
  }

  private resolveDamageSourcePosition(sourceId: string | undefined): THREE.Vector3 | null {
    if (!sourceId) {
      return null;
    }

    const fromPlayerModel = this.playerModelSystem.getPlayerWorldPosition(sourceId);
    if (fromPlayerModel) {
      return new THREE.Vector3(fromPlayerModel.x, fromPlayerModel.y, fromPlayerModel.z);
    }

    const sourceEntity = Engine.getEntityManager()?.getEntity(sourceId);
    if (sourceEntity) {
      const position = sourceEntity.getPosition();
      return new THREE.Vector3(position.x, position.y, position.z);
    }

    return null;
  }

  private resolveDamageDirection(sourcePosition: THREE.Vector3): 'front' | 'back' | 'left' | 'right' | null {
    const camera = Engine.getEngineCamera();
    if (!camera) {
      return null;
    }

    const localEntity = this.worldRuntime.getLocalPlayerEntity();
    const localPosition = localEntity ? localEntity.getPosition() : camera.position;
    const toSource = new THREE.Vector3(
      sourcePosition.x - localPosition.x,
      0,
      sourcePosition.z - localPosition.z,
    );
    if (toSource.lengthSq() < 0.0001) {
      return null;
    }
    toSource.normalize();

    const forward = camera.getWorldDirection(new THREE.Vector3());
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) {
      return null;
    }
    forward.normalize();

    const dot = forward.dot(toSource);
    const crossY = forward.x * toSource.z - forward.z * toSource.x;
    if (Math.abs(dot) >= Math.abs(crossY)) {
      return dot >= 0 ? 'front' : 'back';
    }
    return crossY >= 0 ? 'right' : 'left';
  }
}
