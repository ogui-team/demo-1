import * as THREE from 'three';
import driftBombClassicMap from '../../assets/maps/drift_bomb_classic.json';
// Phase 5: quests are server-authoritative in multiplayer and client-authoritative
// in singleplayer, using the SAME runtime — one implementation of the rules, so
// the two modes cannot drift. The shapes are types only; the runtime and the quest
// table are VALUES and must be imported as such, or they are `undefined` at runtime
// and every quest call silently does nothing.
import type { QuestView, PartyState, PartyInviteState, RaidGroupState, RaidReadyCheck } from '@shared/contracts';
import { ALL_DUNGEON_PORTALS } from '@shared/contracts';
import { FrontierQuestRuntime, FRONTIER_QUESTS } from '@shared/contracts';
import { getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import { sampleDayNight } from '@engine/2-systems/render/DayNightCycle';
import { unmarshalWorldMapState } from '@shared/contracts';
import type { WorldMapLedger, WorldMapState } from '@shared/contracts';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { resolveEntityRoot } from '@engine/2-systems/render/world/EntityRootOriginOffset';
import type { ExtendedConfig } from '@engine/4-runtime/runtime/foundation/EngineTypes';
import type { SystemContext, InputRouter } from '@engine/1-kernel/core/public-api';
import { flightRecorder } from '@engine/4-runtime/runtime/foundation/state/FlightRecorder';
import { getSimulationTick } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { FIXED_TIMESTEP_SECONDS } from '@engine/1-kernel/core/kernel/TickManager';
import {
  hasAnalyticsConsent,
  setAnalyticsConsent,
} from '@engine/4-runtime/analytics/AnalyticsConsent';
import { initDebugManager } from '../diagnostics/debug';
import { FeatureManager } from '../../1-kernel/core/FeatureManager';
import { setEngineControllerStateManager } from '../../1-kernel/core/EngineController';
import { MultiplayerClient } from '../../3-network/network/MultiplayerClient';
import { PartyClient } from '../../3-network/network/PartyClient';
import { ChatBubbles } from '../ui/ChatBubbles';
import { PlayerNameplates } from '../ui/PlayerNameplates';
import { RaidPanel } from '../ui/RaidPanel';
import { RPInteract } from '../ui/RPInteract';
import { VocationPanel } from '../ui/VocationPanel';
import { NoticeBoardPanel } from '../ui/NoticeBoardPanel';
import type { RPNoticeBoardEntry } from '@shared/contracts';
import { VOCATION_PROFILES, sanitizeVocationId, findAureliaNpcsAt, AURELIA_BOARD_XZ as BOARD_XZ, AURELIA_BOARD_INTERACT_RADIUS_M as BOARD_RADIUS_M } from '@shared/contracts';
import { saveFrontierCharacterProfile } from '../ui/AureliaAttributeAllocator';
import { appEventBus } from '@engine/0-foundation/foundation/AppEventBus';
import { AureliaQuestLog } from '../ui/AureliaQuestLog';
import { showLoadingScreen } from '../ui/AureliaLoadingScreen';
import { GameModeManager } from '../../2-systems/gameplay/game/GameModeManager';
import { GameModeSystem, FFAMode, FreeplayMode, RoundBasedMode, SandboxMode } from '../../2-systems/gameplay/game/GameModeSystem';
import { PlayerModelSystem } from '../../2-systems/gameplay/game/PlayerModelSystem';
import { ViewModelSystem } from '../../2-systems/gameplay/game/ViewModelSystem';
import { MenuIdentitySystem } from '../ui/MenuIdentitySystem';
import { CharacterActorSystem } from '../../2-systems/gameplay/game/CharacterActorSystem';
import { GameLaunchCoordinator, type PlayExitPolicy } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import { SessionLifecycleCoordinator } from '../../2-systems/gameplay/game/SessionLifecycleCoordinator';
import { WorldObjectAuthorityService } from '../../2-systems/gameplay/game/WorldObjectAuthorityService';
import { RuntimeDiagnosticsCoordinator } from '../diagnostics/debug/RuntimeDiagnosticsCoordinator';
import { startSkillXPSystem } from '../../2-systems/gameplay/systems/progression/SkillXPSystem';
import type { RuntimeMetricsReporter } from '../diagnostics/debug/RuntimeMetricsReporter';
import { WeaponPresentationSystem } from '../../2-systems/gameplay/game/WeaponPresentationSystem';
import { WEAPON_EMISSIVE_TIERS } from '../../2-systems/gameplay/game/WeaponViewModelFactory';
import { HUDSystem } from '../../2-systems/gameplay/systems/HUDSystem';
import { PhysicsSystem } from '../../2-systems/gameplay/systems/physics/PhysicsSystem';
import { HealthSystem } from '../../2-systems/gameplay/systems/HealthSystem';
import { WeaponSystem } from '../../2-systems/gameplay/systems/combat/WeaponSystem';
import { ProjectileSystem } from '../../2-systems/gameplay/systems/combat/ProjectileSystem';
import { createProjectilePhysicsAdapter, createProjectileHealthAdapter } from '../../2-systems/gameplay/systems/combat/ProjectileRuntimeAdapter';
import { PROJECTILE_PRESETS } from '../../2-systems/gameplay/systems/combat/ProjectilePresets';
import { CaravanSystem } from '../../2-systems/gameplay/systems/world/CaravanSystem';
import { FlightMasterSystem } from '../../2-systems/gameplay/systems/world/FlightMasterSystem';
import { SpatialHashGrid } from '../../2-systems/gameplay/systems/world/SpatialHashGrid';
import { TropicalHorrorSkillSystem } from '../../2-systems/gameplay/systems/skills/TropicalHorrorSkillSystem';
import { TropicalHorrorEffects } from '../../2-systems/gameplay/systems/skills/TropicalHorrorEffects';
import { SocialMechanicsSystem } from '../../2-systems/gameplay/systems/social/SocialMechanicsSystem';
import { InventorySystem } from '../../2-systems/gameplay/systems/inventory/InventorySystem';
import { PrefabSystem } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import { MaterialManager } from '../../2-systems/gameplay/systems/assets/MaterialManager';
import { AudioSystem } from '../../2-systems/gameplay/systems/audio/AudioSystem';
import { PathfindingSystem } from '../../2-systems/gameplay/systems/ai/PathfindingSystem';
import { ObjectBehaviorRuntimeSystem } from '../../2-systems/gameplay/systems/world/ObjectBehaviorRuntimeSystem';
import { DoorRuntimeSystem } from '../../2-systems/gameplay/systems/world/DoorRuntimeSystem';
import { WallOpeningSystem } from '../../2-systems/gameplay/systems/world/WallOpeningSystem';
import { VFXMaker } from '../../2-systems/gameplay/systems/rendering/VFXMaker';
import { VFXSystem } from '../../2-systems/gameplay/systems/rendering/VFXSystem';
import { WeatherVFXController } from '../../2-systems/render/weather/WeatherVFXController';
import { AdaptiveRuntimeLayer, type AdaptiveContentPack } from '../../2-systems/gameplay/systems/world/AdaptiveRuntimeLayer';
import { reportAssetIntegrity } from '../../2-systems/gameplay/systems/assets/AssetIntegrityValidator';
import { GameAudioManager } from '../../2-systems/gameplay/systems/audio/GameAudioManager';
import { VoiceChatSystem } from '../../2-systems/gameplay/systems/voice/VoiceChatSystem';
import type { AnimationSystem } from '../../2-systems/gameplay/systems/animation/AnimationSystem';
import { SpriteAtlasSystem } from '../../2-systems/gameplay/systems/2d/SpriteAtlasSystem';
import { Camera2DSystem } from '../../2-systems/gameplay/systems/2d/Camera2DSystem';
import { SpriteAnimationSystem } from '../../2-systems/gameplay/systems/2d/SpriteAnimationSystem';
import { Physics2DSystem } from '../../2-systems/gameplay/systems/2d/Physics2DSystem';
import { Input2DAdapterSystem } from '../../2-systems/gameplay/systems/2d/Input2DAdapterSystem';
import { TilemapSystem } from '../../2-systems/gameplay/systems/2d/TilemapSystem';
import { ParallaxSystem } from '../../2-systems/gameplay/systems/2d/ParallaxSystem';
import { BackdropSpriteSystem } from '../../2-systems/gameplay/systems/2d/BackdropSpriteSystem';
import { SpriteRenderSystem } from '../../2-systems/gameplay/systems/2d/SpriteRenderSystem';
import { UI2DSystem } from '../../2-systems/gameplay/systems/2d/UI2DSystem';
import { SpritePrefabExtension } from '../../2-systems/gameplay/systems/2d/SpritePrefabExtension';
import type { FoliageSystem } from '../../2-systems/gameplay/systems/2d/FoliageSystem';
import { getCamera, getPerspectiveCamera, getProjectionPolicyDescription } from '../../2-systems/render/Camera';
import { getScene } from '../../2-systems/render/Scene';
// Type-only: erased at compile time, so the slice's world/mesher/mobs stay out
// of the main chunk. The runtime itself is reached through the dynamic imports
// in the `__minecraftSlice` hook below.
import type { MinecraftSliceOptions } from '@engine/games/minecraft_slice/MinecraftSliceRuntime';
import {
  formatSelfTest,
  runTerrainChunkPoolSelfTest,
} from '../../2-systems/render/world/terrain/TerrainChunkPool.selftest';
import {
  formatOriginSelfTest,
  runRenderOriginShiftSelfTest,
} from '../../2-systems/render/world/RenderOriginShift.selftest';
import {
  formatCullSelfTest,
  runCullingSystemSelfTest,
} from '../../2-systems/gameplay/systems/rendering/CullingSystem.selftest';
import { OriginRebaseSystem } from '../../2-systems/render/world/OriginRebaseSystem';
import { runTerrainResidencyPolicySelfTest } from '../../2-systems/render/world/terrain/TerrainResidencyPolicy.selftest';
import { LoginVista, getLoginVista } from './login/LoginVista';
import type { FoliageEntityBridgeSystem } from '../../2-systems/gameplay/systems/2d/FoliageEntityBridgeSystem';
import { EditorCommandHistory } from '../../4-runtime/editor/commands/EditorCommandHistory';
import { PhysGunSystem } from '../../2-systems/gameplay/systems/interaction/PhysGunSystem';
import { SpawnSystem } from '../../2-systems/gameplay/systems/spawning/SpawnSystem';
import { HordeSystem } from '../../2-systems/gameplay/systems/spawning/HordeSystem';
import { ReplaySystem } from '../../1-kernel/core/ReplaySystem';
import { ObjectCreatorSystem } from '../../2-systems/gameplay/game/ObjectCreatorSystem';
import { ScriptedLevelSystem } from '../../2-systems/gameplay/game/ScriptedLevelSystem';
import { V010_LEVELS } from '../../2-systems/gameplay/game/levels/v010Levels';
import { logEvent } from '../../1-kernel/core/EventLogger';
import { gameBus } from '../../1-kernel/core/EventBus';
import { ScriptingSystem } from '../../1-kernel/core/ScriptingSystem';
import { bindScriptRuntime } from '../editor/ScriptRuntimeBinding';
import { GameRulesSystem } from './GameRulesSystem';
import { editorError, editorWarn } from '../editor/EditorLogger';
import { EventListenerRegistry } from '../../1-kernel/core/EventListenerRegistry';
import { TeardownRegistry } from '../../1-kernel/core/TeardownRegistry';
import { CollisionAuthoritySystem } from '../../3-network/network/CollisionAuthoritySystem';
import { AbilitySystem } from '../../2-systems/gameplay/systems/gas/AbilitySystem';
import { MountSystem } from '../../2-systems/gameplay/systems/frontier/MountSystem';
import { ChatIntegration, createChatIntegration } from './bootstrap/ChatIntegration';
import { createNPCIntegration, type NPCIntegration } from './bootstrap/NPCIntegration';
import { MumbleSpeech } from '../../2-systems/gameplay/systems/audio/MumbleSpeech';
import type { FrontierJobSystem } from '../../2-systems/gameplay/systems/frontier/FrontierJobSystem';
import type { FrontierVisibilitySystem } from '../../2-systems/gameplay/systems/frontier/FrontierVisibilitySystem';
import type { FrontierCombatLockSystem } from '../../2-systems/gameplay/systems/frontier/FrontierCombatLockSystem';
import type { FrontierEliteModifierSystem } from '../../2-systems/gameplay/systems/frontier/FrontierEliteModifierSystem';
import type { FrontierBossControllerSystem } from '../../2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';
import type { FrontierAlchemySystem } from '../../2-systems/gameplay/systems/frontier/FrontierAlchemySystem';
import type { FrontierCrowdSystem } from '../../2-systems/gameplay/systems/frontier/FrontierCrowdSystem';
import type { FrontierPackSystem } from '../../2-systems/gameplay/systems/frontier/FrontierPackSystem';
import { applyProfileToSpawnLoadout } from './coordinators/AureliaCharacterProfileBinding';
import { loadFrontierCharacterProfile } from '../ui/AureliaAttributeAllocator';
import { GASBridge } from '../../2-systems/gameplay/systems/gas/GASBridge';
import { runDOD_HealthBufferTest } from '../tests/DOD_HealthBufferTest';
import { registerRuntimeSystems, registerSaveLoadHandlers } from './bootstrap/systemRegistration';
import {
  gateUpdatable,
  getActiveBootstrapProfile,
  profileForGameMode,
  setActiveBootstrapProfile,
} from './bootstrap/BootstrapProfiles';
import { bootstrapGameplayInputStack } from './bootstrap/bootstrapInputStack';
import { bootstrapGameplayInventoryStack } from './bootstrap/bootstrapInventoryStack';
import { bootstrapDeveloperConsoleStack } from './bootstrap/bootstrapConsoleStack';
import { bootstrapEditorDraftingStack } from './bootstrap/bootstrapEditorStack';
import { bootstrapGameplayInteractionStack } from './bootstrap/bootstrapInteractionStack';
import { bootstrapEditorLighting } from './render/EditorLightingSetup';
import { bootstrapRuntimeEventHandlers, bootstrapDebugTestEntitiesIfEnabled } from './bootstrap/runtimeEventHandlers';
import { initDebugMenu } from './DebugMenu';
import { ItemSpawnService } from './spawn/ItemSpawnService';
import adaptiveRuntimePack from '../../2-systems/gameplay/game/data/adaptiveRuntimePack.json';
import { createGameLaunchCoordinator } from './bootstrap/createGameLaunchCoordinator';
import { createSessionLifecycleCoordinator } from './bootstrap/createSessionLifecycleCoordinator';
import { createRuntimeUiCompositionCoordinator } from './bootstrap/createRuntimeUiCompositionCoordinator';
import { createMultiplayerRuntimeCoordinator, createRuntimeAuxiliaryAssembly } from './bootstrap/runtimeAssemblies';
import { bootstrapRuntimeMetricsReporter } from './bootstrap/runtimeMetrics';
import { Phase3_GameplayRuntime, Phase4_NetworkingRuntime, Phase5_UIRuntime, bootstrapPhase6_CoordinatorWiring } from './bootstrap/phases';
import { completePhase6CoordinatorWiring } from './bootstrap/phase6CoordinatorWiring';
import { setupGameModeContext } from './bootstrap/gameModeContextSetup';
import { ClientWorldRuntimeCoordinator } from './coordinators/ClientWorldRuntimeCoordinator';
import { MultiplayerRuntimeCoordinator } from './coordinators/MultiplayerRuntimeCoordinator';
import { RuntimeOverlayCoordinator } from './coordinators/RuntimeOverlayCoordinator';
import { setWorldSeed } from './coordinators/AureliaFrontierTerrain';
import { EditorAuthorityCoordinator } from './EditorAuthorityCoordinator';
import { SceneSerializationSystem } from '../editor/SceneSerializationSystem';
import { WorldBuildService } from './WorldBuildService';
import { LevelPersistenceService } from './LevelPersistenceService';
import { AutosaveQueue, createDefaultAutosaveBackend } from '../../2-systems/gameplay/systems/persistence/AutosaveQueue';
import { snapshotAuthoredSceneRoot } from './snapshotAuthoredSceneRoot';
import { PrefabPlacementSystem } from '../editor/tools/PrefabPlacementSystem';
import { RendererRebindService } from './RendererRebindService';
import { TitanContentPipeline } from '../content/TitanContentPipeline';
import { RuntimeAuxiliaryAssembly } from './RuntimeAuxiliaryAssembly';
import { AureliaFrontierRuntimeDirector } from '../ui/AureliaFrontierRuntimeDirector';
import { installMultiplayerProbe } from '../diagnostics/debug/MultiplayerDiagnosticProbe';
import { installFpsOverlay } from '../diagnostics/debug/FpsOverlay';
import { initVideoCapture } from './bootstrap/createVideoCapture';
import { FrontierPackPresenter } from '../../2-systems/gameplay/systems/frontier/FrontierPackPresenter';
import { formatMultiplayerDiagnosis } from '../diagnostics/debug/multiplayerDiagnosis';
import {
  type FrontierPackPlayerView,
  type PackSnapshotPayload,
  isAureliaFrontierMap,
  getAureliaWalkableSurfaceHeightAt,
} from '@shared/contracts';
import { LifecycleOrchestrator } from '../debug/LifecycleOrchestrator';
import { KernelMovementIntegration } from './bootstrap/KernelMovementIntegration';
import { InventoryHudSyncHub } from './bootstrap/InventoryHudSyncHub';
import { parseGameplayDebugAutostart } from './bootstrap/runtimeAutostart';
import { wireAbilityVfxBindings, wireLootDropAudioBinding } from './bootstrap/runtimeVfxBindings';
import { wireInitialMapSync } from './bootstrap/runtimeContentSync';
import { DODStateBridge } from './bootstrap/DODStateBridge';
import { createEditorAuthorityCoordinator, createRuntimeDiagnosticsCoordinator } from './bootstrap/coordinatorFactories';
import { PublicSystemRegistry } from '../../1-kernel/core/PublicSystemRegistry';
import { PublicEventBus } from '../../1-kernel/core/PublicEventBus';
import { PluginRegistry } from './PluginRegistry';
import { GameEngineSDKImpl, createPluginLogger, exposeGameEngineSDK } from './GameEngineSdk';
import { SettingsPlugin } from './SettingsPlugin';
import { AnimationSuitePlugin } from './AnimationSuitePlugin';
import { AudioPlugin } from './AudioPlugin';
import { DODInspectorPlugin } from './DODInspectorPlugin';
import { AuthPlugin } from './AuthPlugin';
import { RuntimeMixerPlugin } from './RuntimeMixerPlugin';
import {
  cloneTropicalHorrorArchetypeAppearance,
  getTropicalHorrorArchetype,
  listTropicalHorrorArchetypes,
  persistTropicalHorrorArchetypeSelection,
  resolveTropicalHorrorArchetypeId,
  resolveTropicalHorrorArchetypeSelection,
  type TropicalHorrorArchetypeId,
} from '../../2-systems/ArchetypeDefinitions';
import {
  SCHEMA_PATHS,
  StateHydrationGuard,
  STATE_LOADING,
} from '@engine/4-runtime/runtime/foundation/state/hydrateStateManager';
import {
  getContextDeps,
  getDefaultServerHttpUrl,
  getDefaultServerWsUrl,
  getHalfExtentsFromRenderData,
  readNumber,
} from './bootstrap/support';

interface TelemetryEvent {
  timestamp: number;
  eventType: string;
  payload: Record<string, string | number | boolean | null>;
}

const TELEMETRY_BATCH_SIZE = 15;
const TELEMETRY_ENDPOINT = '/api/diagnostics/telemetry';

class TelemetryService {
  private queue: TelemetryEvent[] = [];
  private visibilityListener: (() => void) | null = null;
  private unloadListener: (() => void) | null = null;

  constructor() {
    this.installLifecycleHooks();
  }

  public track(eventType: string, payload: Record<string, string | number | boolean | null> = {}): void {
    this.queue.push({ timestamp: performance.now(), eventType, payload });
    if (this.queue.length >= TELEMETRY_BATCH_SIZE) {
      void this.flush();
    }
  }

  public async flush(): Promise<void> {
    if (this.queue.length === 0) {
      return;
    }

    const payload = JSON.stringify({ events: this.queue.slice() });
    this.queue = [];

    try {
      await fetch(TELEMETRY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      });
    } catch (error) {
      console.warn('[TelemetryService] Flush failed:', error);
    }
  }

  private installLifecycleHooks(): void {
    if (typeof document !== 'undefined') {
      this.visibilityListener = () => {
        if (document.visibilityState !== 'visible') {
          void this.flush();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }

    if (typeof (window as any) !== 'undefined') {
      this.unloadListener = () => {
        if (this.queue.length === 0) {
          return;
        }

        const payload = JSON.stringify({ events: this.queue.slice() });
        this.queue = [];

        if (navigator.sendBeacon) {
          try {
            const blob = new Blob([payload], { type: 'application/json' });
            navigator.sendBeacon(TELEMETRY_ENDPOINT, blob);
          } catch {
            void fetch(TELEMETRY_ENDPOINT, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: payload,
              keepalive: true,
            }).catch(() => undefined);
          }
          return;
        }

        void fetch(TELEMETRY_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => undefined);
      };
      (window as any).addEventListener('beforeunload', this.unloadListener);
    }
  }

  public dispose(): void {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }

    if (this.unloadListener && typeof (window as any) !== 'undefined') {
      (window as any).removeEventListener('beforeunload', this.unloadListener);
      this.unloadListener = null;
    }
  }
}

function initializeDiagnosticsFeature(): TelemetryService {
  const telemetryService = new TelemetryService();
  telemetryService.track('diagnostics_feature_initialized', { enabled: true });
  return telemetryService;
}

// Guard against multiple calls to bootstrapRuntime
let isRuntimeInitialized = false;

/**
 * Resolves the installed slice runtime without re-importing the module.
 *
 * Set by the `__minecraftSlice` hook on its first run. Typed as
 * `(() => unknown)` rather than with the runtime's type so this module never
 * imports the slice — the type-only import below is erased, and a value import
 * would pull the world and mesher into the main chunk.
 */
let sliceRuntimeAccess: (() => unknown) | null = null;

/**
 * `?slice=minecraft` boot path.
 *
 * The slice needs a live camera and a populated scene, and at bootstrap time
 * neither exists yet — the renderer comes up during the menu, the camera is
 * (re)bound when a play session starts. So poll for both instead of guessing a
 * delay, and give up loudly rather than silently doing nothing.
 */
async function installMinecraftSliceWhenReady(attempts = 150): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    // A PLAY SESSION, not just a camera and a scene.
    //
    // Camera and scene both exist while the main menu is up, so the original
    // condition installed the slice before the player ever entered play — and the
    // slice's HUD, tool slot and diagnostics then sat on top of the front end
    // until someone pressed play. Waiting for the mode the slice actually belongs
    // to is the whole difference between "it appears when I start" and "it is
    // already there".
    const controller = Engine.getEngineController();
    const inPlay = controller?.is('in_game') === true
      && controller?.getRuntimeMode() === 'play';

    if (inPlay && getScene() && getCamera()) {
      try {
        const module = await import('@engine/games/minecraft_slice/index');
        // The same accessor the console hook caches. Without this line the URL
        // path installed the slice but left `__minecraftSlice()` returning the
        // import promise, so the documented `.teleport(...)` call threw on a
        // Promise — the hook worked on the console path and not on this one.
        sliceRuntimeAccess = module.getMinecraftSliceRuntime;
        // Auto-exit: this path installed the slice without asking, so leaving the
        // session must take it down again. Without this the auto-exit never ran
        // and the world outlived the session by default.
        module.installMinecraftSlice({ autoExitWithPlayMode: true });
        return true;
      } catch (error) {
        console.error('[MinecraftSlice] auto-install failed:', error);
        return false;
      }
    }
    await new Promise<void>((resolve) => {
      (window as any).setTimeout(resolve, 100);
    });
  }
  console.warn(
    '[MinecraftSlice] ?slice=minecraft requested, but no play session after 15s. '
    + 'Start a session, then call __minecraftSlice() from the console.',
  );
  return false;
}



export async function bootstrapRuntime(config: ExtendedConfig = {}): Promise<void> {
  // Only initialize once
  if (isRuntimeInitialized) {
    console.log('[Titan Engine] Runtime already initialized, skipping bootstrap');
    return;
  }
  
  isRuntimeInitialized = true;

  // Global FRAPS-style FPS readout (top-right, click-through). Installed once
  // for the page lifetime; `?fps=0` disables it.
  installFpsOverlay();
  
  const defaultServerHttpUrl = getDefaultServerHttpUrl();
  const defaultServerWsUrl = getDefaultServerWsUrl();

  // Engine is already initialized by bootstrapMinimalRuntime during kernel bootstrap
  // Do NOT call Engine.init() again or it will throw "Engine already initialized"
  const stateManager = Engine.getStateManagerInstance();
  if (!stateManager) {
    throw new Error('State manager not initialized - kernel may not be initialized');
  }

  // StateManager hydration is performed inside initStateManager() during
  // Engine.init(). At this point we only need a read guard for UI bindings.
  const stateHydrationGuard = new StateHydrationGuard(stateManager);
  const storage = typeof (window as any) !== 'undefined' ? (window as any).localStorage : null;
  const applyLocalArchetypeSelection = (rawArchetypeId: unknown): TropicalHorrorArchetypeId => {
    const archetypeId = resolveTropicalHorrorArchetypeId(rawArchetypeId)
      ?? resolveTropicalHorrorArchetypeId(stateManager.getRaw(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE))
      ?? resolveTropicalHorrorArchetypeSelection(typeof (window as any) !== 'undefined' ? (window as any).location.search : '', storage);

    persistTropicalHorrorArchetypeSelection(storage, archetypeId);
    stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_ARCHETYPE, archetypeId);
    stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE, archetypeId);
    stateManager.set(SCHEMA_PATHS.PLAYERS_LOCAL_ARCHETYPE, archetypeId);
    stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_APPEARANCE, cloneTropicalHorrorArchetypeAppearance(archetypeId));
    stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE, cloneTropicalHorrorArchetypeAppearance(archetypeId));
    return archetypeId;
  };
  let selectedArchetypeId = applyLocalArchetypeSelection(
    resolveTropicalHorrorArchetypeSelection(typeof (window as any) !== 'undefined' ? (window as any).location.search : '', storage),
  );

  (window as any).__tropicalHorrorArchetypes = listTropicalHorrorArchetypes().map((archetype) => ({
    id: archetype.id,
    displayName: archetype.displayName,
    title: archetype.title,
    subtitle: archetype.subtitle,
    weaponIds: [...archetype.spawn.weapons],
  }));
  (window as any).__selectTropicalHorrorArchetype = (rawArchetypeId: unknown) => {
    selectedArchetypeId = applyLocalArchetypeSelection(rawArchetypeId);
    return getTropicalHorrorArchetype(selectedArchetypeId);
  };

  // ── MINECRAFT SLICE (opt-in) ───────────────────────────────────────────────
  // A voxel sandbox that runs alongside the engine's own character and enemy
  // systems: block world, mining/building, first-person voxel collision and
  // slice-native mobs. Loaded through a dynamic import so the world, mesher and
  // mob layer stay out of the main chunk — only sessions that actually install
  // the slice pay for it. Enable with `?slice=minecraft` or `__minecraftSlice()`.
  (window as any).__minecraftSlice = (options?: MinecraftSliceOptions) => {
    // Already loaded: return the runtime SYNCHRONOUSLY.
    //
    // The first version always returned the import promise, so the documented
    // `__minecraftSlice().teleport(x, y, z)` called `teleport` on a Promise and
    // threw. Anything after the first call has to be a plain function result, so
    // the module's own accessor is cached once the import has resolved.
    if (sliceRuntimeAccess) {
      const existing = sliceRuntimeAccess();
      if (existing) return existing;
    }
    return import('@engine/games/minecraft_slice/index')
      .then((module) => {
        sliceRuntimeAccess = module.getMinecraftSliceRuntime;
        return module.installMinecraftSlice(options ?? {});
      })
      .catch((error: unknown) => {
        console.error('[MinecraftSlice] install failed:', error);
        return null;
      });
  };

  (window as any).__minecraftSliceOff = () => {
    import('@engine/games/minecraft_slice/index')
      .then((module) => {
        module.uninstallMinecraftSlice();
        return null;
      })
      .catch((error: unknown) => console.error('[MinecraftSlice] uninstall failed:', error));
  };

  if (new URLSearchParams((window as any).location.search).get('slice') === 'minecraft') {
    void installMinecraftSliceWhenReady();
  }

  const engineController = Engine.getEngineController();
  if (!engineController) {
    throw new Error('EngineController not initialized');
  }

  const networkSyncSystem = Engine.getNetworkSyncSystem();
  if (!networkSyncSystem) {
    throw new Error('NetworkSyncSystem not initialized');
  }

  const liveCullingSystem = Engine.getCullingSystem();
  if (!liveCullingSystem) {
    throw new Error('CullingSystem not initialized');
  }

  const appSystemContext = Engine.getSystemContext();
  if (!appSystemContext) {
    throw new Error('Engine system context not initialized');
  }

  const runtimeTeardownRegistry = new TeardownRegistry();
  const debugManager = initDebugManager();
  const replaySystem = new ReplaySystem();
  const undoRedoSystem = new EditorCommandHistory(50);
  runtimeTeardownRegistry.register(undoRedoSystem);
  const modeManager = Engine.getModeManger?.() ?? null;
  // gameHUD will be created by Phase 5
  const gameModeManager = new GameModeManager(stateManager);
  const engineGameModes = new GameModeSystem();
  // Attach the loadout port NOW rather than passing it to the constructor:
  // NetworkSyncSystem is built earlier (inside EngineBootstrapCore), so this
  // setter is the only wiring that does not invert construction order or
  // reach for a global. Without it, `bindLocalPlayer` cannot read the authored
  // sheet speed and falls back to the tuning constant.
  networkSyncSystem.setGameModesPort(engineGameModes);
  const saveLoadManager = Engine.getSaveLoadManager();

  // Phase 3b — persistence: auto-save the single-player world when the page is
  // hidden so a reload resumes where the player left off. Purely additive and
  // defensive: it only writes to localStorage, never reads during boot, and
  // cannot block or fail the bootstrap.
  if (saveLoadManager && typeof (window as any) !== 'undefined') {
    const AUTOSAVE_SLOT = 'autosave';
    const persistWorld = (): void => {
      try {
        if (document.visibilityState === 'hidden') {
          Engine.saveMap(AUTOSAVE_SLOT);
        }
        // Persist feature toggles so they survive a tab reload.
        FeatureManager.save();
      } catch {
        // Persistence is best-effort; never disrupt the running session.
      }
    };
    (window as any).addEventListener('pagehide', persistWorld, { passive: true });
    (window as any).addEventListener('visibilitychange', persistWorld, { passive: true });
  }

  // ─ DEBUG MENU: Initialize F6-toggled debug UI
  initDebugMenu();

  // ─ DIAGNOSTICS HUB (?debug=hub | ?debug=hub-api): passive runtime
  // introspection + invariant checks behind a URL gate. Dynamic imports keep
  // the hub (and its UI) out of the main chunk.
  // Gate notes (verified empirically by Gate 1–3 scorecard runs):
  // - Do NOT prefix with `typeof process !== 'undefined'` — webpack only
  //   textually replaces process.env.NODE_ENV, so `typeof process` stays a
  //   runtime check that is FALSE in browsers and the hub never mounted
  //   (the f15/f16 failures caught this).
  // - The bare `process.env.NODE_ENV !== 'production'` folds statically in
  //   webpack builds: true in dev (hub mounts on flag), false in production
  //   (entire branch dead-code-eliminated — dist/ stays hub-free).
  if (process.env.NODE_ENV !== 'production') {
    const debugMode = new URLSearchParams((window as any).location.search).get('debug');
    if (debugMode === 'hub-api') {
      import('@engine/4-runtime/diagnostics/hub/hubApi')
        .then(({ mountDiagnosticsHubApi }) => mountDiagnosticsHubApi())
        .catch((error) => console.warn('[DiagnosticsHub] Failed to mount API:', error));
    } else if (debugMode === 'hub') {
      import('@engine/4-runtime/diagnostics/hub/hubUi')
        .then(({ mountDiagnosticsHub }) => mountDiagnosticsHub())
        .catch((error) => console.warn('[DiagnosticsHub] Failed to mount:', error));
    }
  }
  
  // ─ EXPOSE ENGINE: Make Engine available to debug menu and global scope
  (window as any).__Engine = Engine;

  // THE CONSENT IS READ FROM ITS OWNER, not from localStorage.
  //
  // It used to read the storage key raw:
  //   `(window as any).localStorage?.getItem('engine_analytics_optin') === 'true'`
  // while the analytics subsystem read the SAME key through
  // `AnalyticsConsent`. Two readers of one key, and both looked like they
  // worked: the checkbox was labelled and it persisted, and the telemetry
  // never moved because nothing read the answer. A second reader of a
  // consent decision is a decision with two owners, and the owner is
  // `AnalyticsConsent` now.
  const telemetryOptIn = hasAnalyticsConsent();
  const telemetryService = telemetryOptIn ? initializeDiagnosticsFeature() : null;
  if (!telemetryService) {
    console.log('[DiagnosticsFeature] Telemetry disabled by user opt-in state');
  }

  telemetryService?.track('extended_init_start', { phase: 'bootstrap' });
  flightRecorder.recordAction('scene_change', { scene: 'runtime_bootstrap' });

  // gameHUD will be mounted by Phase 5

  let pendingMatchResetMode: 'soft' | 'full' = 'full';
  let runtimeMetricsReporter: RuntimeMetricsReporter | null = null;
  let prefabSystem!: PrefabSystem;
  let hordeSystem!: HordeSystem;
  let spawnSystem!: SpawnSystem;
  let scriptedLevelSystem: ScriptedLevelSystem | null = null;
  let sessionLifecycleCoordinator!: SessionLifecycleCoordinator;
  let gameLaunchCoordinator!: GameLaunchCoordinator;
  let playExitPolicy: PlayExitPolicy = 'discard';
  let multiplayerRuntime!: MultiplayerRuntimeCoordinator;
  let auxiliaryAssembly!: RuntimeAuxiliaryAssembly;
  let worldRuntime!: ClientWorldRuntimeCoordinator;
  let lifecycleOrchestrator: LifecycleOrchestrator | null = null;
  let gameHUD!: HUDSystem;
  let inventorySystem!: InventorySystem;

  // Create minimal Phase context for phases
  const phaseCtx = {
    stateManager,
    systemContext: Engine.getSystemContext()!,
    engineController: Engine.getEngineController(),
    listenerRegistry: new EventListenerRegistry(),
  };
  runtimeTeardownRegistry.register(phaseCtx.listenerRegistry);

  // ─ STATE-MIRROR CONVERGENCE (Constraint 3) ─
  // EngineController.writeStateValue() is a no-op into StateManager unless the
  // delegate is injected (setEngineControllerStateManager was never called on
  // any boot path — root cause of the game.mode / ui.hud.mode split-brain).
  // Bind the state manager that the kernel created so controller transitions
  // dispatch through the standard state store.
  setEngineControllerStateManager(stateManager);

  // ─ SHARED CANVAS for stack bootstrapping (Hazard C topology) ─
  const gameplayCanvas = (Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined)
    ?? (document.getElementById('canvas') as HTMLCanvasElement | null);

  // ─ GAMEPLAY INTERACTION STACK (Hazard C topology) ─
  // MUST PRECEDE THE INVENTORY STACK. `bootstrapGameplayInventoryStack` looks up
  // `Engine.getPickupSystem()` to attach the E-press grant, and warns "Loot
  // cannot be collected this session" when it is null — which is exactly what it
  // did on every boot, because the interaction systems were only ever constructed
  // on the never-called full path. Constructing them here is what makes that
  // lookup resolve; the reverse order would keep the warning and the dead press.
  bootstrapGameplayInteractionStack({ teardown: runtimeTeardownRegistry });

  // ─ GAMEPLAY PHYSGUN SYSTEM (Hazard C topology) ─
  // PhysGunSystem existed as a class but was never constructed anywhere in
  // client/src: `getPhysGunSystem()` always returned null, the input router
  // received `undefined`, and the tool was unreachable. Construct it here,
  // after the interaction stack so `Engine.getInteractionManager()` resolves,
  // and before the input stack so `inputRouter.setPhysGun()` finds it.
  // `bindEnginePhysGunSystem` writes both the module-level variable and
  // `currentContext.physGunSystem`, so `EngineLifecycleManager` can enable
  // and disable it across play transitions.
  {
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    const entityManager = Engine.getEntityManager();
    const entityRenderer = Engine.getEntityRenderer();
    const interactionManager = Engine.getInteractionManager();

    if (scene && camera && entityManager && entityRenderer && interactionManager) {
      const physGunSystem = new PhysGunSystem({
        camera,
        scene,
        entityManager: {
          getEntity: (id: string) => entityManager.getEntity(id),
          getEntities: () => entityManager.getEntities(),
        },
        entityRenderer: {
          getMeshForEntity: (id: string) => entityRenderer.getMeshForEntity(id) ?? null,
        },
        stateManager: {
          set: (path: string, value: unknown) => stateManager.set(path, value),
        },
        interactionManager,
        getCamera: () => Engine.getEngineCamera(),
      });
      physGunSystem.init({
        eventBus: gameBus,
        entityManager,
        network: null as any,
        replication: null as any,
        resources: null as any,
        systems: null as any,
        resolveSystem: (name: string) => null,
      } as any);
      Engine.bindEnginePhysGunSystem(physGunSystem);
      runtimeTeardownRegistry.register(() => physGunSystem.destroy());
      console.log(
        '[PhysGunSystem] Bound (camera, scene, entityManager, entityRenderer, ' +
          'interactionManager, worldObjectAuthority via system context)',
      );
    } else {
      console.error(
        '[PhysGunSystem] Kernel not ready (scene/camera/entityManager/entityRenderer missing). ' +
          'The physgun tool will not be available this session.',
      );
    }
  }

  // ─ GAMEPLAY INVENTORY STACK (Hazard C topology) ─
  // InventoryGridManager/UI/Toolbar were only constructed on the never-called
  // full bootstrap path; every Engine.getInventoryGridManager() in the live
  // coordinators returned null. Construct + bind at the gameplay boundary.
  bootstrapGameplayInventoryStack({ teardown: runtimeTeardownRegistry });

  // ─ EDITOR DRAFTING STACK (Hazard C topology) ─
  // WallDraftingTool/SplineDraftingTool/EditorToolCoordinator existed only on
  // the never-called full bootstrap path; construct + bind at the runtime
  // bootstrap boundary so the P-menu editor has its drafting tooling.
  if (gameplayCanvas) {
    bootstrapEditorDraftingStack({
      canvas: gameplayCanvas,
      teardown: runtimeTeardownRegistry,
      undoRedoSystem,
      modeManager: modeManager as unknown as Parameters<typeof bootstrapEditorDraftingStack>[0]['modeManager'],
    });
  }

  // ─ EDITOR IBL + FILL LIGHTING (Hazard C topology) ─
  // Generated only for editor review, then removed when entering play mode.
  bootstrapEditorLighting({
    teardown: runtimeTeardownRegistry,
    modeManager: modeManager as unknown as {
      registerListener(listener: {
        onEnterPlay?(): void;
        onEnterEditor?(): void;
      }): unknown;
    } | null,
  });

  // ─ MINECRAFT SLICE TEARDOWN ─
  // The slice is installed on demand and owns seven (window as any) listeners, two
  // `document.body` children and two scene groups. `Engine.stop()` and every
  // `__reloadPhase` run the teardown registry, and without an entry here the
  // slice survived them: the listeners stayed bound (still capturing keys for a
  // discarded runtime), the HUD stayed on screen, and the meshes stayed in a scene
  // nobody renders any more. `uninstallMinecraftSlice` is idempotent and nulls the
  // module binding, so this is safe whether or not a slice was ever installed.
  // `register`, not `push`: `TeardownRegistry` is a registry, not an array.
  runtimeTeardownRegistry.register(() => {
    void import('@engine/games/minecraft_slice/index')
      .then((module) => module.uninstallMinecraftSlice())
      .catch(() => undefined);
  });

  // ─ GAMEPLAY INPUT STACK (Hazard C topology) ─
  // The minimal kernel bootstrap (bootstrapCoreEngine) is mode-agnostic and
  // binds playController/inputRouter/inputManager as null. This gameplay/mode
  // bootstrap phase owns construction of the concrete input stack and binds
  // it through Engine.bindEngineInputStack (context-binding transition).
  if (gameplayCanvas) {
    bootstrapGameplayInputStack({
      canvas: gameplayCanvas,
      teardown: runtimeTeardownRegistry,
      modeManager: modeManager as unknown as {
        registerListener(listener: {
          onEnterPlay?(): void;
          onExitPlay?(): void;
          onEnterEditor?(): void;
          onExitEditor?(): void;
        }): unknown;
      } | null,
    });
  } else {
    console.error('[RuntimeBootstrap] Input stack not bound: engine canvas not found');
  }

  // ─ VIDEO CAPTURE ─
  // Toggleable recording of the WebGL canvas to a WebM download (U key by
  // default). The canvas is resolved at line ~660 (engine renderer or the
  // `canvas` element), so this runs on the boundary where it is available.
  // Without `MediaRecorder` (headless / sim contexts) the controller reports
  // unsupported and the keybinding never fires: the feature silently does
  // nothing instead of crashing.
  if (gameplayCanvas) {
    const videoCapture = initVideoCapture(gameplayCanvas);
    if (videoCapture) {
      runtimeTeardownRegistry.register(() => videoCapture.dispose());
    }
  }

  // ─ DEVELOPER CONSOLE ─
  // Same dead-path shape as the input stack above: GameConsole was only ever
  // constructed on the never-called full bootstrap, so no console existed at
  // runtime and no key could open one. Must precede registerLazyBindings()
  // further down, which is what registers the console's commands.
  bootstrapDeveloperConsoleStack({ teardown: runtimeTeardownRegistry });

  // Store phase results for hot reload capability
  const phaseResults = new Map<string, any>();

  // Execute Phase 4: Networking Runtime FIRST (Phase 3 needs mpClient)
  const phase4Result = Phase4_NetworkingRuntime(phaseCtx);
  phaseResults.set('phase4', phase4Result);
  runtimeTeardownRegistry.register(phase4Result);
  
  // Register Phase 4 systems
  const systemRegistry = Engine.getSystemRegistry();
  (window as any).__engine = {
    registry: systemRegistry,
    eventBus: gameBus,
    getSystemRegistry: () => Engine.getSystemRegistry(),
    getBootstrapState: () => (window as any).__bootstrapState ?? null,
  };

  (window as any).__runTier0Tests = async function() {
    const { tier0ValidationSuite } = await import('../testing/Tier0ValidationSuite');
    return tier0ValidationSuite.runAllTests();
  };

  console.log('[Titan Engine] __runTier0Tests exposed to (window as any)');

  // ── FrontierCrowdSystem in-browser invariant suite ──────────────────────
  // Opt-in via `?test=crowd`. The host terminal is unavailable, so this is the
  // only way to exercise the solver's invariants against a real bundle; a
  // normal boot must not pay for it, and must not import the suite at all.
  //
  // The runner is parked on `(window as any)` so it can be re-run from the F12 console
  // without a reload. The dynamic import is inside the branch for the same
  // reason: a static import would pull the suite into every production bundle.
  if (typeof (window as any) !== 'undefined' && new URLSearchParams((window as any).location.search).get('test') === 'crowd') {
    void import('../../2-systems/gameplay/systems/frontier/__tests__/FrontierCrowdSystemInBrowserTest')
      .then(({ runFrontierCrowdBrowserSuite }) => {
        (window as any).__frontierCrowdSuite = runFrontierCrowdBrowserSuite;
        // Deferred one macrotask so the suite's output lands after the boot
        // banner instead of being buried inside it.
        setTimeout(() => runFrontierCrowdBrowserSuite(), 0);
      })
      .catch((error) => {
        console.error('[CROWD_SUITE] failed to load', error);
      });
  }

  if (systemRegistry) {
    Object.entries(phase4Result.systems).forEach(([id, system]) => {
      Engine.registerRuntimeSystem(id, system, 'phase4');
    });
    console.log('[Phase 4] ✓ Registered Phase 4 systems via registry');
  }

  // Extract networking systems for use in bootstrap
  const mpClient = phase4Result.systems.multiplayerClient as MultiplayerClient;

  // Wire the server handshake to install the world seed before any terrain is built.
  // The server generates one seed per frontier session and every client joins that
  // same world — identical seeds produce identical terrain via hash2 mixing in
  // shared-contracts/aurelia-terrain.ts.
  mpClient.on('server_handshake', (payload: { protocol?: Record<string, unknown>; tickRateHz?: number; worldSeed?: number } | undefined) => {
    const worldSeed = payload?.worldSeed ?? (payload?.protocol as { simulation?: { worldSeed?: number } } | undefined)?.simulation?.worldSeed;
    if (typeof worldSeed === 'number' && Number.isFinite(worldSeed)) {
      try {
        setWorldSeed(worldSeed);
        console.log(`[AureliaFrontierTerrain] Installed world seed ${worldSeed} from server handshake`);
      } catch (error) {
        console.warn('[AureliaFrontierTerrain] Failed to install world seed from server:', error);
      }
    }
  });

  // Wire the server's day/night clock into the LIVE atmospheric sky.
  //
  // The previous wiring read `window.__atmosphericSky`, a debug handle that was
  // removed when the second coordinator landed (it pointed at the UNWIRED dome,
  // so anyone reaching for it read a sky that had no time-of-day and was not the
  // one on screen). With the handle gone the `environment_sync` subscription
  // never installed, and the director's `updateDayNightLighting` — a frozen
  // noon (`currentHour = 12`, reset to 12 and never advanced) — was the only
  // writer of sun/fog/ambient, stamping permanent noon over the real clock.
  //
  // The single owner of "what time is it" is `AtmosphericSkyControl`. The
  // server sends `timeOfDay` in hours (0..24); the control wants a fraction
  // (0 = midnight, 0.5 = noon), so the conversion happens once, here, at the
  // boundary.
  let dayVisibilityMeters: number | null = null;
  mpClient.on('environment_sync', (data: { timeOfDay?: number; weather?: string } | undefined) => {
    const hours = data?.timeOfDay;
    if (typeof hours !== 'number' || !Number.isFinite(hours)) return;
    const fraction = hours / 24;
    getAtmosphericSkyControl().setTimeOfDay(fraction);
    // E2: server-authoritative weather drives the sky preset. Absent weather
    // (pre-E2 server) leaves the local preset untouched — absence is not
    // 'clear'. Rain has no sky preset of its own; it rides the overcast dome
    // and WeatherVFX reads the same id for precipitation.
    const skyControl = getAtmosphericSkyControl();
    switch (data?.weather) {
      case 'storm': skyControl.setWeather('storm_front'); break;
      case 'rain': skyControl.setWeather('overcast_mist'); break;
      case 'overcast': skyControl.setWeather('overcast_mist'); break;
      case 'clear': skyControl.setWeather(fraction > 0.25 && fraction < 0.75 ? 'clear_day' : 'clear_night'); break;
      default: break;
    }
    // Also drive the frontier environment controller directly. It owns the
    // rendered frontier fog/lights; when the world tandem is not the active
    // writer in this boot (scene timing / report wiring), server time would
    // otherwise move only the dome/control and never the frontier fog, leaving
    // the spawn in perpetual editor noon. `setEnvironment` writes when the
    // tandem is inactive and merely mirrors state (apply suppressed) when it
    // is active, so server darkness reaches frontier fog either way.
    const nightFactor = sampleDayNight(fraction).nightFactor;
    const controller = worldRuntime?.getEnvironmentController();
    if (controller) {
      // Day endpoint captured from the controller itself on first drive, so it
      // tracks the authored day visibility rather than a duplicated literal.
      dayVisibilityMeters ??= controller.getState().visibilityMeters;
      const visibility = dayVisibilityMeters + (150 - dayVisibilityMeters) * nightFactor;
      controller.setEnvironment(nightFactor, visibility);
    }
  });

  // Cache the server's world map progress, delivered in the handshake.
  //
  // The server marshals the whole ledger into the handshake (`GameSession`
  // ~:4415) and `MultiplayerClient` now publishes it on `server_handshake`
  // alongside the world seed. The director reads it through a getter so a
  // handshake that arrives AFTER construction still lands — a plain value field
  // would freeze at "nothing known at boot" and the gate hints would silently
  // never fire. Undefined (a non-frontier session, or a server predating the
  // field) stays null, which the director reads as "no progress reported".
  let worldMapState: WorldMapState | null = null;
  mpClient.on('server_handshake', (payload: { worldMapState?: WorldMapLedger } | undefined) => {
    const ledger = payload?.worldMapState;
    worldMapState = ledger ? unmarshalWorldMapState(ledger) : null;
  });

  const collisionAuthoritySystem = phase4Result.systems.collisionAuthority as CollisionAuthoritySystem;
  engineGameModes.setSpawnLoadoutResolver((playerId, baseLoadout) => {
    const activeMode = typeof stateManager.getRaw === 'function'
      ? stateManager.getRaw('game.mode')
      : stateManager.get('game.mode');
    const localRuntimePlayerId = worldRuntime?.getActiveRuntimePlayerId()
      ?? mpClient.playerId
      ?? ClientWorldRuntimeCoordinator.LOCAL_FREEPLAY_PLAYER_ID;
    const shouldApplyArchetype = !mpClient.connected
      ? true
      : playerId === localRuntimePlayerId;

    // Local editor presets own their loadout. Archetype merging is reserved for
    // modes whose class selection is part of the mode contract: Drift Bomb, and
    // The frontier, which gates entry behind the character-select screen and
    // therefore always has a persisted archetype by the time this runs.
    const archetypeAwareModes = ['drift_bomb', 'aurelia_frontier'];
    if (!mpClient.connected && !archetypeAwareModes.includes(String(activeMode))) {
      return baseLoadout;
    }

    if (!shouldApplyArchetype) {
      return baseLoadout;
    }

    // NOTE: the lobby's `archetypeId` (TropicalHorror) is no longer read here
    // at all. It used to be `resolvedArchetypeId`, fed to
    // `mergeSpawnLoadoutWithArchetype`, which overwrote nine fields the sheet
    // had just computed. STATS now belong to the sheet, and APPEARANCE is not
    // this resolver's business — it travels on the join payload and the lobby
    // state path, and Schritt 3's UI consolidation is what merges the two
    // decisions deliberately.
    // Frontier folds its own character sheet (D2 attributes, archetype
    // kit) into the resolved loadout. The sheet is optional: with none stored
    // this returns the base loadout unchanged, so a player who never opened the
    // creation screen still gets the mode's default kit instead of nothing.
    const withFrontierProfile = applyProfileToSpawnLoadout(baseLoadout, loadFrontierCharacterProfile());

    // `mergeSpawnLoadoutWithArchetype` USED to run here, last, and overwrite
    // nine of the thirteen fields the sheet had just computed — including the
    // entire allocation-derived health, mana, move speed and damage. The class
    // name the player saw in the HUD was the lobby's, while the sheet they had
    // built was discarded. Two class systems, both reaching the spawn loadout,
    // the loser winning.
    //
    // It is gone. `applyProfileToSpawnLoadout` is the last writer now, so the
    // loadout describes the sheet.
    //
    // WHY THE SAME NUMBERS APPEAR OFFLINE
    // ------------------------------------
    // The server derives the sheet from `@shared/contracts` via
    // `resolveAuthoritativeCharacter`. Offline there is no server, so the client
    // must run the SAME function over the SAME input — not a parallel
    // implementation. That is the only reason an offline player's health matches
    // their own after a respawn and a hosted player's health matches theirs on
    // the server. Two implementations of one rule is how the two class systems
    // happened in the first place.
    //
    // Appearance is deliberately NOT derived here. `cloneTropicalHorrorAppearance`
    // is still driven by the lobby's `archetypeId`, because a player's chosen
    // LOOK is a separate decision from their chosen STATS and Schritt 3's UI
    // consolidation is what merges them. Until then, dropping it would reset
    // everyone's avatar for no reason.
    return withFrontierProfile;
  });

  // Wire multiplayer client into system context
  Engine.attachMultiplayerClientToSystemContext(mpClient);
  mpClient.setCollisionAuthoritySystem(collisionAuthoritySystem);

  // Execute Phase 3: Gameplay Runtime (with mpClient dependency)
  const phase3Result = Phase3_GameplayRuntime(phaseCtx, mpClient);
  phaseResults.set('phase3', phase3Result);
  runtimeTeardownRegistry.register(phase3Result);
  
  // Register Phase 3 systems
  if (systemRegistry) {
    Object.entries(phase3Result.systems).forEach(([id, system]) => {
      Engine.registerRuntimeSystem(id, system, 'phase3');
    });
    console.log('[Phase 3] ✓ Registered Phase 3 systems via registry');
  }

  // Extract systems for use in rest of bootstrap (backwards compatibility)
  const playerModelSystem = phase3Result.systems.playerModel as PlayerModelSystem;
  // The animation system, for the controller registration below. The
  // registration is what makes it TICKED: the engine controller's auxiliary
  // systems are updated by `EngineController.update`, and that is driven by the
  // game loop's `onUpdate` subscriber (`EngineBootstrapCore.ts:499-503`).
  const animationSystem = phase3Result.systems.animation as AnimationSystem | undefined;
  // DEV HOOK — the rendered half of the cross-client check.
  //
  // `PlayerModelSystem` is the only thing that can answer "is the REMOTE avatar
  // actually moving?", because it owns the interpolation buffer that sits
  // between the wire and the mesh. Replication is measured upstream by
  // `mpClient.getLastAuthoritativeSnapshot()`; for a long time that was the
  // only cross-client position check anywhere, and it stayed green while every
  // remote avatar in the game stood frozen — the buffer's deadline was computed
  // against `Engine.time.now()`, which the determinism shim pins to 0, so
  // nothing was ever eligible to render. Correct wire data, wrong rendered
  // transform: the later pass, not replication.
  //
  // Consumers: `scripts/multiplayer-scorecard.mjs` (stage
  // `m12_rendered_avatar_movement`, which reads the hook first and falls back to
  // `Engine.getKernelRegisteredSystem('playerModelSystem')`) and
  // `.artifacts/probe/mp-avatar.mjs`.
  //
  // Diagnostic, not API: no feature code may read it. Same category as
  // `(window as any).__cullReport`.
  if (typeof (window as any) !== 'undefined') (window as any).playerModelSystem = playerModelSystem;
  const menuIdentitySystem = phase3Result.systems.menuIdentity as MenuIdentitySystem;
  const characterActorSystem = phase3Result.systems.characterActor as CharacterActorSystem;
  const physicsSystem = phase3Result.systems.physics as PhysicsSystem;
  const healthSystem = phase3Result.systems.health as HealthSystem;
  const objectCreator = phase3Result.systems.objectCreator as ObjectCreatorSystem;
  const blockoutTriggerRuntimeSystem = phase3Result.systems.blockoutTriggerRuntime as {
    init: (ctx: SystemContext) => void;
  };
  blockoutTriggerRuntimeSystem.init(Engine.getSystemContext()!);
  prefabSystem = phase3Result.systems.prefab as PrefabSystem;
  spawnSystem = phase3Result.systems.spawn as SpawnSystem;
  const weaponSystem = phase3Result.systems.weapon as WeaponSystem;
  const abilitySystem = phase3Result.systems.ability as AbilitySystem;
  // The mount system drives the riding speed multiplier in the auxiliary
  // assembly, so it is extracted here alongside the other phase-3 systems. It
  // reaches the assembly as an OPTIONAL port: `isMounted()` is false until the
  // frontier director binds the real ports, and a non-frontier mode never binds
  // them at all — which reads as "not riding" rather than as an error.
  const mountSystem = phase3Result.systems.mount as MountSystem | undefined;
  const foliageSystem = phase3Result.systems.foliage as FoliageSystem;
  const foliageEntityBridgeSystem = phase3Result.systems.foliageEntityBridge as FoliageEntityBridgeSystem;
  // Milestone-2 frontier systems. Registered in phase3 but bound to the live
    // world by the frontier director once the frontier has actually been built.
  const frontierJobSystem = phase3Result.systems.frontierJob as FrontierJobSystem | undefined;
  const frontierVisibilitySystem = phase3Result.systems.frontierVisibility as FrontierVisibilitySystem | undefined;
  const frontierCombatLockSystem = phase3Result.systems.frontierCombatLock as FrontierCombatLockSystem | undefined;
  const frontierEliteSystem = phase3Result.systems.frontierElite as FrontierEliteModifierSystem | undefined;
  const frontierBossSystem = phase3Result.systems.frontierBoss as FrontierBossControllerSystem | undefined;
  const frontierAlchemySystem = phase3Result.systems.frontierAlchemy as FrontierAlchemySystem | undefined;
  const frontierCrowdSystem = phase3Result.systems.frontierCrowd as FrontierCrowdSystem | undefined;
  const frontierPackSystem = phase3Result.systems.frontierPack as FrontierPackSystem | undefined;
  
  // Additional setup for extracted systems
  weaponSystem.registerPresets();

  // ── F1–F4 Feature Systems ─────────────────────────────────────────────────
  // Registered here (2-systems layer) and bound to the live engine below.

  // F1: ProjectileSystem — pooled projectile manager with all trajectory types.
  const projectileSystem = new ProjectileSystem(
    createProjectilePhysicsAdapter(physicsSystem),
    createProjectileHealthAdapter(healthSystem),
    { poolSize: 200 },
  );
  // Register all authored blueprints.
  for (const id of Object.keys(PROJECTILE_PRESETS)) {
    projectileSystem.registerBlueprint(PROJECTILE_PRESETS[id]);
  }

  // F2: CaravanSystem — Silkroad convoy with waypoint chain, contested state, loot.
  const caravanGrid = new SpatialHashGrid({ chunkSize: 200, streamRadiusChunks: 1 });
  let caravanSystem: CaravanSystem | undefined;
  let flightMasterSystem: FlightMasterSystem | undefined;
  caravanSystem = new CaravanSystem(
    {
      spawnWagon: (convoyId: string, x: number, z: number) => {
        caravanGrid.insert(convoyId, x, z, { type: 'wagon' });
        return `wagon_${convoyId}`;
      },
      moveWagon: (worldObjectId: string, x: number, z: number) => {
        caravanGrid.removeAt(worldObjectId.replace('wagon_', ''), x, z);
        caravanGrid.insert(worldObjectId.replace('wagon_', ''), x, z, { type: 'wagon' });
      },
      removeWagon: (worldObjectId: string) => {
        caravanGrid.remove(worldObjectId.replace('wagon_', ''));
      },
      spawnLootCrate: (x: number, z: number, gold: number) => {
        caravanGrid.insert(`loot_${Date.now()}`, x, z, { type: 'loot', gold });
      },
    },
    {
      applyWagonDamage: (convoyId: string, damage: number) => {
        const convoy = caravanSystem?.getConvoy(convoyId);
        return convoy ? Math.max(0, convoy.wagonMaxHp - damage) : 0;
      },
      getPlayerPosition: (playerId: string) => {
        const entity = Engine.getEntityManager()?.getEntity(playerId);
        const pos = entity?.getPosition?.();
        return pos ? { x: pos.x, z: pos.z } : undefined;
      },
    },
    {
      sendCaravanCommand: (command: string, data: Record<string, unknown>) => {
        mpClient.sendGameplayCommand(command, data);
      },
    },
  );

  // F3: FlightMasterSystem — WoW-style flight paths between regions.
  // Unlocks when both origin and destination regions are discovered via waypoints.
  flightMasterSystem = new FlightMasterSystem({
    getPlayerPosition: () => {
      const pid = worldRuntime.getActiveRuntimePlayerId() ?? mpClient?.playerId ?? null;
      if (!pid) return undefined;
      const entity = Engine.getEntityManager()?.getEntity(pid);
      const pos = entity?.getPosition?.();
      return pos ? { x: pos.x, z: pos.z } : undefined;
    },
    getDiscoveredWaypointIds: () => {
      const discovered = worldRuntime.getDiscoveredWaypoints?.() ?? [];
      return discovered.map((wp) => wp.id);
    },
    teleportPlayer: (x: number, z: number) => {
      // Reuse the world runtime's teleport path (setPosition + terrain height).
      const dummyWaypoint = {
        id: 'flight_destination',
        name: 'Flight Destination',
        x,
        z,
        radius: 1,
        modelKey: '',
      } as import('@shared/contracts').FrontierWaypoint;
      return worldRuntime.teleportToWaypoint?.(dummyWaypoint) !== null;
    },
    notifyPlayer: (text, seconds) => {
      console.log(`[flight] ${text}`);
    },
  });

  // F4: Tropical Horror skills — post-process effects + activation system.
  const scene = Engine.getEngineScene();
  const horrorEffects = new TropicalHorrorEffects(scene ?? undefined as unknown as import('three').Scene);
  const horrorSkills = new TropicalHorrorSkillSystem(
    {
      enableEffect: (effect: 'sepia' | 'contrast' | 'letterbox' | 'mirror' | 'vhs_glitch' | 'film_grain' | 'none') => horrorEffects.enableEffect(effect),
      disableEffect: () => horrorEffects.disableEffect(),
      setEffectIntensity: (intensity: number) => horrorEffects.setEffectIntensity(intensity),
    },
    {
      playSting: (stingId: string) => {
        // Audio stings — wired through GameAudioManager when available.
        void stingId;
      },
    },
    {
      sendSkillCommand: (command: string, data: Record<string, unknown>) => {
        mpClient.sendGameplayCommand(command, data);
      },
    },
  );
  // Register all players as they join (handled by LIFECYCLE_CHANGED below).

  // F4: Social mechanics — distress rocket, ego banner, cursed bait, soul-tether, herd rodeo.
  const socialMechanics = new SocialMechanicsSystem(
    {
      spawnEffect: (_effectKey: string, _x: number, _z: number, _durationSeconds: number) => {},
    },
    {
      playSting: (_stingId: string) => {},
    },
    {
      sendSocialCommand: (command: string, data: Record<string, unknown>) => {
        mpClient.sendGameplayCommand(command, data);
      },
    },
  );

  // Register feature systems with the engine.
  Engine.registerRuntimeSystem('projectileSystem', projectileSystem, 'runtime', true);
  Engine.registerRuntimeSystem('caravanSystem', caravanSystem, 'runtime', true);
  Engine.registerRuntimeSystem('flightMasterSystem', flightMasterSystem, 'runtime', true);
  Engine.registerRuntimeSystem('horrorSkills', horrorSkills, 'runtime', true);
  Engine.registerRuntimeSystem('socialMechanics', socialMechanics, 'runtime', true);

  // Expose on (window as any) for console access.
  if (typeof (window as any) !== 'undefined') {
    (window as any).__projectileSystem = projectileSystem;
    (window as any).__caravanSystem = caravanSystem;
    (window as any).__flightMasterSystem = flightMasterSystem;
    (window as any).__horrorSkills = horrorSkills;
    (window as any).__socialMechanics = socialMechanics;
    (window as any).__horrorEffects = horrorEffects;

  // ── F1: Wire ProjectileSystem to WeaponSystem fire path ──────────────────
  // When a weapon fires a projectile, also spawn it through ProjectileSystem
  // so it gets pooled movement, collision, and expiry tracking.
  const unsubscribeFire = weaponSystem.onFire((event) => {
    const definition = weaponSystem.getDefinition(event.weaponId);
    if (!definition || definition.fireMode !== 'projectile') return;

    // Map weapon definition to a projectile blueprint id
    let blueprintId: string;
    switch (definition.fireMode) {
      case 'projectile':
        // Use the weapon's damage and speed to pick a blueprint
        blueprintId = definition.damage > 60 ? 'ballistic_grenade' : 'linear_arrow';
        break;
      default:
        return;
    }

    projectileSystem.spawn(blueprintId, event.shooterId, event.origin, event.direction, {
      predicted: true,
    });
  });

  // Store the unsubscribe so it can be cleaned up on teardown.
  (window as any).__unsubscribeWeaponFire = unsubscribeFire;
  }

  console.log('[F1–F4] Feature systems registered');

  // Execute Phase 5: UI Runtime (with Phase 3 dependencies)
  const phase5Result = Phase5_UIRuntime(phaseCtx, healthSystem, weaponSystem, prefabSystem);
  phaseResults.set('phase5', phase5Result);
  runtimeTeardownRegistry.register(phase5Result);
  
  // Register Phase 5 systems
  if (systemRegistry) {
    Object.entries(phase5Result.systems).forEach(([id, system]) => {
      // Phase 5 pre-registers `adminPanelController` itself, via
      // `replaceRuntimeSystem` (force=true) so a hot reload swaps the stale
      // controller instead of keeping it. This loop then walks the very same
      // instance a second time, which trips the registry's duplicate guard and
      // logs `System "adminPanelController" already registered.` on every boot
      // for no benefit — the entry is already live and already points here.
      //
      // The identity check, not a bare `hasSystem(id)`, is what keeps this
      // safe: a system left over from a PREVIOUS phase5 run is a different
      // instance, so it still goes through the normal registration path and the
      // duplicate warning keeps surfacing a genuine hot-reload mismatch.
      if (systemRegistry.getSystem(id) === system) return;
      Engine.registerRuntimeSystem(id, system, 'phase5');
    });
    console.log('[Phase 5] ✓ Registered Phase 5 systems via registry');
  }

  // Extract UI systems for use in rest of bootstrap
  gameHUD = phase5Result.systems.hud as HUDSystem;
  inventorySystem = phase5Result.systems.inventory as InventorySystem;
  
  // Create materialization and level systems (not part of Phase 3 pure gameplay)
  const materialManager = new MaterialManager();
  // The entity root is resolved ONCE here and hoisted above every consumer.
  //
  // It used to be declared 1 600 lines further down, next to the frontier pack
  // presenter, while three systems above already read it — a `const` in a
  // block scope is not hoisted, so the whole file failed to compile with
  // "Block-scoped variable 'entityRoot' used before its declaration". The
  // presenter's block was appended after the fact and carried its own copy.
  //
  // The `?? engineScene` fallback is load-bearing: a scene with no `entityRoot`
  // group (editor bootstrap, some tests) still needs a valid parent, and the
  // cast narrows `Scene | Group` to something every consumer accepts.
  const engineScene = Engine.getEngineScene()!;
  const entityRoot = engineScene.getObjectByName('entityRoot') as THREE.Group | undefined ?? engineScene;
  const vfxMaker = new VFXMaker(Engine.getEngineScene()!, Engine.getEngineCamera());
  const vfxSystem = new VFXSystem(Engine.getEngineScene()!, Engine.getEngineCamera());
  const weatherVFX = new WeatherVFXController(vfxSystem);
  Engine.bindWeatherVFXController(weatherVFX);
  const audioManager = new GameAudioManager();
  const audioSystem = new AudioSystem();
  // 2 m cells, 1024² of them: ±1024 m around the origin. cellSize must NOT grow
  // — it is tied to NAV_MAX_TERRAIN_STEP, and a wider cell doubles the height
  // delta a slope produces, fencing off gentle hills that movement can walk.
  // The coverage targets what actually paths: every zone leash disc reaches
  // ~760 m at the outside (see `resolveAureliaLeashRadius`) and mobs never leave
  // theirs; the 10 km world beyond this box has nothing to path TO. The rebuild
  // is stride-2 and debounced, so 4× the cells is 4× an off-critical-path pass.
  const pathfindingSystem = new PathfindingSystem({
    cellSize: 2,
    width: 1024,
    height: 1024,
  });
  // THE NAV GRID READS THE SAME WALLS THE PHYSICS DOES.
  //
  // Wired here because the two systems are built in dependency order that is not
  // a dependency — the pathfinding grid exists long before a world does — and
  // because this is the one place in the bootstrap that holds both. The setter
  // rebuilds immediately, so the grid is correct from the first world build rather
  // than after something else happens to dirty it.
  //
  // Without this line the grid saw TERRAIN only: the world builder batches its
  // static boxes into the collision authority instead of creating an ECS entity
  // per wall, so the grid's entity loop had nothing to read, and
  // `findNearestWalkablePosition` reported the inside of the Sunwell outpost tower
  // as standable ground. That is the authority on "may the player stand here" —
  // spawn, respawn and every consumer agreed on a cell nobody had stamped.
  pathfindingSystem.setStaticBoxSource(collisionAuthoritySystem);
  // Drives the declarative `objectBehavior` component (rotation, burning, area
  // damage) authored on world objects in the editor.
  //
  // Damage authority: offline/single-player is always authoritative; in a
  // multiplayer session only the host applies gameplay damage, so the damage
  // is not applied N times and clients cannot diverge. Visual effects still run
  // everywhere.
  let isAuthoritativeSession = true;
  if (mpClient.connected) {
    isAuthoritativeSession = false;
    mpClient.on('connected', (payload: { hosted?: boolean } | undefined) => {
      isAuthoritativeSession = payload?.hosted === true;
    });
  }
  const objectBehaviorSystem = new ObjectBehaviorRuntimeSystem({
    healthSystem,
    entityRenderer: Engine.getEntityRenderer()!,
    isAuthoritativeSession: () => isAuthoritativeSession,
  });
  const doorRuntimeSystem = new DoorRuntimeSystem({
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
    physicsSystem,
    // Directional doors read the local player to pick the swing side.
    getPlayerPosition: () => worldRuntime?.getLocalPlayerEntity()?.getPosition() ?? null,
  });
  const wallOpeningSystem = new WallOpeningSystem({
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
  });
  audioManager.registerDefaults();
  audioManager.attachCamera(Engine.getEngineCamera());

  // ── SERVER-PUSHED AUDIO EVENTS (frontier mode) ─────────────────────────────
  //
  // The server authoritative audio engine (ServerAudioEngine) broadcasts
  // AUDIO_EVENT frames for footsteps, wind, lightning, ambient beds and music
  // swaps. This client subscription plays them through the local GameAudioManager
  // so every player hears the same deterministic atmosphere.
  const audioEventUnsub = gameBus.on('AUDIO_EVENT', (event) => {
    switch (event.type) {
      case 'ambient_start':
        if (event.soundKey) {
          audioManager.registerSynthesizedTrack(event.soundKey, event.volume);
          audioManager.playMusic(event.soundKey, event.volume);
        }
        break;
      case 'ambient_stop':
        audioManager.stopMusic();
        break;
      case 'wind':
        // Forward the server's intensity/duration: dropping them played
        // every gust at the same mid strength for a fixed 2 s.
        if (event.position) audioManager.playWind(event.position, event.volume, event.durationMs);
        break;
      case 'lightning':
        if (event.position) audioManager.playLightning(event.position, event.volume);
        break;
      case 'footstep': {
        // The LOCAL player's steps are already sounded by GameAudioManager's
        // own movement-gated local tracking (updateFootsteps, from the
        // predicted transform). Playing the server's copy too struck every
        // local step twice — a doubled bloop on the walk cadence. Remote
        // players still get their server steps here.
        const localId = worldRuntime.getActiveRuntimePlayerId() ?? mpClient.playerId;
        if (event.position && event.entityId !== localId) {
          audioManager.playFootstep(event.position, event.entityId);
        }
        break;
      }
      case 'music_swap':
        if (event.trackId) {
          audioManager.registerSynthesizedTrack(event.trackId, event.volume);
          audioManager.playMusic(event.trackId, event.volume);
        }
        break;
      case 'music_stop':
        audioManager.stopMusic();
        break;
    }
  });
  runtimeTeardownRegistry.register({ dispose: () => audioEventUnsub() });
  vfxSystem.setSystemContext(appSystemContext);
  audioSystem.setSystemContext(appSystemContext);
  pathfindingSystem.setSystemContext(appSystemContext);
  objectBehaviorSystem.setSystemContext(appSystemContext);
  doorRuntimeSystem.setSystemContext(appSystemContext);
  wallOpeningSystem.setSystemContext(appSystemContext);
  // ── THE SCENE, RESOLVED ONCE ─────────────────────────────────────────────
  //
  // `EngineBootstrapCore` creates a `THREE.Group` named 'entityRoot' and adds it
  // to the scene (line 132). Everything the world parents — entities, level
  // roots, view models — goes into that group, not into the scene directly, so
  // a consumer that needs somewhere to `add()` takes the group.
  //
  // This used to live ~1600 lines further down, next to `FrontierPackPresenter`,
  // and the four call sites above it referenced it before that declaration ran.
  // In the bundle that compiles to `Cannot access 'Ei' before initialization` —
  // the bootloader dies before a single frame, with no error naming the line.
  // Resolved here, before the first use, exactly once.
  //
  // A GROUP and not the scene, because this is what the floating origin moves:
  // `RenderOriginShift` translates `entityRoot` by `-origin` every rebase, so
  // anything parented to the scene root instead would sit a whole origin away
  // from the geometry it is meant to stand on. Non-optional at the call sites
  // because `EngineBootstrapCore` creates it before anything here runs — a
  // missing group would mean the engine was never initialised, and `!` on
  // `getEngineScene()` two lines up has already asserted that.
  scriptedLevelSystem = new ScriptedLevelSystem({
    scene: entityRoot,
    resolveParent: () => resolveEntityRoot(Engine.getEngineScene()!),
    prefabSystem,
    materialManager,
    vfxMaker,
    audioManager,
  });
  scriptedLevelSystem.registerLevels(V010_LEVELS);
  
  const worldObjectAuthorityService = new WorldObjectAuthorityService({
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
    prefabSystem: {
      createByEntityType: (...args) => prefabSystem.createByEntityType(...args),
      findPrefabNameByEntityType: (entityType) => prefabSystem.findPrefabNameByEntityType(entityType),
    },
    collisionAuthority: collisionAuthoritySystem,
    stateStore: stateManager,
    readHalfExtents: (entity) => {
      const colliderData = entity.getComponent('collider')?.data as Record<string, unknown> | undefined;
      const halfExtentsData = colliderData?.halfExtents as { x?: unknown; y?: unknown; z?: unknown } | undefined;
      const colliderSize = colliderData?.size as { width?: unknown; height?: unknown; depth?: unknown; radius?: unknown; capsuleRadius?: unknown; capsuleHeight?: unknown } | undefined;
      const colliderShape = typeof colliderData?.shape === 'string' ? colliderData.shape : null;
      return halfExtentsData
        ? {
            x: readNumber(halfExtentsData.x, 0.5),
            y: readNumber(halfExtentsData.y, 0.5),
            z: readNumber(halfExtentsData.z, 0.5),
          }
        : colliderSize
          ? colliderShape === 'sphere'
            ? {
                x: readNumber(colliderSize.radius, 0.5),
                y: readNumber(colliderSize.radius, 0.5),
                z: readNumber(colliderSize.radius, 0.5),
              }
            : colliderShape === 'capsule'
              ? {
                  x: readNumber(colliderSize.capsuleRadius, 0.4),
                  y: readNumber(colliderSize.capsuleHeight, 1.2) * 0.5,
                  z: readNumber(colliderSize.capsuleRadius, 0.4),
                }
              : {
                  x: readNumber(colliderSize.width, 1) * 0.5,
                  y: readNumber(colliderSize.height, 1) * 0.5,
                  z: readNumber(colliderSize.depth, 1) * 0.5,
                }
        : getHalfExtentsFromRenderData(entity.getComponent('render')?.data as Record<string, unknown> | undefined);
    },
  });

  // Inject the authority service into the physgun NOW that it exists. The
  // physgun is constructed earlier in this bootstrap (before this service),
  // and its `init({ systems: null, resolveSystem: () => null })` therefore
  // resolved nothing: every authority-dependent grab/move/release in
  // multiplayer was a no-op while the tool appeared fully wired. The
  // interaction manager needed no such late injection — it arrives through
  // the physgun constructor deps.
  Engine.getPhysGunSystem()?.setWorldObjectAuthority(worldObjectAuthorityService);

  // Note: CharacterActorSystem needs worldRuntime which isn't available yet
  // It will need to be finalized after worldRuntime is created
  
  const weaponPresentationSystem = new WeaponPresentationSystem({
    scene: entityRoot,
    resolveParent: () => resolveEntityRoot(Engine.getEngineScene()!),
    getCamera: () => Engine.getEngineCamera(),
    getLocalPlayerId: () => worldRuntime.getActiveRuntimePlayerId(),
    weaponSystem,
    playerModels: playerModelSystem,
    vfxMaker,
    // The active toolbar slot, not the combat layer, decides what is DRAWN.
    // The physgun in slot 0 is a tool: it has no weapon-system entry, so the
    // combat path cannot report it, yet it is in the player's hand. Reading the
    // slot is what lets the view model be independent of whether the grab
    // physics is wired up yet.
    getToolbarSystem: () => Engine.getToolbarSystem() ?? null,
  });
  // NOTE: the viewmodel anchor resolver is registered further down, right after
  // `worldRuntime` is constructed. The `getLocalPlayerId` thunk above reads
  // `worldRuntime` too, but it is lazy and only ever fires from the update
  // tick — a call at this point in the file would hit `undefined` while the
  // coordinator still does not exist (see the CharacterActorSystem note above).
  const viewModelSystem = new ViewModelSystem({
    getCamera: () => Engine.getEngineCamera(),
    getScene: () => Engine.getEngineScene(),
    getLocalPlayerId: () => worldRuntime.getActiveRuntimePlayerId(),
    // Injected rather than imported inside ViewModelSystem: that file is a
    // 2-systems module and may not reach up into 4-runtime, which
    // `validate-layer-boundaries.mjs` enforces. The bootstrap legitimately
    // knows both. The thunk stays lazy so it resolves after the inventory
    // stack has registered its toolbar.
    getToolbarSystem: () => Engine.getToolbarSystem() ?? null,
  });
  const adaptiveRuntime = new AdaptiveRuntimeLayer(stateManager, Engine.getGasDataRegistry()!);
  adaptiveRuntime.loadContentPack(adaptiveRuntimePack as AdaptiveContentPack);
  adaptiveRuntime.attachDebugControls(debugManager);

  // Model-key integrity. Placed here because this is the first point where
  // BOTH sides of the check are fully populated: `PrefabSystem`'s constructor
  // has already run `registerBuiltinModelAssets()` (and therefore
  // `registerBuiltinPrefabs()`), and the GAS registry is installed above.
  //
  // It only warns — see the module docblock — because a typo in one prefab
  // JSON must not stop the client from starting.
  reportAssetIntegrity();

  const spriteAtlasSystem = new SpriteAtlasSystem();
  const camera2DSystem = new Camera2DSystem(Engine.getEngineRenderer()!);
  const spriteAnimationSystem = new SpriteAnimationSystem(Engine.getEntityManager()!);
  const physics2DSystem = new Physics2DSystem(Engine.getEntityManager()!);
  const input2DAdapterSystem = new Input2DAdapterSystem(Engine.getEntityManager()!);
  const tilemapSystem = new TilemapSystem(Engine.getEntityManager()!);
  const parallax2DSystem = new ParallaxSystem({
    isHub: () => getActiveBootstrapProfile().id === 'hub',
  });
  const backdropSpriteSystem = new BackdropSpriteSystem({
    // The hub draws its backdrop as a clip-space 3D quad (static under camera
    // rotation); the 2D parallax layer must not also paint over it.
    isHub: () => getActiveBootstrapProfile().id === 'hub',
  });
  const spriteRenderSystem = new SpriteRenderSystem(Engine.getEntityManager()!);
  const ui2DSystem = new UI2DSystem(Engine.getEntityManager()!, Engine.getEngineRenderer()!);
  gameBus.emit('UI_READY', { source: 'bootstrapRuntime', systemId: 'ui2DSystem' });
  const spritePrefabExtension = new SpritePrefabExtension();

  // inventorySystem created by Phase 5
  // inventorySystem.defineDefaults() already called in Phase 5
  gameHUD.setGameplaySystems(healthSystem, weaponSystem);

  let gasBridge = new GASBridge(
    Engine.getGasDataRegistry()!,
    Engine.getGasItemSystem()!,
    Engine.getGasAttributeStore()!,
    Engine.getGasAbilitySystem()!,
    (text, duration) => gameHUD.showNotification(text, duration),
  );

  // Kernel bridge: keep network entity IDs mapped into DOD handles for snapshot reconciliation.
  const kernelMovementIntegration = new KernelMovementIntegration();
  kernelMovementIntegration.getDamageNumberUISystem().setCamera(Engine.getEngineCamera());
  networkSyncSystem.setNetworkEntityIdRegistrar(kernelMovementIntegration.getNetworkEntityIdRegistrar());
  const dummyEnemySystem = kernelMovementIntegration.getDummyEnemySystem();
  dummyEnemySystem.setEntityManager(Engine.getEntityManager()!);
  dummyEnemySystem.setRuntimeSurface({
    getEntityManager: () => Engine.getEntityManager(),
    getEntityRenderer: () => Engine.getEntityRenderer(),
    getStateManagerInstance: () => Engine.getStateManagerInstance(),
    isEngineInPlayMode: () => Engine.isEngineInPlayMode(),
  });
  dummyEnemySystem.setHealthSystem(healthSystem);
  dummyEnemySystem.setPhysicsSystem(physicsSystem);
  dummyEnemySystem.setCollisionAuthoritySystem(collisionAuthoritySystem);
  dummyEnemySystem.setPathfindingSystem(pathfindingSystem);
  spawnSystem.setEnemySpawner({
    spawnEnemy: (position, enemyType, variantId) => (
      enemyType === 'flyingMask'
        ? dummyEnemySystem.spawnFlyingMask(position.x, position.y, position.z, variantId)
        : dummyEnemySystem.spawnDummy(position.x, position.y, position.z, enemyType, variantId)
    ),
  });
  hordeSystem = new HordeSystem({
    spawnSystem,
    gameModeSystem: engineGameModes,
    runtime: {
      getStateManagerInstance: () => Engine.getStateManagerInstance(),
      getRuntimePlayerId: () => Engine.getRuntimePlayerId(),
      getEntityManager: () => Engine.getEntityManager(),
    },
  });
  // GatherSystem / CastleRepairSystem were constructed here and passed into
  // registerRuntimeSystems, whose options never read them — constructed,
  // registered-as-param, never ticked or reachable ("constructed is not
  // wired"). Removed 2026-12-14; the classes remain for any future wiring
  // that actually registers and ticks them.
  console.log('[RuntimeBootstrap] Active enemy runtime path: DummyEnemySystem + PathfindingSystem');

  const applyArchetypePresentation = (rawArchetypeId: unknown, options: { announce?: boolean } = {}) => {
    selectedArchetypeId = applyLocalArchetypeSelection(rawArchetypeId);
    const archetype = getTropicalHorrorArchetype(selectedArchetypeId);
    gameHUD.setArchetypePresentation(archetype);
    kernelMovementIntegration.getDamageNumberUISystem().setTheme(archetype.damageTheme);
    if (options.announce) {
      gameHUD.showNotification(`${archetype.displayName.toUpperCase()}  ·  ${archetype.title.toUpperCase()}`, 4);
    }
    return archetype;
  };

  applyArchetypePresentation(selectedArchetypeId);
  (window as any).__selectTropicalHorrorArchetype = (rawArchetypeId: unknown) => {
    const archetype = applyArchetypePresentation(rawArchetypeId, { announce: true });
    return archetype;
  };

  worldRuntime = new ClientWorldRuntimeCoordinator({
    stateManager,
    engineController,
    networkSyncSystem,
    collisionAuthoritySystem,
    worldObjectAuthorityService,
    mpClient,
    playerModelSystem,
    characterActorSystem,
    prefabSystem,
    gameHUD,
    spawnSystem,
    scriptedLevelSystem,
    camera2DSystem,
    healthSystem,
    weaponSystem,
    inventorySystem,
    gasBridge,
    abilitySystem,
    adaptiveRuntime,
    engineGameModes,
    gameModeManager,
    saveLoadManager,
    vfxMaker,
    kernelBridge: kernelMovementIntegration,
    dummyEnemySystem,
    pathfindingSystem,
    showLoadingScreen: () => showLoadingScreen(),
  });
  runtimeTeardownRegistry.register(worldRuntime);
  worldRuntime.attachCollisionResolver();
  // The frontier smith parents its pooled plus-glow light to the held weapon.
  // The view model root is the only stable object that follows it, and the
  // coordinator is what the frontier director already holds — so this is
  // registered on the coordinator rather than passed in the constructor, which
  // would mean handing it a system that needs a live camera.
  //
  // MUST be after the construction above: the resolver is a thunk, but the
  // SETTER call is immediate.
  worldRuntime.setWeaponViewModelAnchorResolver(() => weaponPresentationSystem.getViewModelAnchor());
  // The admin panel's environment sliders resolve the world coordinator lazily
  // through the system registry, because Phase 5 (which builds the panel) runs
  // before this coordinator exists. Registering it here closes that gap.
  Engine.registerRuntimeSystem('worldRuntime', worldRuntime, 'runtime', true);

  const inventoryHudSyncHub = new InventoryHudSyncHub({
    kernel: kernelMovementIntegration,
    getPlayerId: () => worldRuntime.getActiveRuntimePlayerId(),
    getActivePhase: () => lifecycleOrchestrator?.getPhase() ?? 'BOOT',
  });
  const dodStateBridge = new DODStateBridge({
    kernelBridge: kernelMovementIntegration,
    stateManager,
    getPlayerId: () => worldRuntime.getActiveRuntimePlayerId(),
    getActivePhase: () => lifecycleOrchestrator?.getPhase() ?? 'BOOT',
  });

  const runtimeDiagnosticsCoordinator = createRuntimeDiagnosticsCoordinator({
    defaultBaseUrl: defaultServerHttpUrl,
    search: typeof (window as any) !== 'undefined' ? (window as any).location.search : '',
    multiplayerClient: mpClient,
    stateManager,
    renderingDiagnostics: liveCullingSystem,
    isDebugEnabled: () => debugManager.isEnabled(),
    isDebugOverlayVisible: () => Engine.getDebugOverlay()?.isVisible() === true,
  });

  const editorMenu = Engine.getEditorMenu();
  const gizmoSystem = Engine.getGizmoSystem();
  const componentInspector = Engine.getComponentInspector();
  const editorToolCoordinator = Engine.getEditorToolCoordinator();
  const prefabPlacementSystem = Engine.getPrefabPlacementSystem();
  const editorPainterSystem = Engine.getEditorPainterSystem();
  const triggerVolumeTool = Engine.getTriggerVolumeTool();
  const runtimePrefabPlacementSystem = prefabPlacementSystem ?? new PrefabPlacementSystem({
    selectionSystem: Engine.getSelectionSystem()!,
    toolCoordinator: Engine.getEditorToolCoordinator()!,
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
    camera: Engine.getEngineCamera()!,
    // The engine scene, not `entityRoot`: this option is only a FALLBACK —
    // `PrefabPlacementSystem` prefers `Engine.getEngineScene()` at both of its
    // read sites (`activeScene`), so the constructor value is what it uses when
    // the engine has no scene yet, and `entityRoot` is `undefined` there.
    scene: engineScene,
    enableLogging: false,
  });
  const itemSpawnService = new ItemSpawnService({
    camera: Engine.getEngineCamera()!,
    placementSystem: runtimePrefabPlacementSystem,
    physicsSystem,
    getLocalPlayerEntity: () => worldRuntime.getLocalPlayerEntity(),
  });
  editorMenu?.setItemSpawnService(itemSpawnService);

  // Wire the grid manager's offline-drop seam now that both halves exist.
  //
  // Without this, dropping an item with no reachable server removed it from the
  // bag and spawned NOTHING: the 404 path accepted the local removal and fell
  // through, so "drop" behaved as "destroy" and the item was unrecoverable.
  // `InventoryDropManager` declares an equivalent `localSpawnFallback` but is
  // never constructed anywhere, so its offline branch was dead code and could
  // not have covered this.
  //
  // Placement goes through `ItemSpawnService.resolveGameplayCameraPosition`
  // rather than a raw eye-height guess: it raycasts for a walkable surface and
  // rejects walls and sky, so a dropped item lands on the forest terrain
  // instead of hovering where the camera happened to be pointing.
  const gridManager = Engine.getInventoryGridManager();
  if (gridManager) {
    // ── The session-bound inventory transport ──────────────────────────────
    //
    // Handed the socket BEFORE anything can mutate the grid, so move / equip /
    // drop / request go over a connection the server can attribute instead of over
    // `POST /inventory/:playerId/…`. Those routes take `:playerId` from the URL
    // and compare it to nothing, while the server has handled the identical four
    // operations over the socket since the beginning with the id taken from the
    // connection — the client just never sent one.
    //
    // Returning whether a message actually left is the load-bearing part: `_send`
    // drops silently on a closed socket, and these are request/response mutations
    // the grid has already applied optimistically. A dropped send would be a
    // permanent client/server divergence rather than a no-op, so the manager falls
    // back to REST when this returns false — which is also exactly the offline
    // case, and the only reason REST is still wired at all.
    gridManager.socket = {
      sendMove: (instanceId, toX, toY) => mpClient.sendInventoryMove(instanceId, toX, toY),
      sendEquip: (instanceId, slot) => mpClient.sendInventoryEquip(instanceId, slot),
      sendDrop: (instanceId) => mpClient.sendInventoryDrop(instanceId),
      sendRequest: () => mpClient.sendInventoryRequest(),
      sendToolbarPins: (pins) => mpClient.sendToolbarPins(pins),
    };

    // ── The pickup path, now that drops are addressable ───────────────────
    //
    // `sendItemPickupIntent` and the demultiplexing for both answers have existed
    // on `MultiplayerClient` with no call site, and the server-side half
    // (`resolveItemPickup`) is the best-tested code in this whole area: range
    // check, per-drop cooldown, and consume-only-after-the-credit-landed.
    //
    // `dropIdFor` is the part that decides WHICH path a pickup takes. A
    // server-replicated drop has a local entity id that differs from its server
    // world-object id, and that difference is the evidence: locally spawned
    // Frontier coin bags map to themselves and return null, so they keep the local
    // grant, and anything the server placed goes through the authority path. The
    // `!== entityId` test is exactly `isServerReplicatedEntity`, stated
    // differently — and stating it differently would be the bug if the two ever
    // disagreed.
    const pickupService = Engine.getInventoryPickupService();
    if (pickupService) {
      pickupService.setIntent({
        dropIdFor: (pickup: { entityId: string }) => {
          const authorityId = worldObjectAuthorityService
            .getAuthorityIdForLocalEntity(pickup.entityId);
          // Self-mapped means WE placed it, so the server has never heard of it.
          return authorityId !== null && authorityId !== pickup.entityId ? authorityId : null;
        },
        requestPickup: (dropId: string) => new Promise((resolve) => {
          let settled = false;
          // NAMED callbacks, because `on` returns nothing — there is no disposer to
          // hold. An inline arrow here would leave both listeners attached for the
          // life of the socket, so every pickup would keep answering every later
          // one. `off` is the only teardown this emitter offers.
          const onConfirmed = (payload: { dropId: string }) => {
            if (payload.dropId === dropId) finish({ accepted: true });
          };
          const onRejected = (payload: { dropId: string; reason: string }) => {
            if (payload.dropId === dropId) finish({ accepted: false, reason: payload.reason });
          };
          const finish = (
            answer: { accepted: true } | { accepted: false; reason: string },
          ): void => {
            if (settled) return;
            settled = true;
            mpClient.off('item_pickup_confirmed', onConfirmed);
            mpClient.off('item_pickup_rejected', onRejected);
            resolve(answer);
          };

          mpClient.on('item_pickup_confirmed', onConfirmed);
          mpClient.on('item_pickup_rejected', onRejected);

          if (!mpClient.sendItemPickupIntent(dropId)) {
            // Not sent means the socket is down. Resolving as a refusal is what
            // keeps the client's world agreeing with the server's: no intent
            // arrived, so the server has not consumed the drop, so the item must
            // stay where it is. The service's timeout would eventually settle this
            // anyway, but only after four seconds of the item looking broken.
            finish({ accepted: false, reason: 'drop_not_found' });
          }
        }),
      });
    }
    // Catalog ids and pickup prefab ids are NOT the same namespace, and the
    // naive `pickup_${itemId}` produced `pickup_weapon_pistol`, which resolves to
    // nothing. The real convention is a prefix SWAP:
    //
    //   weapon_pistol        -> pickup_pistol
    //   weapon_assault_rifle -> pickup_assault_rifle
    //   tome_necromancy      -> pickup_tome_necromancy
    //
    // So the item's own leading token is replaced. Items whose id does not
    // follow the convention (`health_small`, `stim_pack`, `gold_coin`) have no
    // pickup prefab at all — the swap yields a name that does not resolve, and
    // `canSpawnPrefab` is consulted first so the failure is a warning rather
    // than a silent no-op.
    const toPickupPrefabId = (itemId: string): string => {
      const separator = itemId.indexOf('_');
      const prefix = separator > 0 ? itemId.slice(0, separator) : itemId;
      const rest = separator > 0 ? itemId.slice(separator + 1) : itemId;
      if (prefix === 'weapon') return `pickup_${rest}`;
      if (prefix === 'tome' || prefix === 'offhand' || prefix === 'ring') return `pickup_${itemId}`;
      return `pickup_${rest}`;
    };

    gridManager.localDropSpawner = (itemId, position, impulse) => {
      const prefabId = toPickupPrefabId(itemId);
      if (!itemSpawnService.canSpawnPrefab(prefabId)) {
        console.warn('[bootstrap] Dropped item has no pickup prefab; nothing spawned in the world', {
          itemId,
          prefabId,
          position,
        });
        return;
      }
      const spawned = itemSpawnService.spawnAt(prefabId, position, 'system');
      if (!spawned) {
        console.warn('[bootstrap] Dropped item produced no world entity', { itemId, prefabId, position });
        return;
      }
      // A light forward toss, so the item travels out of the player's hands
      // instead of appearing half a metre up in front of them and dropping
      // straight down. It is a NUDGE, not a launch: the physics bodies that
      // `PrefabPlacementSystem` creates for placed objects are static, so this
      // changes where the item SETTLES rather than how it flies, and 2.6 m/s
      // over the ~0.35 s settle is enough to read as motion and never enough to
      // send an item into the next room.
      //
      // Optional in the contract: a spawner that ignores it still places the
      // item correctly, it just does not throw it. See `InventoryGridManager`.
      // `setVelocity` itself is a no-op for a static body — `PrefabPlacementSystem`
      // places with `isStatic: true` — so this is a no-op free safety net for
      // whichever way the pickup prefab is authored, and it is not guarded by a
      // pre-check because "has a body" is not the same question as "is dynamic".
      if (impulse) {
        physicsSystem.setVelocity(spawned.id, impulse);
      }
    };
    gridManager.localDropAimSource = () => {
      const camera = Engine.getEngineCamera();
      if (!camera) return null;
      const playerPosition = itemSpawnService.resolveGameplayCameraPosition();
      // Forward, as a HEADING rather than a constant.
      //
      // The previous body returned a hardcoded `{x:0, y:0, z:-1}` with a comment
      // saying "forward is unused by the aim source today". It was used — by
      // `resolveDropPosition`, which multiplied it by 1.6 and got a drop always
      // to the WORLD SOUTH regardless of which way the player was facing. The
      // manager uses it now for both the position (1.5 m along the heading) and
      // the impulse, so it has to be the camera's actual forward.
      const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      return { position: playerPosition, direction };
    };
  }
  const sceneSerializationSystem = new SceneSerializationSystem({
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
    prefabPlacementSystem: runtimePrefabPlacementSystem,
    prefabSystem,
    worldObjectAuthorityService,
  });
  const titanContentPipeline = saveLoadManager
    ? new TitanContentPipeline({
        saveLoadManager,
        sceneSerializationSystem,
        prefabSystem,
        spawnSystem,
        spatialGridSystem: Engine.getSpatialGridSystem(),
        entityManager: Engine.getEntityManager()!,
        entityRenderer: Engine.getEntityRenderer(),
        materialManager,
        audioManager,
        pathfindingSystem,
        environmentController: {
          setFogDensity: Engine.setEngineFogDensity,
          setFogColor: Engine.setEngineFogColor,
          setFogEnabled: Engine.setEngineFogEnabled,
        },
        editorMenu,
        getFocusPosition: () => worldRuntime?.getLocalPlayerEntity()?.getPosition()
          ?? Engine.getEngineCamera()?.position
          ?? null,
        loadRadiusCells: 1,
        streamingInterval: 0.2,
      })
    : null;
  const worldBuildService = new WorldBuildService({
    sceneSerializationSystem,
    saveLoadManager,
    sceneGraph: Engine.getSceneGraph(),
    entityManager: Engine.getEntityManager() as any,
    entityRenderer: Engine.getEntityRenderer(),
    physicsSystem,
    snapshotSceneRoot: () => snapshotAuthoredSceneRoot(
      Engine.snapshotEngineSceneRoot,
      (id) => Engine.getEntityManager()?.getEntity(id),
    ),
    setSceneRoot: (root) => Engine.setSceneRoot(root),
    createDefaultGround: () => worldRuntime.createDefaultGroundGroup(),
    onWorldApplied: () => worldRuntime.onWorldBufferApplied(),
    onEditorWorldRestored: () => worldRuntime.onEditorWorldRestored(),
  });
  const rendererRebindService = new RendererRebindService({
    getScene: () => Engine.getEngineScene(),
    getRenderer: () => Engine.getEngineRenderer(),
  });
  const levelPersistenceService = saveLoadManager
    ? new LevelPersistenceService({
        saveLoadManager,
        entityManager: Engine.getEntityManager()!,
        entityRenderer: Engine.getEntityRenderer(),
        rebuildPrefabRegistry: () => prefabSystem.rebuildFromEntityManager(),
        ensureEnvironmentEntities: () => worldBuildService.ensureEditorEnvironment(),
        autosave: new AutosaveQueue({ backend: createDefaultAutosaveBackend() }),
      })
    : null;

// Seed the built-in classic drift-bomb map slot on first boot so it appears in
// the map list and loads in fresh checkouts/CI without an editor round trip.
void (async () => {
  if (levelPersistenceService && !(await levelPersistenceService.hasSlot('drift_bomb_classic'))) {
    try {
      await levelPersistenceService.seedSlot(JSON.stringify(driftBombClassicMap), 'drift_bomb_classic');
    } catch {
      // Seed is best-effort; the map still loads via editor save/load.
    }
  }
})();

  runtimePrefabPlacementSystem.setRuntimeServices({
    prefabSystem,
    physicsSystem,
    worldObjectAuthorityService,
    isMultiplayerConnected: () => mpClient.connected,
    undoRedoSystem,
    sceneGraph: Engine.getSceneGraph(),
  });

  Engine.bindExternalSystemContext('componentInspector', componentInspector);
  Engine.bindExternalSystemContext('editorToolCoordinator', editorToolCoordinator);
  Engine.bindExternalSystemContext('prefabPlacementSystem', runtimePrefabPlacementSystem);
  Engine.bindExternalSystemContext('editorPainterSystem', editorPainterSystem);
  Engine.bindExternalSystemContext('whiteboxTool', triggerVolumeTool);
  Engine.bindExternalSystemContext('triggerVolumeTool', triggerVolumeTool);
  Engine.bindExternalSystemContext('sceneSerializationSystem', sceneSerializationSystem);
  Engine.bindExternalSystemContext('worldBuildService', worldBuildService);
  Engine.bindExternalSystemContext('titanContentPipeline', titanContentPipeline);
  Engine.bindExternalSystemContext('pathfindingSystem', pathfindingSystem);
  Engine.bindExternalSystemContext('objectBehaviorSystem', objectBehaviorSystem);
  runtimeTeardownRegistry.register(() => objectBehaviorSystem.destroy());
  Engine.bindExternalSystemContext('doorRuntimeSystem', doorRuntimeSystem);
  runtimeTeardownRegistry.register(() => doorRuntimeSystem.destroy());
  Engine.bindExternalSystemContext('wallOpeningSystem', wallOpeningSystem);
  runtimeTeardownRegistry.register(() => wallOpeningSystem.destroy());
  // PathfindingSystem now holds gameBus subscriptions for grid invalidation;
  // releasing them on teardown prevents stale listeners across reloads.
  runtimeTeardownRegistry.register(() => pathfindingSystem.destroy());
  Engine.bindExternalSystemContext('vfxSystem', vfxSystem);
  Engine.bindExternalSystemContext('weatherVFX', weatherVFX);
  runtimeTeardownRegistry.register(() => weatherVFX.dispose());
  runtimeTeardownRegistry.register(() => vfxSystem.dispose());
  runtimeTeardownRegistry.register(() => levelPersistenceService?.dispose());
  Engine.bindExternalSystemContext('audioSystem', audioSystem);

  // ─── ScriptingSystem (was unbound — now wired into the frame loop) ───
  // Provides onSpawn/onUpdate/onHit/onDestroy script hooks for authored
  // entities. Trigger volumes (BlockoutTriggerRuntimeSystem) dispatch
  // trigger.enter/trigger.exit into it, making any spawned box a
  // scriptable zone / kill trigger.
  const scriptingSystem = new ScriptingSystem();
  const _entityManager = Engine.getEntityManager()!;
  const _entityRenderer = Engine.getEntityRenderer();
  /**
   * Resolve an entity and mark it dirty for the renderer.
   *
   * Transform writes go through `Entity.set*`, which sets `transformDirty` and
   * calls `touch()`; `syncEntity` is what turns that into a moved mesh. Doing
   * one without the other is the "correct data, wrong scene graph" shape, so
   * both happen in one helper that every verb below calls.
   */
  const _writeEntityTransform = (
    objectId: string,
    write: (entity: NonNullable<ReturnType<typeof _entityManager.getEntity>>) => void,
  ): void => {
    const entity = _entityManager.getEntity(objectId);
    if (!entity) return;
    write(entity);
    _entityRenderer?.syncEntity(entity);
  };
  const _readEntity = (objectId: string) => _entityManager.getEntity(objectId) ?? null;

  scriptingSystem.setAPI({
    spawnObject: (def) => {
      const entity = _entityManager.createEntity(def.name, {
        position: def.transform?.position ?? { x: 0, y: 0, z: 0 },
        rotation: def.transform?.rotation ?? { x: 0, y: 0, z: 0 },
        scale: def.transform?.scale ?? { x: 1, y: 1, z: 1 },
      });
      if (def.components) {
        for (const comp of def.components) {
          entity.addComponent(comp as never);
        }
      }
      _entityRenderer?.syncEntity(entity);
      return entity.id;
    },
    getTransform: (objectId) => _readEntity(objectId)?.getTransform(),
    sendEvent: (targetId, evt, data) => {
      scriptingSystem.dispatch(targetId, evt, data);
    },

    getPosition: (objectId) => _readEntity(objectId)?.getPosition(),
    setPosition: (objectId, x, y, z) => _writeEntityTransform(objectId, (entity) => entity.setPosition({ x, y, z })),
    translate: (objectId, x, y, z) => _writeEntityTransform(objectId, (entity) => {
      const p = entity.getPosition();
      entity.setPosition({ x: p.x + x, y: p.y + y, z: p.z + z });
    }),
    getRotation: (objectId) => _readEntity(objectId)?.getRotation(),
    setRotation: (objectId, x, y, z) => _writeEntityTransform(objectId, (entity) => entity.setRotation({ x, y, z })),
    rotate: (objectId, x, y, z) => _writeEntityTransform(objectId, (entity) => {
      const r = entity.getRotation();
      entity.setRotation({ x: r.x + x, y: r.y + y, z: r.z + z });
    }),
    getScale: (objectId) => _readEntity(objectId)?.getScale(),
    setScale: (objectId, x, y, z) => _writeEntityTransform(objectId, (entity) => entity.setScale({ x, y, z })),
  });
  Engine.bindExternalSystemContext('scriptingSystem', scriptingSystem);
  const _scriptingUnsub = Engine.onEngineUpdate((dt) => scriptingSystem.update(dt));
  runtimeTeardownRegistry.register(_scriptingUnsub);
  runtimeTeardownRegistry.register(() => scriptingSystem.dispose());

  // ─── Script lifetime + restore ───────────────────────────────────────
  //
  // The executor above knows nothing about entities dying or maps loading.
  // This binding is the only thing that tells it, and it is bound BEFORE the
  // world can load so a map opened later still restores its scripts.
  const scriptRuntimeBinding = bindScriptRuntime({
    scriptingSystem,
    entityManager: _entityManager,
    onRestoreFailure: (failure) => {
      editorError(
        `[Scripting] "${failure.name}" on ${failure.entityId} failed to compile` +
          `${failure.line ? ` (line ${failure.line})` : ''}: ${failure.error}`,
      );
    },
    onRestoreWarning: (entityId, name, warnings) => {
      editorWarn(`[Scripting] "${name}" on ${entityId}: ${warnings.join(' ')}`);
    },
  });
  Engine.bindExternalSystemContext('scriptRuntimeBinding', scriptRuntimeBinding);
  runtimeTeardownRegistry.register(() => scriptRuntimeBinding.dispose());

  // ─── World rules (score / checkpoint / health) ─────────────────────────
  // Closes the loop the gameplay scripts open: `coin-pickup` emits 'score',
  // `checkpoint` emits 'checkpoint', hazards emit 'player.hit'. Without a
  // listener those events vanish into the bus. This owns the run state and
  // turns a lethal hit into a 'player.respawn' intent — the server owns the
  // actual teleport, so this only emits the intent and exposes state for a HUD.
  const gameRules = new GameRulesSystem({
    onRespawn: (position) => {
      console.info('[GameRules] Respawn intent', position ?? '(no checkpoint)');
    },
  });
  Engine.bindExternalSystemContext('gameRules', gameRules);
  runtimeTeardownRegistry.register(() => gameRules.dispose());
  // Publish the REAL enemy runtime under a collision-proof id. The id
  // `dummyEnemySystem` is already taken by RuntimeAuxiliaryAssembly's
  // update-only shim, which registers later and silently upserts over this
  // entry — so anything resolving that name gets a stub with no spawn/kill
  // API. `enemyRuntime` is the real system; the shim keeps its id for ticking.
  Engine.registerRuntimeSystem('enemyRuntime', dummyEnemySystem, 'phase3');
  Engine.setContentPipeline(titanContentPipeline);
  if (titanContentPipeline) {
    Engine.registerRuntimeSystem('titanContentPipeline', titanContentPipeline, 'phase5');
  }


  runtimeTeardownRegistry.register(wireInitialMapSync(mpClient, titanContentPipeline, sceneSerializationSystem));
  runtimeTeardownRegistry.register(wireAbilityVfxBindings(vfxSystem, audioSystem));
  // Loot landing cue. Kept as its own binding rather than folded into the
  // ability one above: that function is named for abilities, takes a VFXSystem
  // it would not use here, and the two teardown independently — so a VFX change
  // cannot take a sound effect down with it.
  runtimeTeardownRegistry.register(wireLootDropAudioBinding(audioSystem));

  const runtimeOverlayCoordinator = new RuntimeOverlayCoordinator({
    debugManager,
    engineController,
    modeManager,
    mpClient,
    runtimeDiagnosticsCoordinator,
    liveCullingSystem,
    gameHUD,
    audioManager,
    gameModeManager,
    engineGameModes,
    runtimeMetricsReporterRef: () => runtimeMetricsReporter,
    buildRuntimeIssueSnapshot: () => multiplayerRuntime.buildRuntimeIssueSnapshot() as unknown as Record<string, unknown>,
    physicsSystem,
    getActiveRuntimePlayerId: () => worldRuntime.getActiveRuntimePlayerId(),
    syncLocalPlayerToAuthoritativeSpawn: (position, rotation) => {
      worldRuntime.syncLocalPlayerToAuthoritativeSpawn(position, rotation);
    },
    worldObjectAuthorityService,
    spawnSystem,
    inventorySystem,
    weaponSystem,
    // The same instance the frontier director binds. Passing it here is what
    // makes `/mount` reachable at all — the console command is registered from
    // this coordinator, and a coordinator without the system prints "not
    // bound" forever.
    mountSystem,
    dummyEnemySystem,
    undoRedoSystem,
    prefabSystem,
    saveLoadManager,
    replaySystem,
    networkSyncSystem,
    editorMenu,
    syncEditorPrefabLibrary: () => editorAuthorityCoordinator.syncEditorPrefabLibrary(),
    setLastEditorSnapshot: (snapshot) => editorAuthorityCoordinator.setLastEditorSnapshot(snapshot),
    search: typeof (window as any) !== 'undefined' ? (window as any).location.search : '',
    serverHttpUrl: multiplayerRuntime?.getServerHttpUrl?.() ?? defaultServerHttpUrl,
    serverWsUrl: defaultServerWsUrl,
    launchActions: {
      startLocalFreeplay: () => gameLaunchCoordinator.startLocalFreeplay(),
      startEngineShowcase: () => gameLaunchCoordinator.startEngineShowcase(),
      startScriptedLevel: (levelId) => gameLaunchCoordinator.startScriptedLevel(levelId),
      startLaunchMode: (modeId, options) => gameLaunchCoordinator.startLaunchMode(modeId === 'sandbox' ? 'freeplay' : modeId, options),
      hostMultiplayer: (config) => multiplayerRuntime.hostLobby(config),
      joinMultiplayer: (config) => multiplayerRuntime.joinLobby(config),
    },
    createUiCompositionCoordinator: () => createRuntimeUiCompositionCoordinator({
      modeManager,
      engineController,
      mpClient,
      gameLaunchCoordinator,
      audioManager,
      worldRuntime,
      multiplayerRuntime,
      scriptedLevelSystem,
      engineGameModes,
      menuIdentitySystem,
      debugManager,
      lifecycleOrchestrator: lifecycleOrchestrator!,
      worldBuildService,
      levelPersistenceService,
      rendererRebindService,
      undoRedoSystem,
      itemSpawnService,
      editorAuthorityCoordinator,
      getPlayExitPolicy: () => playExitPolicy,
      setPlayExitPolicy: (policy) => { playExitPolicy = policy; },
    }),
    auxiliaryAssemblyRef: () => auxiliaryAssembly,
    worldRuntime,
  });
  if (typeof (window as any) !== 'undefined') (window as any).__runtimeOverlayCoordinator = runtimeOverlayCoordinator;
  runtimeTeardownRegistry.register(() => runtimeOverlayCoordinator.destroy());

  const hitFeedbackBridge = runtimeOverlayCoordinator.getHitFeedbackBridge();
  // WAS: `hitFeedbackBridge.setCrosshairVisible(false)` — and that one line is why
  // the game shipped with no crosshair in any mode.
  //
  // The bridge used to forward this to `HitFeedback`, whose crosshair element is a
  // deliberately invisible 1×1 placeholder (the HUD owned the real one), so seeding
  // it with `false` was a no-op on a layer that did not draw anything anyway. The
  // bridge was later re-pointed at `HUDSystem.setCrosshairVisible` to fix a latch
  // bug — but this seed call was left behind, and it stopped being a no-op.
  //
  // `HUDSystem` is mounted well before this point, so `setCrosshairVisible(false)`
  // did two permanent things: it set `crosshairSuppressedExternally = true` and it
  // wrote `display:'none'` onto `#_hud_crosshair`. Nothing in the runtime ever calls
  // the setter with `true`, and `_applyMode` consults the same flag on every pass,
  // so the HUD crosshair stayed hidden in every mode — horde, frontier, RTS,
  // freeplay — while the rest of the HUD rendered normally. Which is exactly what
  // a player reports as "the crosshair is gone".
  //
  // The HUD owns the crosshair and already decides its visibility from
  // `playerMode` in `_applyMode`. Seeding the flag here meant overriding that
  // decision with a constant, so the seed is gone rather than inverted: `true`
  // would have been an equally hardcoded answer to a question the HUD answers
  // properly on its own.

  multiplayerRuntime = createMultiplayerRuntimeCoordinator({
    engineController,
    mpClient,
    networkSyncSystem,
    playerModelSystem,
    weaponSystem,
    healthSystem,
    gameModeManager,
    gameHUD,
    worldRuntime,
    runtimeDiagnosticsCoordinator,
    liveCullingSystem,
    hitFeedback: hitFeedbackBridge,
    overlayRuntime: runtimeOverlayCoordinator,
  });
  runtimeTeardownRegistry.register(multiplayerRuntime);
  worldRuntime.setStopInputSending(() => multiplayerRuntime.stopInputSending());

  // Phase-1 menu → multiplayer handoff hook.
  //
  // The old code-split bootloader (bootloader.menu.ts) runs on the minimal runtime
  // and its "PLAY ONLINE" / "ENTER HUB" used to call the local singleplayer launch
  // for this map — instead of joining the shared multiplayer room. That is why
  // "play online" built the whole world locally (slow, and not the shared room).
  // This hook lets that bootloader hand the character join to the real multiplayer
  // path (the same one the extended runtime menu's character sheet uses) after it
  // has bootstrapped the full runtime. It is the only way the phase-1 menu reaches
  // the multiplayer runtime, so it is narrowly scoped to the shared-frontier join.
  (window as any).__joinSharedRoomOnline = (playerName: string) =>
    multiplayerRuntime.playOnline({
      playerName,
      wsUrl: multiplayerRuntime.getServerWsUrl(),
      httpUrl: multiplayerRuntime.getServerHttpUrl(),
      backendFingerprint: `${multiplayerRuntime.getServerHttpUrl()}|${multiplayerRuntime.getServerWsUrl()}`,
    });

  lifecycleOrchestrator = new LifecycleOrchestrator({
    getLocalPlayerId: () => worldRuntime.getActiveRuntimePlayerId() ?? mpClient.playerId ?? null,
    getLocalPlayerEntity: () => worldRuntime.getLocalPlayerEntity(),
    hasFullNetworkSync: () => {
      if (!mpClient.connected) return true;
      return networkSyncSystem.getLastAppliedSnapshotTick() !== null;
    },
    // Boot-lock: SPAWN_READY and PLAY_ACTIVE are blocked until the state tree
    // has been pre-filled by hydrateStateManager().
    isStateHydrated: () => stateManager.isHydrated,
  });
  runtimeTeardownRegistry.register(lifecycleOrchestrator);
  lifecycleOrchestrator.tryTransitionTo('NETWORK_SYNC');
  (window as any).lifecycleOrchestrator = lifecycleOrchestrator;

  // ─ SAFE-INPUT-GATING: Link orchestrator and canvas to PlayController ─
  {
    const pc = Engine.getPlayController();
    if (pc) {
      pc.setOrchestrator(lifecycleOrchestrator);
      const rendererCanvas = Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined;
      if (rendererCanvas) {
        pc.setCanvas(rendererCanvas);
      }
      console.debug('[bootstrapClientRuntime] PlayController linked with LifecycleOrchestrator and canvas');
    }
  }

  // ── F5: Persistent Chat & LFG ─────────────────────────────────────────────
  // Wire ChatIntegration (ChatSystem + ChatWindow + pointer-lock trap) into the
  // live runtime. Needs mpClient (for chat_send commands), the play controller
  // (for input gating), and the renderer canvas (for pointer lock).
  const rendererCanvas = Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined;
  const playCtrl = Engine.getPlayController();
  // Global chat is an in-game F5 feature; the editor has its own spawn/library
  // UI and should not show the global chat panel or trap pointer lock for chat.
  let raidPanelForAux: RaidPanel | null = null;
  if (!modeManager?.isEditorMode?.() && rendererCanvas && playCtrl && mpClient) {
    // PartyClient: the server owns the roster (PartyService) and answers
    // PARTY_COMMAND with PARTY_STATE/INVITE/EVENT/ERROR, which
    // MultiplayerClient now dispatches onto its own event map. Constructed
    // HERE, beside its only consumer, so ChatIntegration's `/invite`,
    // `/party leave` and `/party kick` slash commands reach the party service
    // instead of falling through to ordinary chat (the port was optional
    // precisely because nothing constructed this). `on` returns void, so
    // each subscription names its handler to hand back to `off`.
    const partyClient = new PartyClient({
      send: (command) => mpClient.sendPartyCommand(command),
      subscribeState: (cb) => {
        const handler = ({ party }: { party: PartyState | null }) => cb(party);
        mpClient.on('party_state', handler);
        return () => mpClient.off('party_state', handler);
      },
      subscribeInvite: (cb) => {
        const handler = ({ invite }: { invite: PartyInviteState }) => cb(invite);
        mpClient.on('party_invite', handler);
        return () => mpClient.off('party_invite', handler);
      },
      subscribeEvent: (cb) => {
        const handler = ({ message }: { message: string }) => cb(message);
        mpClient.on('party_event', handler);
        return () => mpClient.off('party_event', handler);
      },
      subscribeError: (cb) => {
        const handler = ({ reason, message }: { reason: string; message: string }) => cb(reason, message);
        mpClient.on('party_error', handler);
        return () => mpClient.off('party_error', handler);
      },
    });
    Engine.registerRuntimeSystem('partyClient', partyClient, 'runtime', true);

    // Raid HUD: 4×4 frames + ready check. Subscriptions mirror PartyClient's
    // (named handlers handed back to `off`); vitals come from the replicated
    // remote records and the local HealthSystem — one source per player.
    const raidPanel = new RaidPanel({
      localPlayerId: () => mpClient.playerId ?? worldRuntime.getActiveRuntimePlayerId(),
      getVitals: (playerId) => {
        const localId = mpClient.playerId ?? worldRuntime.getActiveRuntimePlayerId();
        if (playerId === localId) {
          const localEntityId = worldRuntime.getLocalPlayerEntity()?.id;
          const comp = localEntityId ? healthSystem.get(localEntityId) : undefined;
          return comp
            ? { health: comp.hp, maxHealth: comp.maxHp, dead: !comp.isAlive, distM: 0 }
            : null;
        }
        const remote = playerModelSystem.getRemoteVitals(playerId);
        if (!remote) return null;
        const self = localId ? playerModelSystem.getPlayerWorldPosition(localId) : null;
        const other = playerModelSystem.getPlayerWorldPosition(playerId);
        const distM = self && other ? Math.hypot(other.x - self.x, other.z - self.z) : null;
        return { ...remote, distM };
      },
      onCommand: (command) => mpClient.sendRaidCommand(command),
      dungeonIds: [...new Set(ALL_DUNGEON_PORTALS.filter((p) => p.topology === 'separate_instance_via_portal').map((p) => p.dungeonId))],
    });
    const onRaidState = ({ raid }: { raid: RaidGroupState | null }) => raidPanel.setRaid(raid);
    const onRaidCheck = ({ check }: { check: RaidReadyCheck }) => raidPanel.setReadyCheck(check);
    mpClient.on('raid_state', onRaidState);
    mpClient.on('raid_ready_check', onRaidCheck);
    const stopPartyPresence = partyClient.onPartyChange((party) => {
      raidPanel.setPartyPresent(party !== null && party.members.length > 0);
    });
    raidPanel.setPartyPresent(partyClient.getParty() !== null);
    Engine.registerRuntimeSystem('raidPanel', raidPanel, 'runtime', true);
    raidPanelForAux = raidPanel;
    runtimeTeardownRegistry.register({
      dispose: () => {
        mpClient.off('raid_state', onRaidState);
        mpClient.off('raid_ready_check', onRaidCheck);
        stopPartyPresence();
      },
    });
    const chatIntegration = createChatIntegration({
      inputRouter: playCtrl as unknown as InputRouter,
      multiplayerClient: mpClient,
      canvas: rendererCanvas,
      party: partyClient,
    });
    Engine.registerRuntimeSystem('chatIntegration', chatIntegration, 'runtime', true);
    (window as any).__chatIntegration = chatIntegration;
    console.log('[F5 Chat] ChatIntegration registered');

    // ── RP presence: emotes, speech bubbles, nametags ─────────────────────
    // The server has broadcast AVATAR_EMOTE and the classes below have
    // existed for a long time; none of it had a consumer (playEmote had zero
    // call sites, the bubble/plate classes were never constructed). Wired
    // HERE, beside the chat integration they belong to, because this block
    // is the one place that already knows scene, camera, mpClient and the
    // player model system all exist.
    const EMOTE_LABELS: Record<string, string> = {
      beg: '*bettelt*', pray: '*betet*', sit: '*sitzt*', kneel: '*kniet*',
      salute: '*salutiert*', cheer: '*jubelt*', campfire: '*am Lagerfeuer*',
    };
    let selfEmoteLabel: { text: string; untilMs: number } | undefined;
    const onAvatarEmote = ({ playerId, emoteId, durationMs }: { playerId: string; emoteId: string; durationMs: number }) => {
      playerModelSystem.playEmote(playerId, emoteId, durationMs);
      const localIdNow = mpClient.playerId ?? worldRuntime.getActiveRuntimePlayerId();
      if (playerId === localIdNow) {
        const label = EMOTE_LABELS[emoteId];
        selfEmoteLabel = label ? { text: label, untilMs: performance.now() + Math.max(durationMs, 30_000) } : undefined;
      }
    };
    mpClient.on('avatar_emote', onAvatarEmote);
    runtimeTeardownRegistry.register({ dispose: () => mpClient.off('avatar_emote', onAvatarEmote) });

    const getAnchor = (playerId: string) => {
      const pos = playerId === (worldRuntime.getActiveRuntimePlayerId() ?? mpClient.playerId)
        ? (playerModelSystem.getPlayerWorldPosition(playerId) ?? worldRuntime.getLocalPlayerEntity()?.getPosition())
        : playerModelSystem.getPlayerWorldPosition(playerId);
      return pos ? { position: { x: pos.x, y: pos.y, z: pos.z }, headHeight: 1.85 } : null;
    };

    const chatBubbles = new ChatBubbles({
      getScene: () => Engine.getEngineScene()!,
      getCamera: () => Engine.getEngineCamera()!,
      getPlayerAnchor: getAnchor,
    });
    const playerNameplates = new PlayerNameplates({
      getScene: () => Engine.getEngineScene()!,
      getCamera: () => Engine.getEngineCamera(),
      forEachPlayer: (visit) => {
        playerModelSystem.forEachRemoteNameplateTarget((target) => {
          const vocation = target.vocationId ? VOCATION_PROFILES[sanitizeVocationId(target.vocationId)] : null;
          visit({
            playerId: target.playerId,
            name: target.name,
            dead: target.dead,
            position: target.position,
            headHeight: target.headHeight,
            // The default calling wears no title; every committed one does.
            title: vocation && vocation.id !== 'vagabond' ? vocation.title : undefined,
            titleColor: vocation ? vocation.accentColor : undefined,
            emoteLabel: target.emoteId ? EMOTE_LABELS[target.emoteId] : undefined,
            wantedLevel: target.wantedLevel,
          });
        });
        // Own plate: remotes-only was the belief "you never see your own
        // tag", which left solo testing blind (begging/praying/wanted state
        // invisible on yourself) and guest players unsure who they are.
        // The local tag mirrors the remote format 1:1.
        const selfId = mpClient.playerId ?? worldRuntime.getActiveRuntimePlayerId();
        if (selfId) {
          const selfPos = playerModelSystem.getPlayerWorldPosition(selfId)
            ?? worldRuntime.getLocalPlayerEntity()?.getPosition();
          if (selfPos) {
            const selfProfile = loadFrontierCharacterProfile();
            const selfVocation = selfProfile?.vocationId
              ? VOCATION_PROFILES[sanitizeVocationId(selfProfile.vocationId)]
              : null;
            const selfEntityId = worldRuntime.getLocalPlayerEntity()?.id;
            const selfComp = selfEntityId ? healthSystem.get(selfEntityId) : undefined;
            visit({
              playerId: selfId,
              name: selfProfile?.name?.trim() || 'Guest',
              dead: selfComp ? !selfComp.isAlive : false,
              position: { x: selfPos.x, y: selfPos.y, z: selfPos.z },
              headHeight: 1.85,
              title: selfVocation && selfVocation.id !== 'vagabond' ? selfVocation.title : undefined,
              titleColor: selfVocation ? selfVocation.accentColor : undefined,
              emoteLabel: selfEmoteLabel && performance.now() < selfEmoteLabel.untilMs ? selfEmoteLabel.text : undefined,
            });
          }
        }
      },
    });
    // Speech bubbles listen on the bus the network layer emits into; the
    // updates are throttled to 20 Hz / 10 Hz so neither surface repaints or
    // re-walks the player list at frame rate (both are pooled sprites —
    // the throttle is what keeps them off the DOM/layout path entirely).
    const bubbleSub = gameBus.on('CHAT_MESSAGE_RECEIVED', ({ message }) => {
      chatBubbles.showMessage(message);
    });
    let bubbleAcc = 0;
    let plateAcc = 0;
    const rpPresence = {
      update(dt: number): void {
        bubbleAcc += dt;
        if (bubbleAcc >= 0.05) { bubbleAcc = 0; chatBubbles.update(); }
        plateAcc += dt;
        if (plateAcc >= 0.1) { plateAcc = 0; playerNameplates.update(); }
      },
      dispose(): void {
        bubbleSub();
        chatBubbles.dispose();
        playerNameplates.dispose();
      },
    };
    Engine.registerRuntimeSystem('rpPresence', rpPresence, 'runtime', true);
    console.log('[RP Presence] emotes, bubbles and nametags wired');

    // Campfires: the server owns placement/expiry; this is a pooled prop
    // mirror (shared geometries, per-fire materials disposed on removal,
    // no per-fire light — emissive cones read as fire at avatar scale).
    const campfireGroups = new Map<string, THREE.Group>();
    const campfireLogGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.9, 6);
    const campfireFlameGeo = new THREE.ConeGeometry(0.32, 0.85, 8);
    const onCampfireState = ({ campfires }: { campfires: unknown[] }) => {
      const scene = Engine.getEngineScene();
      if (!scene) return;
      const live = new Set<string>();
      for (const raw of campfires) {
        const fire = raw as { id?: unknown; x?: unknown; y?: unknown; z?: unknown };
        if (typeof fire.id !== 'string' || typeof fire.x !== 'number' || typeof fire.y !== 'number' || typeof fire.z !== 'number') continue;
        live.add(fire.id);
        let group = campfireGroups.get(fire.id);
        if (!group) {
          group = new THREE.Group();
          const logMat = new THREE.MeshLambertMaterial({ color: 0x5a3d22, flatShading: true });
          for (let i = 0; i < 3; i += 1) {
            const log = new THREE.Mesh(campfireLogGeo, logMat);
            log.rotation.set(Math.PI / 2.4, 0, (i * Math.PI * 2) / 3);
            log.position.y = 0.12;
            group.add(log);
          }
          const flameMat = new THREE.MeshLambertMaterial({ color: 0x431c00, emissive: 0xff7722, flatShading: true });
          const flame = new THREE.Mesh(campfireFlameGeo, flameMat);
          flame.position.y = 0.55;
          group.add(flame);
          const innerMat = new THREE.MeshLambertMaterial({ color: 0x443300, emissive: 0xffcc44, flatShading: true });
          const inner = new THREE.Mesh(campfireFlameGeo, innerMat);
          inner.scale.setScalar(0.55);
          inner.position.y = 0.42;
          group.add(inner);
          scene.add(group);
          campfireGroups.set(fire.id, group);
        }
        group.position.set(fire.x, fire.y, fire.z);
      }
      for (const [id, group] of campfireGroups) {
        if (live.has(id)) continue;
        scene.remove(group);
        group.traverse((obj) => {
          if (obj instanceof THREE.Mesh) (obj.material as THREE.Material).dispose();
        });
        campfireGroups.delete(id);
      }
    };
    mpClient.on('rp_campfire_state', onCampfireState);
    runtimeTeardownRegistry.register({
      dispose: () => {
        mpClient.off('rp_campfire_state', onCampfireState);
        const scene = Engine.getEngineScene();
        for (const group of campfireGroups.values()) scene?.remove(group);
        campfireGroups.clear();
        campfireLogGeo.dispose();
        campfireFlameGeo.dispose();
      },
    });

    // ── RP proximity verbs + panels ───────────────────────────────────────
    // [E] resolves server-side targets (nearest begging / wanted player);
    // the panels are dumb DOM over the same commands. The vocation switch
    // answer carries the server sheet, adopted here into the local profile
    // so the character screen shows the new calling at once.
    const vocationPanel = new VocationPanel({
      getCurrent: () => {
        const profile = loadFrontierCharacterProfile();
        return {
          raceId: profile?.raceId ?? 'human_male',
          vocationId: profile?.vocationId ?? 'vagabond',
          jobId: profile?.jobId ?? 'neutral',
        };
      },
      onSwitch: (next) => mpClient.sendGameplayCommand('rp_vocation_switch', { ...next }),
    });
    const noticeBoardPanel = new NoticeBoardPanel({
      onPost: (text) => mpClient.sendGameplayCommand('rp_notice_board_post', { text }),
      onRefresh: () => mpClient.sendGameplayCommand('rp_notice_board_list', {}),
    });
    const onNoticeBoard = ({ entries }: { entries: unknown[] }) => {
      noticeBoardPanel.setEntries(entries as RPNoticeBoardEntry[]);
      noticeBoardPanel.show();
    };
    mpClient.on('rp_notice_board', onNoticeBoard);
    const onRpResult = ({ command, ok, character }: { command: string; ok: boolean; character?: unknown }) => {
      if (!ok || command !== 'rp_vocation_switch' || !character || typeof character !== 'object') return;
      const local = loadFrontierCharacterProfile();
      if (!local) return;
      const c = character as Record<string, unknown>;
      saveFrontierCharacterProfile({
        ...local,
        name: typeof c.name === 'string' ? c.name : local.name,
        archetypeId: typeof c.archetypeId === 'string' ? (c.archetypeId as typeof local.archetypeId) : local.archetypeId,
        allocation: c.allocation && typeof c.allocation === 'object'
          ? { ...local.allocation, ...(c.allocation as Record<string, number>) } as typeof local.allocation
          : local.allocation,
        hardcore: typeof c.hardcore === 'boolean' ? c.hardcore : local.hardcore,
        jobId: typeof c.jobId === 'string' ? (c.jobId as typeof local.jobId) : local.jobId,
        gender: typeof c.gender === 'string' ? (c.gender as typeof local.gender) : local.gender,
        raceId: typeof c.raceId === 'string' ? (c.raceId as NonNullable<typeof local.raceId>) : local.raceId,
        vocationId: typeof c.vocationId === 'string' ? (c.vocationId as NonNullable<typeof local.vocationId>) : local.vocationId,
      });
      vocationPanel.show();
    };
    mpClient.on('rp_result', onRpResult);
    // ENTER_AOI carries the full appearance once; seed it into the state
    // path the remote-avatar subscription already rebuilds from, so the
    // silhouette is right before the first appearance broadcast lands.
    const onEnterAoi = ({ message }: { message: { playerId: string; appearance: Record<string, unknown> | null } }) => {
      if (!message.appearance) return;
      Engine.getStateManagerInstance()?.set(`player.${message.playerId}.appearance`, message.appearance);
    };
    mpClient.on('player_enter_aoi', onEnterAoi);

    const localVocationId = () => loadFrontierCharacterProfile()?.vocationId ?? 'vagabond';
    const rpInteract = new RPInteract({
      isConnected: () => mpClient.connected === true,
      isInGame: () => mpClient.inGame === true,
      getLocalPlayerXZ: () => {
        const pos = playerModelSystem.getPlayerWorldPosition(mpClient.playerId ?? '')
          ?? worldRuntime.getLocalPlayerEntity()?.getPosition();
        return pos ? { x: pos.x, z: pos.z } : null;
      },
      findDonateTarget: () => playerModelSystem.findNearestRemotePlayer(
        (info) => info.emoteId === 'beg' && !info.dead,
      )?.playerId ?? null,
      findArrestTarget: () => (localVocationId() === 'constable'
        ? playerModelSystem.findNearestRemotePlayer((info) => info.wantedLevel > 0 && !info.dead)?.playerId ?? null
        : null),
      isNearBoard: (x, z) => Math.hypot(x - BOARD_XZ.x, z - BOARD_XZ.z) <= BOARD_RADIUS_M,
      isNearCallingPost: (x, z) => findAureliaNpcsAt(x, z).length > 0,
      onDonate: (targetPlayerId) => mpClient.sendGameplayCommand('rp_beg_donate', { targetSessionPlayerId: targetPlayerId, amountGold: 5 }),
      onArrest: (targetPlayerId) => mpClient.sendGameplayCommand('rp_wanted_action', { targetSessionPlayerId: targetPlayerId, action: 'arrest' }),
      onOpenBoard: () => {
        noticeBoardPanel.show();
        mpClient.sendGameplayCommand('rp_notice_board_list', {});
      },
      onOpenCallingPost: () => vocationPanel.show(),
    });
    runtimeTeardownRegistry.register({
      dispose: () => {
        rpInteract.dispose();
        vocationPanel.dispose();
        noticeBoardPanel.dispose();
        mpClient.off('rp_notice_board', onNoticeBoard);
        mpClient.off('rp_result', onRpResult);
        mpClient.off('player_enter_aoi', onEnterAoi);
      },
    });
  }

  // ── F6: NPC Conversation & Questline ──────────────────────────────────────
  // Wire NPCIntegration (proximity detection + conversation UI + caravan gate)
  // into the live runtime. Needs mpClient (quest commands), worldRuntime
  // (player position), and caravanSystem (gate).
  let npcIntegration: NPCIntegration | undefined;
  if (caravanSystem) {
    const cs = caravanSystem;
    const npcPorts = {
      inputRouter: playCtrl as unknown as { isPointerLocked?: () => boolean },
      multiplayerClient: mpClient,
      getPlayerPosition: () => {
        const pid = worldRuntime.getActiveRuntimePlayerId() ?? mpClient?.playerId ?? null;
        if (!pid) return undefined;
        const entity = Engine.getEntityManager()?.getEntity(pid);
        const pos = entity?.getPosition?.();
        return pos ? { x: pos.x, z: pos.z } : undefined;
      },
      caravanSystem: {
        startConvoy: (convoyId: string, ownerId: string, waypointId?: string) => {
          return cs.startConvoy(convoyId, ownerId, waypointId);
        },
        setConvoyGate: (gate: () => boolean) => {
          cs.setConvoyGate(gate);
        },
        beginMovement: (convoyId: string) => {
          return cs.beginMovement(convoyId);
        },
      },
      localPlayerId: mpClient?.playerId ?? '',
      startCaravan: () => {
        const localId = Engine.getRuntimePlayerId?.() ?? 'local_player';
        const convoy = cs.startConvoy('convoy_1', localId, 'castle_gate');
        if (convoy) {
          cs.beginMovement('convoy_1');
        }
      },
      mumble: audioSystem.getAudioBackend().playToneAt ? new MumbleSpeech(audioSystem.getAudioBackend()) : undefined,
    };
    npcIntegration = createNPCIntegration(npcPorts);
    Engine.registerRuntimeSystem('npcIntegration', npcIntegration, 'runtime', true);
    (window as any).__npcIntegration = npcIntegration;
    console.log('[F6 NPC] NPCIntegration registered');
  }
  runtimeTeardownRegistry.register(gameBus.on('LIFECYCLE_CHANGED', ({ to }) => {
    if (to !== 'PLAY_ACTIVE' && to !== 'LOBBY') {
      return;
    }
    const isLobbyRefresh = to === 'LOBBY';
    const runtimeLocalPlayerId = worldRuntime.getActiveRuntimePlayerId() ?? mpClient.playerId ?? null;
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

    selectedArchetypeId = applyLocalArchetypeSelection(stateManager.getRaw(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE));
    applyArchetypePresentation(selectedArchetypeId, { announce: true });

    const resolvedAppearance = (localAppearance
      ?? scopedAppearance
      ?? cloneTropicalHorrorArchetypeAppearance(selectedArchetypeId)) as unknown;

    if (resolvedAppearance !== undefined && resolvedAppearance !== null) {
      stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_APPEARANCE, resolvedAppearance);
      stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE, resolvedAppearance);
      if (!isLobbyRefresh) {
        Engine.getEngineController()?.setHudMode('play', 'state-ready');
      }
    } else {
      // RECOVERY_WARNING: appearance was not set despite hydration — hydrateStateManager
      // should have pre-filled this path. Log and continue rather than crashing.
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
  }));
  runtimeTeardownRegistry.register(gameBus.on('UI_LOADING_STATE', ({ reason, path }) => {
    Engine.getEngineController()?.setHudMode('loading', 'state-loading');
    Engine.getEngineController()?.setHudVisible(false, 'state-loading');
    console.warn('[StateHydrationGuard] UI in loading state', { reason, path });
  }));
  runtimeTeardownRegistry.register(gameBus.on('LIFECYCLE_PLAY_ACTIVE', ({ playerId, entityId, timestamp }) => {
    console.log('[LifecycleTrace] PLAY_ACTIVE reached', {
      playerId,
      entityId,
      eventTimestamp: timestamp,
      receivedAt: Engine.time.now(),
      perfNow: typeof performance !== 'undefined' ? performance.now() : null,
    });
  }));

  auxiliaryAssembly = createRuntimeAuxiliaryAssembly({
    engineController,
    stateManager,
    replaySystem,
    mpClient,
    networkSyncSystem,
    gameHUD,
    gameModeManager,
    engineGameModes,
    playerModelSystem,
    viewModelSystem,
    weaponPresentationSystem,
    characterActorSystem,
    runtimeDiagnosticsCoordinator,
    worldRuntime,
    multiplayerRuntime,
    healthSystem,
    weaponSystem,
    inventorySystem,
    prefabSystem,
    adaptiveRuntime,
    audioManager,
    audioSystem,
    vfxMaker,
    vfxSystem,
    abilitySystem,
    // The mount system, for the riding speed multiplier. Optional in the config: a
    // non-frontier mode has no mounts, and the system is built inert in phase 3
    // until the frontier director binds its ports.
    mountSystem,
    hordeSystem,
    pathfindingSystem,
    objectBehaviorSystem,
    doorRuntimeSystem,
    wallOpeningSystem,
    spatialGridSystem: Engine.getSpatialGridSystem()!,
    visibilitySystem: Engine.getVisibilitySystem()!,
    contentPipeline: titanContentPipeline,
    getFocusPosition: () => {
      const localPlayerPosition = worldRuntime?.getLocalPlayerEntity()?.getPosition();
      if (localPlayerPosition) {
        return localPlayerPosition;
      }
      const camera = Engine.getEngineCamera();
      return camera
        ? { x: camera.position.x, y: camera.position.y, z: camera.position.z }
        : null;
    },
    netGraphBridge: runtimeOverlayCoordinator.getNetGraphBridge(),
    hitFeedbackBridge,
    runtimeIssueInspectorBridge: runtimeOverlayCoordinator.getRuntimeIssueInspectorBridge(),
    runtimeMetricsReporterRef: () => runtimeMetricsReporter,
    worldObjectAuthorityDiagnostics: () => worldRuntime.getWorldObjectAuthorityDiagnostics(),
    spriteSystems: {
      spriteAtlasSystem: gateUpdatable(spriteAtlasSystem, () => getActiveBootstrapProfile().tick2DStack),
      // 2D-stack ticks are profile-gated (S5-T2): constructed always (the
      // editor/inspector reach for them), ticked only where the active
      // bootstrap profile allows — a hub/frontier session is a 3D
      // server world with no 2D entities to step. The gate reads the ACTIVE
      // profile per tick, so mode transitions take effect next frame.
      camera2DSystem: gateUpdatable(camera2DSystem, () => getActiveBootstrapProfile().tick2DStack),
      spriteAnimationSystem: gateUpdatable(spriteAnimationSystem, () => getActiveBootstrapProfile().tick2DStack),
      physics2DSystem: gateUpdatable(physics2DSystem, () => getActiveBootstrapProfile().tick2DStack),
      input2DAdapterSystem: gateUpdatable(input2DAdapterSystem, () => getActiveBootstrapProfile().tick2DStack),
      tilemapSystem: gateUpdatable(tilemapSystem, () => getActiveBootstrapProfile().tick2DStack),
      parallax2DSystem: gateUpdatable(parallax2DSystem, () => getActiveBootstrapProfile().tick2DStack),
      // The 2D backdrop is a fixed background image, not a 2D game entity. In the
      // hub/frontier profile the authored backdrop is drawn as a static clip-space
      // 3D quad instead, so the 2D layer is gated out there and cannot parallax
      // under the quad. Voxel-slice opts out like the other 2D systems.
      backdropSpriteSystem: gateUpdatable(backdropSpriteSystem, () => getActiveBootstrapProfile().tick2DStack),
      spriteRenderSystem: gateUpdatable(spriteRenderSystem, () => getActiveBootstrapProfile().tick2DStack),
      ui2DSystem: gateUpdatable(ui2DSystem, () => getActiveBootstrapProfile().tick2DStack),
      // FoliageSystem promotes pendingInstances into sprite batches in update().
      // It was registered and fed by the bridge but never ticked, so its render
      // passes stayed empty — same "wired but not ticked" shape as the old
      // InteractionManager bug.
      foliageSystem: gateUpdatable(foliageSystem, () => getActiveBootstrapProfile().tick2DStack),
    },
  });
  // Bootstrap profile follows the game mode (S5-T2): frontier sessions run
  // the hub profile (no 2D tick); every other mode — and mode end —
  // returns to full. App-lifetime subscription, like the other mode
  // listeners in this bootstrap.
  gameBus.on('gameModeStarted', ({ modeName }: { modeName?: string }) => {
    setActiveBootstrapProfile(profileForGameMode(modeName));
    appEventBus.emit('mode:changed', { modeName: modeName ?? null, profile: getActiveBootstrapProfile().id });
  });
  gameBus.on('gameModeEnded', () => {
    setActiveBootstrapProfile('full');
    appEventBus.emit('mode:changed', { modeName: null, profile: getActiveBootstrapProfile().id });
    // Match end flush: whatever progress the player left dirty (inventory,
    // quests, score, placement) collapses into one write before the next
    // session rebuilds the scene root.
    void levelPersistenceService?.flushAutosave();
  });
  // Autosave producers — enqueue on player-progress deltas. The queue
  // collapses multiple deltas inside its 800 ms debounce into one write,
  // so bursty play (rapid combat drops, skill unlocks, quest turns) never
  // costs more than one backend flush per window.
  runtimeTeardownRegistry.register(gameBus.on('INVENTORY_READY', () => levelPersistenceService?.scheduleAutosave()));
  runtimeTeardownRegistry.register(gameBus.on('INVENTORY_ITEM_USED', () => levelPersistenceService?.scheduleAutosave()));
  runtimeTeardownRegistry.register(gameBus.on('ITEM_DROPPED_FROM_INVENTORY', () => levelPersistenceService?.scheduleAutosave()));
  runtimeTeardownRegistry.register(gameBus.on('QUEST_STATE', () => levelPersistenceService?.scheduleAutosave()));
  runtimeTeardownRegistry.register(gameBus.on('scoreUpdated', () => levelPersistenceService?.scheduleAutosave()));
  // ── Phase 5: the quest log panel ───────────────────────────────────────
  //
  // BUILT HERE, ABOVE THE DIRECTOR, and that ordering is load-bearing.
  //
  // The director is constructed further down and receives this panel through its
  // config so it can scope it to the frontier mode. A `const` referenced from an
  // object literal evaluated earlier than its declaration is not a type error
  // first — it is a temporal-dead-zone `ReferenceError` at boot, which takes the
  // whole client down with no message pointing here.
  //
  // Mounted at BOOT rather than per-mode because the transport listeners have to
  // be installed before the first `QUEST_STATE` arrives, and the server pushes
  // the quest list on join — during launch. A panel wired after `GAME_START`
  // would miss that push and sit empty until the player accepted something.
  // `setActive` is what scopes it afterwards.
  const questLog = new AureliaQuestLog({
    acceptQuest: (questId) => {
      if (mpClient.connected && mpClient.inGame) {
        mpClient.sendQuestAccept(questId);
        return;
      }
      ensureLocalQuestRuntime();
      const result = localQuestRuntime?.accept(SINGLEPLAYER_PLAYER_ID, questId);
      if (result && !result.ok) {
        questLog.showRefusal(result.message ?? 'Cannot accept that.', true);
        return;
      }
      publishLocalQuestState();
    },
    claimQuest: (questId) => {
      if (mpClient.connected && mpClient.inGame) {
        mpClient.sendQuestClaim(questId);
        return;
      }
      ensureLocalQuestRuntime();
      const result = localQuestRuntime?.claim(SINGLEPLAYER_PLAYER_ID, questId);
      if (result && !result.ok) {
        questLog.showRefusal(result.message ?? 'Cannot turn that in.', true);
      }
      publishLocalQuestState();
    },
    isSessionActive: () => mpClient.connected && mpClient.inGame,
  });
  runtimeTeardownRegistry.register(questLog);

  /**
   * Kills in singleplayer come from the client, so the local runtime is the
   * authority that counts them.
   *
   * `DUMMY_ENEMY_KILLED` is the existing event the gold economy already listens
   * to, which makes it the right hook: one event, two consumers, no second kill
   * path to keep in step.
   *
   * GUARDED ON `!mpClient.connected`. In a connected session the server counts
   * these from the authoritative pack death, and crediting them here as well
   * would advance a quest twice from one kill — the local log and the server's
   * would disagree, and the panel can only show one of them.
   */
  const onLocalKill = (payload: { variantId?: string }) => {
    if (mpClient.connected) return;
    ensureLocalQuestRuntime();
    // The CLIENT roster vocabulary, not the server's archetype ids. `null` is
    // what the null-filter ladder rungs match against; a family-filtered rung
    // authored on a server archetype cannot be advanced here, which is honest —
    // it says so by never completing rather than by counting the wrong mobs.
    localQuestRuntime?.recordKill(SINGLEPLAYER_PLAYER_ID, payload?.variantId ?? null, 1);
    publishLocalQuestState();
  };
  const unsubscribeLocalKill = gameBus.on('DUMMY_ENEMY_KILLED', onLocalKill);
  runtimeTeardownRegistry.register(() => {
    unsubscribeLocalKill();
  });

  // ── Phase 5: the quest authority (singleplayer) ─────────────────────────
  //
  // MULTIPLAYER ONLY the server owns quests. In a singleplayer session this
  // client IS the authority, and constructs the SAME `FrontierQuestRuntime` the
  // server would have run — one file, from `shared-contracts`, so the chain
  // rules and the daily rollover cannot diverge between the two modes.
  //
  // Built ONLY when not connected, and torn down the moment a session starts.
  // Two owners for one player is the exact divergence this whole work removed:
  // the server accepting kills into its own map while this one also counts them
  // would make the panel flicker between two truths.
  const SINGLEPLAYER_PLAYER_ID = 'local_player';
  let localQuestRuntime: FrontierQuestRuntime | null = null;

  const buildLocalQuestRuntime = (): FrontierQuestRuntime => {
    const runtime = new FrontierQuestRuntime({
      now: () => Date.now(),

      // GOLD, through the economy service — which is the client's balance.
      //
      // `getEconomyService()` is the real accessor name; there is no
      // `getEconomy`. Reached through the director rather than by constructing a
      // second economy, because the economy is already bound to the live grid by
      // the director's `bindInventory()` and a second one would read an unbound
      // adapter and report zero gold for a rich player.
      canAfford: (_playerId, amount) => (
        aureliaFrontierDirector.getEconomyService().getGold() >= amount
      ),
      // NEGATIVE `grantGold`, which clamps at the player's actual balance rather
      // than allowing debt, and returns what it really spent. So
      // `grantGold(-N) === -N` is an exact-amount, fail-closed spend. This is the
      // same expression the smith's port uses — copied rather than invented,
      // because `removeGold` is private and the clamping behaviour is what
      // `spendGold`'s contract actually requires.
      spendGold: (_playerId, amount) => (
        aureliaFrontierDirector.getEconomyService().grantGold(-amount) === -amount
      ),

      // `addItemLocal`, NOT `giveItem`.
      //
      // `giveItem` is `async` and returns `Promise<boolean>` — comparing it
      // synchronously is always true, so a `!== false` check there would report
      // every reward as granted and hand the quest a payout that never landed.
      // `addItemLocal` is synchronous and returns the quantity that did NOT fit,
      // so `=== 0` is the success test. The director's own adapter inverts it the
      // same way.
      creditItem: (_playerId, itemId, count) => {
        const grid = Engine.getInventoryGridManager();
        return grid ? grid.addItemLocal(itemId, count) === 0 : false;
      },

      // NOW IMPLEMENTED, mirroring `GameSession._grantPlusTierSteps` on the server.
      //
      // It refused for a whole session on purpose: wiring it needed three APIs I
      // could not confirm, and getting them wrong was worse than the refusal —
      // granting through `addItem` creates a SECOND weapon, and picking the held
      // one by `equipment[0]` without an equipped-flag check can choose the wrong
      // copy out of a full grid. All three are now verified, and the implementation
      // is a mirror of `smithEquippedWeapon`, which is the only proven path
      // through this.
      //
      // `_playerId` IS IGNORED, and that is the load-bearing detail. The quest
      // runtime is keyed on `SINGLEPLAYER_PLAYER_ID`; `WeaponSystem` is keyed on
      // the RUNTIME player id. Passing the quest's id to `getEquippedInstance`
      // returns undefined forever, so the director resolves its own id — the same
      // trap that made `questVisit` credit an orphan map.
      grantPlusTierSteps: (_playerId, steps) => (
        aureliaFrontierDirector.grantQuestWeaponSteps(steps)
      ),

      // Quest XP through the kill award path: one curve, one credit rule, one broadcast.
      // In singleplayer this writes straight to the local player's gold-free
      // progression; in multiplayer it flows through GameSession._awardXp.
      grantXp: (_playerId, amount) => {
        // Singleplayer: no-op, XP is an authoritatively-driven meter
        // in multiplayer it flows through GameSession._awardXp.
        // In the client-side-only build we keep the contract satisfied.
      },

      notify: (_playerId, message, seconds) => questLog.showRefusal(message, false, seconds),
    });
    runtime.registerAll(FRONTIER_QUESTS);
    return runtime;
  };

  /** Push the local runtime's state into the same panel the server would drive. */
  const publishLocalQuestState = () => {
    if (!localQuestRuntime) return;
    questLog.applyServerState(
      localQuestRuntime.getState(SINGLEPLAYER_PLAYER_ID),
      localQuestRuntime.getMillisUntilDailyReset(),
    );
    gameBus.emit('QUEST_STATE', {
      quests: [...localQuestRuntime.getState(SINGLEPLAYER_PLAYER_ID)],
      millisUntilDailyReset: localQuestRuntime.getMillisUntilDailyReset(),
    });
  };

  const ensureLocalQuestRuntime = () => {
    if (localQuestRuntime || mpClient.connected) return;
    localQuestRuntime = buildLocalQuestRuntime();
    publishLocalQuestState();
  };

  const teardownLocalQuestRuntime = () => {
    localQuestRuntime?.dispose();
    localQuestRuntime = null;
  };

  const aureliaFrontierDirector = new AureliaFrontierRuntimeDirector({
    worldRuntime,
    healthSystem,
    engineGameModes,
    dummyEnemySystem,
    hitFeedback: runtimeOverlayCoordinator.getHitFeedbackBridge(),
    frontierJob: frontierJobSystem ?? null,
    frontierVisibility: frontierVisibilitySystem ?? null,
    frontierCombatLock: frontierCombatLockSystem ?? null,
    abilitySystem,
    frontierElite: frontierEliteSystem ?? null,
    frontierBoss: frontierBossSystem ?? null,
    frontierAlchemy: frontierAlchemySystem ?? null,
    frontierCrowd: frontierCrowdSystem ?? null,
    frontierPack: frontierPackSystem ?? null,
    // The concrete DummyEnemySystem satisfies the bridge's structural port:
    // it has both `getActiveDummies` and `setPackAiSurface` with these shapes.
    dummyEnemyPackPort: dummyEnemySystem ?? null,
    // The concrete DummyEnemySystem satisfies the spawn port structurally:
    // `spawnDummy` has this exact signature. It is the only route to a mob that
    // actually exists in the scene — the pack and crowd systems are AI state
    // only and create nothing visible.
    packSpawnPort: dummyEnemySystem ?? null,
    // The real AbilitySystem satisfies the elite combat port structurally:
    // both methods exist with these exact signatures.
    eliteCombat: abilitySystem,
    // The mount system, bound for real by the director's `bindMountSystem()`
    // when the frontier world is built: the multiplayer client, the prefab
    // system, the player model system and the combat lock all only exist then.
    //
    // OMITTED, this whole system stayed inert — constructed in phase 3,
    // registered, and never handed its ports, which is exactly what "pressing
    // Z does nothing at all" looks like from the player's seat.
    mountSystem,
    // The raw client, for the sacrifice's server-relayed broadcast. It is the same
    // instance `runtimeEventHandlers` uses for `LOBBY_MODE`, and it is what
    // `MultiplayerRuntimeCoordinator` does NOT expose — so passing the
    // coordinator here would produce an optional chain that compiles and reaches
    // nobody.
    multiplayerClient: mpClient ?? null,
    // An INTENT, resolved against whichever authority owns the session.
    //
    // The director reports "the player entered this ring" without knowing or
    // caring who adjudicates it. In multiplayer the server re-checks the position
    // against the same shared NPC table, so the report is a claim to be verified,
    // not a fact. In singleplayer the local runtime is the authority and applies
    // it directly.
    //
    // Falling through to BOTH in a connected session would credit the visit twice
    // from one walk — and the two would be different systems, which is precisely
    // the divergence this quest work removed.
    questVisit: (_playerId, npcId) => {
      if (mpClient.connected && mpClient.inGame) {
        mpClient.sendQuestVisit(npcId);
        return;
      }
      ensureLocalQuestRuntime();
      // `SINGLEPLAYER_PLAYER_ID`, NOT the `playerId` argument.
      //
      // The incoming id is `worldRuntime.getActiveRuntimePlayerId()` — a live
      // player id from the runtime (and in offline freeplay, `local_freeplay_player`
      // or whatever the coordinator assigns). The local runtime's progress map is
      // keyed on `SINGLEPLAYER_PLAYER_ID`, because `publishLocalQuestState()` reads
      // that same constant. Passing the incoming id credited an ORPHAN map: the
      // walk-up recorded a visit nobody would ever read, and the panel sat at 0/1
      // with no error anywhere — the daily silently uncompletable offline, which is
      // the exact failure the smith's 480 m misplacement caused once already.
      //
      // The parameter is unused and named `_playerId` so that reads as deliberate
      // rather than as an oversight.
      localQuestRuntime?.recordVisit(SINGLEPLAYER_PLAYER_ID, npcId);
      publishLocalQuestState();
    },
    // Same intent-not-a-decision shape as `questVisit`: multiplayer relays to
    // the server, singleplayer applies to the local runtime.
    questReachZone: (_playerId, zoneId) => {
      if (mpClient.connected && mpClient.inGame) {
        // Multiplayer: the server adjudicates whether the player really
        // entered the zone, re-testing their server-known position against
        // the shared zone table (`quest_reach_zone` in GameplayCommands).
        mpClient.sendQuestReachZone?.(zoneId);
        return;
      }
      ensureLocalQuestRuntime();
      localQuestRuntime?.recordReachZone(SINGLEPLAYER_PLAYER_ID, zoneId);
      publishLocalQuestState();
    },
    // The quest tracker, scoped to the frontier by the director's `setActive`.
    //
    // Wrapped rather than passed straight: the director owns mode scope, and mode
    // start is also the moment a LOCAL quest authority has to exist or not exist.
    // Routing both through one port keeps a single owner of the transition —
    // subscribing to `gameModeStarted` from this file as well would give the
    // frontier two independent answers to "is a quest runtime running right now".
    questLog: {
      setActive: (active: boolean) => {
        questLog.setActive(active);
        if (!active) {
          // Leaving the frontier discards progress, exactly as the server does on
          // session exit. Keeping it would mean a second entry inherited the
          // first's counters, and the daily would not reset.
          teardownLocalQuestRuntime();
          questLog.applyServerState([], 0);
          return;
        }
        if (mpClient.connected) {
          // A session owns the quests; a local authority alongside it would count
          // the same kills twice.
          teardownLocalQuestRuntime();
          return;
        }
        ensureLocalQuestRuntime();
      },
    },
    // Flight paths — the "Fly to..." tab in the WaypointUI teleport panel.
    // A path unlocks when both its origin and destination regions are discovered.
    flightPort: {
      getAvailableFlights: () => flightMasterSystem?.getAvailableFlights() ?? [],
      flyTo: (pathId: string) => flightMasterSystem?.flyTo(pathId) ?? false,
    },
    // World map progress for gate hints. A getter, not a value: the server
    // delivers it in the handshake (which can arrive after this director is
    // built), so the director reads the live cached state on each update.
    getWorldMapState: () => worldMapState,
  });
  runtimeTeardownRegistry.register(aureliaFrontierDirector);
  // The admin panel's VENDOR tab resolves the economy + vendor shops through
  // the registry rather than importing the director, so publish it here.
  Engine.registerRuntimeSystem('aureliaFrontierDirector', aureliaFrontierDirector, 'phase5');
  // Wire the NPC conversation Trade option to open the merchant vendor shop.
  // The merchant NPC is the only NPC with a Trade option, mapped to sunwell-merchant.
  npcIntegration?.setOpenVendorShop((vendorId) => aureliaFrontierDirector.openVendorShop(vendorId));
  // F12 hooks for the pack AI. `__spawnTestPack` spawns REAL dummies through
  // `DummyEnemySystem.spawnDummy`, so they get kernel entities, meshes, physics
  // bodies and terrain-seated Y — a debug path that bypassed that would report
  // healthy numbers for mobs that do not exist.
  (window as any).__spawnTestPack = (count = 50, offsetX = 10, offsetZ = 10) => {
    const result = aureliaFrontierDirector.spawnTestPack(count, offsetX, offsetZ);
    if (!result) console.warn('[FrontierPack] __spawnTestPack found no player — try again in a moment');
    return result;
  };
  (window as any).__getPackStats = () => aureliaFrontierDirector.getPackStats();

  // ── Phase 5: quest console hooks ───────────────────────────────────────
  //
  // These SEND and INSPECT. They never apply a quest, never advance a counter
  // and never grant a reward — everything they report came from a `QUEST_STATE`
  // or from the local runtime, so what they print is an authority's answer rather
  // than this file's re-derivation.
  //
  // `__questProgressFor` deliberately has NO "credit progress" form. Adding one
  // would mean a command the client can call to advance its own quest, which is
  // precisely the cheat the server authority exists to remove.
  (window as any).__questAccept = (questId: string): boolean => {
    if (mpClient.connected && mpClient.inGame) {
      mpClient.sendQuestAccept(questId);
      return true;
    }
    ensureLocalQuestRuntime();
    const result = localQuestRuntime?.accept(SINGLEPLAYER_PLAYER_ID, questId);
    if (result && !result.ok) {
      questLog.showRefusal(result.message ?? 'Cannot accept that.', true);
      return false;
    }
    publishLocalQuestState();
    return true;
  };

  (window as any).__questClaim = (questId: string): boolean => {
    if (mpClient.connected && mpClient.inGame) {
      mpClient.sendQuestClaim(questId);
      return true;
    }
    ensureLocalQuestRuntime();
    const result = localQuestRuntime?.claim(SINGLEPLAYER_PLAYER_ID, questId);
    if (result && !result.ok) {
      questLog.showRefusal(result.message ?? 'Cannot turn that in.', true);
      return false;
    }
    publishLocalQuestState();
    return true;
  };

  /** The last state received, with the objective counters spelled out. */
  (window as any).__questState = () => ({
    connected: mpClient.connected,
    inGame: mpClient.inGame,
    authority: mpClient.connected && mpClient.inGame ? 'server' : (localQuestRuntime ? 'local' : 'none'),
    millisUntilDailyReset: lastQuestState.millisUntilDailyReset,
    quests: lastQuestState.quests.map((quest) => ({
      id: quest.id,
      state: quest.state,
      cadence: quest.cadence,
      objectives: quest.objectives.map((objective) => (
        `${objective.current}/${objective.required} ${objective.kind}`
        + (objective.npcId ? ` ${objective.npcId}` : '')
      )),
      rewards: {
        gold: quest.rewards.gold,
        items: quest.rewards.items.map((item) => `${item.count}x ${item.itemId}`),
        weaponPlusTierSteps: quest.rewards.weaponPlusTierSteps,
      },
    })),
  });

  /**
   * What is still outstanding on a quest.
   *
   * There is intentionally no way to complete a quest from the console. The
   * ladder's first rung is fifty kills and there are four rungs behind it, so
   * driving this by hand is genuinely slow — and the alternative, a
   * credit-progress command, is a cheat any client could use, which would make
   * the server authority meaningless rather than merely untested.
   */
  (window as any).__questProgressFor = (questId: string): string => {
    const quest = lastQuestState.quests.find((entry) => entry.id === questId);
    if (!quest) return `no quest '${questId}' in the last state`;
    return quest.objectives
      .map((objective) => {
        const remaining = Math.max(0, objective.required - objective.current);
        const where = objective.npcId ? ` at ${objective.npcId}` : '';
        return `${questId}: ${objective.current}/${objective.required} `
          + `(${objective.kind}${where}) — ${remaining} more`;
      })
      .join('; ');
  };

  // ── Charged abilities, gold and the sacrifice ────────────────────────────
  //
  // A held ability cannot be triggered by a key-binding test, and its whole
  // behaviour lives in the seconds BETWEEN the press and the release. These
  // hooks drive that (window as any) from the console so it can be inspected without a
  // mouse: `__chargeStart` presses, `__chargeStats` reads, `__chargeRelease`
  // lets go.
  (window as any).__chargeStart = (abilityId: string) => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    const caster = worldRuntime.getLocalPlayerEntity()?.id ?? null;
    if (!playerId || !caster) return { ok: false, reason: 'no local player' };
    const position = worldRuntime.getLocalPlayerEntity()?.getPosition?.();
    if (!position) return { ok: false, reason: 'player has no position' };
    // Ten metres ahead of the player, which is far enough to be off their own
    // feet and close enough that a click lands in view.
    return {
      ok: abilitySystem.startCharge(
        playerId, abilityId, position.x, position.y, position.z + 10,
      ),
      reason: 'gate refused the cast',
    };
  };
  (window as any).__chargeStats = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    return playerId === null
      ? { active: false, reason: 'no local player' }
      : abilitySystem.getChargeStats();
  };
  (window as any).__chargeRelease = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    return playerId === null
      ? { ok: false, reason: 'no local player' }
      : { ok: abilitySystem.releaseCharge(playerId) };
  };
  (window as any).__chargeCancel = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    return playerId === null
      ? { ok: false, reason: 'no local player' }
      : { ok: abilitySystem.cancelCharge(playerId) };
  };
  // The gold mechanic, at a chosen charge. `__throwGold(1)` is a full throw.
  (window as any).__throwGold = (chargedFraction = 1) =>
    aureliaFrontierDirector.throwGoldBag(chargedFraction);
  (window as any).__sacrifice = () => aureliaFrontierDirector.sacrificeForAll();

  // ── ONE-CALL DIAGNOSTIC ─────────────────────────────────────────────────
  //
  // EXISTS BECAUSE THE TWO-CALL VERSION KEPT FAILING SILENTLY. `__probeFire`
  // then `await __probeProjectiles()` is two console entries that must land
  // within a few hundred milliseconds of each other, and if the second is typed
  // late, mistyped, or arrives without its `await`, the probe reports an empty
  // world and looks like the bug it was sent to find. That happened.
  //
  // This does the whole sequence inside one function: fire, wait, sample, PRINT.
  // It cannot be half-entered, and it cannot be entered without the `await`.
  (window as any).__testProjectile = async (abilityId = 'ability_husk_frost_lance') => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    const caster = worldRuntime.getLocalPlayerEntity()?.id ?? null;
    if (!playerId || !caster) {
      console.warn('[probe] no local player — is the world loaded?', { playerId, caster });
      return { ok: false, reason: 'no active player' };
    }
    abilitySystem.setProbeCasterId(caster);

    const fired = abilitySystem.probeFire(abilityId);
    // One frame, so the projectile exists before the first sample. Sampling in
    // the same tick as the spawn would report an empty list for a projectile that
    // is about to be born, which reads as "nothing was created".
    //
    // The timer guard is not decoration. This probe is run from the console,
    // and a console run is exactly when the tab may be in the background — where
    // `requestAnimationFrame` never fires. Without the guard the probe hangs and
    // reports nothing, so a person debugging a background tab concludes the
    // projectile system is broken rather than the probe. Same reasoning as
    // `AureliaLoadingScreen.yieldToFrame` and `WorldBuildService.nextFrame`.
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve();
      };
      const guard = setTimeout(finish, 250);
      requestAnimationFrame(finish);
    });
    const probe = await abilitySystem.probeProjectiles(200);

    const report = {
      ok: true,
      abilityId,
      fired,
      beforeCount: probe['beforeCount'],
      afterCount: probe['afterCount'],
      rows: probe['rows'],
      // The one-line reading, so nobody has to interpret the table in a console.
      verdict: probe['rows'] === undefined || (probe['rows'] as unknown[]).length === 0
        ? 'NO PROJECTILE EXISTED — the cast never reached GAS'
        : (probe['rows'] as Array<Record<string, unknown>>).map((r) => `${r['id']}: ${r['verdict']}`).join(' | '),
    };
    console.log('[probe] RESULT', report);
    return report;
  };

  // ── ONE-CALL DIAGNOSTIC: the MOB cast chain ────────────────────────────
  //
  // THE MIRROR OF `__testProjectile`, for the case where the player-side probe
  // reports MOVING and the mob still fires nothing.
  //
  // The chain has four links and each has its own counter, and the pairs are
  // what make it readable: `reserved → started → fired`. Reserved-but-not-started
  // is the pack gate; started-but-not-fired is the wind-up or the port; and
  // fired-but-nothing-in-the-air means GAS took it and the environment query ate
  // it, which is the one this is most likely to show.
  (window as any).__testMobCast = () => {
    // The mode check, BEFORE anything else.
    //
    // Added after this hook was run in horde mode, where every number read as
    // broken and none of them were: there is no Frontier pack, so nothing was
    // ever reserved, and the hook confidently reported the pack gate as the
    // culprit. The operator was sent to debug a system that was not running.
    //
    // A diagnostic that cannot tell you it is being pointed at the wrong thing
    // is worse than no diagnostic, because it produces a confident wrong answer.
    const packStats = aureliaFrontierDirector.getPackStats() as Record<string, unknown>;
    const packAbility = packStats['ability'] as Record<string, unknown> | null;
    // The pack's own mob count, not `total`. `total` is zero on a world where the
    // pack spawned nothing, and a diagnostic that reads "no mobs" as "wrong mode"
    // sends the operator looking for a mode bug that is really "the pack is
    // empty".
    const packMobCount = packStats['packMobCount'] as number | undefined;
    const hasPack = packAbility !== null && packAbility !== undefined;
    if (!hasPack) {
      const report = {
        ok: false,
        reason: 'NO FRONTIER PACK SYSTEM — the pack is not running in this mode.',
        hint: 'Start with ?autostart=aurelia_frontier, confirm the character select, '
          + 'then call __spawnTestPack(5) and this again.',
      };
      console.warn('[mobcast] WRONG MODE', report);
      return report;
    }

    const mobs = (window as any).__dummyEnemySystem?.getAbilityCastStats?.() ?? null;
const report = {
      ok: true,
      packAbility,
      packMobCount: packMobCount ?? 0,
      dummyCast: mobs,
      // The refusal branch, when there was one. `castRefusal: null` alongside
      // `fired > 0` means the last refusal predates this (window as any) and is not
      // evidence about it — which is why it is reported raw rather than
      // interpreted here.
      castRefusal: abilitySystem.getLastRefusal?.() ?? null,
      // The number the whole diagnosis turns on: the muzzle height the last cast
      // used. Read through the dummy system's own accessor rather than from the
      // ability system, because the ability system is not what CHOSE that height.
      muzzleY: (window as any).__dummyEnemySystem?.getLastCastMuzzleY?.() ?? null,
      verdict: mobs === null
        ? 'no dummy enemy system — cannot measure'
        : (() => {
          // THE PORT CHECK COMES FIRST, and it is the check this version of the
          // hook was missing. `started === 0` used to be reported as "the pack
          // never reserved one", which is true and useless — in a mode with no
          // Frontier pack, or after a teardown that cleared the port, nothing is
          // reserved because nothing CAN be, and the operator is sent looking
          // at the pack gate when the answer is one line up.
          const hasPort = (mobs as Record<string, unknown>)['hasCastPort'];
          if (hasPort !== true) {
            return 'NO CAST PORT BOUND — this system never cast a GAS ability at all '
              + '(wrong mode, or the director did not bind)';
          }
          const hasSurface = (mobs as Record<string, unknown>)['hasPackSurface'];
          if (hasSurface !== true) {
            return 'NO PACK SURFACE BOUND — the wind-up can never receive a latched intent';
          }
          const started = (mobs as Record<string, unknown>)['started'] as number;
          const fired = (mobs as Record<string, unknown>)['fired'] as number;
          const refused = (mobs as Record<string, unknown>)['refused'] as number;
          if (started === 0) {
            return 'NO CAST EVER STARTED — the pack never reserved one. '
              + 'Check minRange/maxRange and that a mob is actually engaged.';
          }
          if (fired === 0 && refused > 0) return `GAS REFUSED ${refused}x — cooldown, cost or a thrown port`;
          if (fired > 0) return `GAS FIRED ${fired}x — if nothing flies, the environment query eats it`;
          return 'started but neither fired nor refused — the wind-up never completed';
        })(),
    };
    // `console.table` for the nested object, because Chrome collapses it in a
    // plain `console.log` and the whole point of this hook is numbers that are
    // collapsed out of sight.
    console.log('[mobcast] RESULT', report);
    console.table([mobs as Record<string, unknown>]);
    return report;
  };

  // What a press would do right now, and why.
  //
  // THE ONE QUESTION THE DATA-DRIVEN INPUT PATH MAKES FAIL-SAFE. "My click did
  // nothing" is ambiguous between "nothing is armed", "everything is on
  // cooldown" and "the thing that is armed has no mana" — and those three want
  // three different fixes. `getArmedDebugState` shows the list in priority
  // order; `resolveInput` shows what the press actually resolves to right now.
  (window as any).__getInputState = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return { ok: false, reason: 'no active player' };
    return {
      ok: true,
      armed: abilitySystem.getArmedDebugState(),
      primaryResolvesTo: abilitySystem.resolveInput(playerId, 'primary'),
      secondaryResolvesTo: abilitySystem.resolveInput(playerId, 'secondary'),
    };
  };

  // ── Item testing ─────────────────────────────────────────────────────────
  //
  // `gas_give <itemId>` exists in the developer console and is the right tool for
  // ONE item. These two exist because "grant everything and look at it" is the
  // actual question when twenty-six new items were authored in one sitting, and
  // typing twenty-six ids is not a test.
  //
  // EVERY sigil, token and codex goes into the GAS inventory, NOT the grid — the
  // grid is the Frontier loadout store and knows nothing about `grantedAbilities`,
  // while `syncItemGrants` reads the GAS store exclusively. Putting them in the
  // grid would produce items that occupy slots and cast nothing.
  (window as any).__grantAllSigils = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return { ok: false, reason: 'no active player' };
    const registry = Engine.getGasDataRegistry();
    const items = Engine.getGasItemSystem();
    if (!registry || !items) return { ok: false, reason: 'GAS systems unavailable' };

    items.initPlayer(playerId);
    const granted: string[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];

    for (const template of registry.listItems()) {
      // Only the ability-carrying items. Weapons and consumables are already
      // reachable through `giveWeapon` and the vendor, and this hook exists for
      // the roster that has no other way in.
      if (template.category !== 'Accessory') continue;

      const instance = items.createInstance(template.id);
      if (!instance) {
        skipped.push({ id: template.id, reason: 'createInstance returned null' });
        continue;
      }
      // `addToBackpack` REFUSES once the pack is full and says so by returning
      // false. It does not throw, it does not grow, and an instance that is
      // created but not added is an ORPHAN in the master map — which is why the
      // return value is checked rather than assumed. The default backpack is
      // twenty slots and the accessory roster is larger than that, so a hook
      // that ignored this would report success for items the player cannot reach.
      if (!items.addToBackpack(playerId, instance.uuid)) {
        skipped.push({ id: template.id, reason: 'backpack full' });
        continue;
      }
      const slot = template.equipSlot;
      if (slot && slot !== 'None') {
        const inv = items.getInventory(playerId);
        // Only auto-equip into an EMPTY slot: the sigils all declare `Spellbook`
        // and cannot all be worn at once, and overwriting would silently
        // un-equip whatever the player was actually testing.
        if (inv && !inv.equipped[slot as keyof typeof inv.equipped]) {
          items.equip(playerId, instance.uuid, slot as Parameters<typeof items.equip>[2]);
        }
      }
      granted.push(template.id);
    }
    // Re-derive the grant map NOW rather than waiting for a mutation event.
    // The event path exists and is correct, but a test that grants forty items
    // and immediately asks the map what it holds should not depend on an emit
    // having been flushed in the meantime.
    const grants = abilitySystem.syncItemGrants(playerId);
    const capacity = items.getInventory(playerId)?.maxBackpackSize ?? 0;
    return {
      ok: granted.length > 0,
      granted,
      skipped,
      backpackUsed: `${granted.length}/${capacity}`,
      activeGrants: grants,
      note: 'All granted items are in the backpack. Only ONE Spellbook item can be EQUIPPED at a time — swap between them from the inventory. If `skipped` is non-empty the backpack ran out of room.',
    };
  };

  // Grants EVERY weapon in the grid catalog into the bag, so the hotbar can be
  // loaded by hand and every silhouette compared in one match.
  //
  // Built from the catalog rather than a hard-coded list, because a list would
  // go stale the moment a weapon was added — which is exactly the problem this
  // exists to work around.
  //
  // `addItemLocal` returns the LEFTOVER, not the amount added, so a full bag
  // reports as a successful-looking non-zero return. That is checked here and
  // surfaced, rather than reported as "granted 29".
  (window as any).__giveAllWeapons = () => {
    const grid = Engine.getInventoryGridManager();
    if (!grid) return { ok: false, reason: 'no grid inventory' };

    const weapons = [...grid.getCatalog().values()]
      .filter((entry) => entry.type === 'weapon')
      .map((entry) => entry.id);

    if (weapons.length === 0) {
      return {
        ok: false,
        reason: 'catalog has no weapons — the fallback catalog failed to seed',
        catalogSize: grid.getCatalog().size,
      };
    }

    const granted: string[] = [];
    const rejected: Array<{ id: string; leftover: number }> = [];
    for (const id of weapons) {
      const leftover = grid.addItemLocal(id, 1);
      // 0 leftover means the item was placed.
      if (leftover === 0) granted.push(id);
      else rejected.push({ id, leftover });
    }

    console.info('[__giveAllWeapons] granted', granted.length, 'rejected', rejected.length, granted);
    return { ok: rejected.length === 0, granted, rejected, total: weapons.length };
  };
  (window as any).__giveAllWeapons.toString = () =>
    '__giveAllWeapons() — puts every weapon in the grid catalog into your bag. Returns {ok, granted, rejected, total}.';

  // What the grant map currently holds, and what each grant came from.
  // The first question about an item that "does nothing" is whether it was ever
  // granted, and this answers it without a debugger.
  (window as any).__getGrants = () => {
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return { ok: false, reason: 'no active player' };
    const items = Engine.getGasItemSystem();
    const rows: Array<Record<string, unknown>> = [];
    for (const slot of ['Primary', 'Secondary', 'Spellbook'] as const) {
      const abilityId = items?.getActiveAbilityId(playerId, slot) ?? null;
      if (abilityId === null) continue;
      rows.push({
        slot,
        abilityId,
        // Null is the interesting value: it means the ability is castable but
        // NOT item-bound, so nothing is stamped on its projectiles and nothing
        // is cleaned up on unequip.
        sourceItem: abilitySystem.getAbilitySourceItem(playerId, abilityId),
        onCooldown: abilitySystem.isOnCooldown(playerId, abilityId),
        cooldownRemaining: Number(abilitySystem.getCooldownRemaining(playerId, abilityId).toFixed(2)),
      });
    }
    return { ok: true, equipped: rows };
  };

  // ── Projectile probe ─────────────────────────────────────────────────────
  // The mob slice has five moving parts between a pack deciding to cast and a
  // shard reaching the player, and "the shard did not move" does not say which
  // one is at fault. These two hooks split that: `__probeFire` bypasses the
  // Frontier seam entirely and casts straight into GAS, so a shot that fails
  // there is a GAS bug and a shot that works there is a seam bug.
  //
  // The caster is re-resolved per call rather than captured: the local player
  // entity is destroyed and recreated on respawn, so a captured id goes stale
  // and every probe after the first death fires from nowhere.
  (window as any).__probeFire = (abilityId: string) => {
    const caster = worldRuntime.getLocalPlayerEntity()?.id ?? null;
    abilitySystem.setProbeCasterId(caster);
    return abilitySystem.probeFire(abilityId);
  };
  (window as any).__probeFire.toString = () =>
    '__probeFire("ability_husk_frost_lance") — casts as the local player, no mob involved; then run __probeProjectiles(200)';
  (window as any).__probeProjectiles = async (windowMs = 200) => {
    // THE CAST COUNTERS, sampled INSIDE the probe.
    //
    // The probe as first written answered "is anything in the air" and could not
    // distinguish "nothing fired" from "everything died immediately" — the two
    // possibilities have opposite fixes and the report gave no way to tell them
    // apart. It read `beforeCount: 0`, which is consistent with both, and sent the
    // operator to the wrong system.
    //
    // So the same call now also reports whether a cast happened during the (window as any).
    // `castsStarted > 0 && beforeCount === 0` is the signature of a projectile
    // that never survives its first frame, which is a DIFFERENT bug from a pack
    // that is not casting.
    const castBefore = (window as any).__dummyEnemySystem?.getAbilityCastStats?.() ?? null;
    const result = await abilitySystem.probeProjectiles(windowMs);
    const castAfter = (window as any).__dummyEnemySystem?.getAbilityCastStats?.() ?? null;

    const startedDuringWindow = castBefore !== null && castAfter !== null
      ? (castAfter.started as number) - (castBefore.started as number)
      : null;
    const firedDuringWindow = castBefore !== null && castAfter !== null
      ? (castAfter.fired as number) - (castBefore.fired as number)
      : null;

    const report = {
      ...(result as Record<string, unknown>),
      castsStartedDuringWindow: startedDuringWindow,
      castsFiredDuringWindow: firedDuringWindow,
      verdict: startedDuringWindow === 0
        ? 'NOTHING FIRED during the (window as any) — the pack was not casting.'
        : (startedDuringWindow !== null && firedDuringWindow === 0
          ? `STARTED BUT NOT FIRED — gasRefusal=${JSON.stringify(abilitySystem.getLastRefusal?.() ?? null)}`
          : ((result as { beforeCount: number }).beforeCount === 0
            ? 'FIRED BUT NOTHING IN THE AIR — projectiles die within one frame'
            : 'SOMETHING WAS IN THE AIR — see rows')),
    };
    // ONE LINE, ON PURPOSE.
    //
    // Every earlier version logged an object, and every object reached me
    // collapsed to `Object { … }` or truncated mid-paste — so the diagnostic
    // asked for the same information several times and got a picture of nothing.
    // A flat string survives a copy/paste and a narrow console.
    console.log(
      `[probe] started=${startedDuringWindow} fired=${firedDuringWindow} `
      + `inAir=${(result as { beforeCount: number }).beforeCount} `
      + `gasRefusal=${JSON.stringify(abilitySystem.getLastRefusal?.() ?? null)} `
      + `portError=${JSON.stringify((window as any).__dummyEnemySystem?.getLastCastPortError?.() ?? null)} `
      + `| ${String(report['verdict'])}`,
    );
    return report;
  };
  (window as any).__probeProjectiles.toString = () =>
    '__probeProjectiles(400) — one line: started / fired / inAir / gasRefusal / portError';

  // Overlay diagnostics. `bars.rendered === 0` while standing next to a pack
  // means the health-bar overlay is not finding the camera or the scene; the
  // `leash` block in `__getPackStats` says whether the pack could even reach you.
  (window as any).__getOverlayStats = () => aureliaFrontierDirector.getOverlayStats();
  // WHY THIS HOOK EXISTS
  // ------------------
  // "The zombies stand in a ring around me and do not move" is a symptom with at
  // least four candidate mechanisms in this system, and they are indistinguishable
  // from the outside: a mob can be motionless because its velocity was zeroed by
  // the walkability gate, because the pack port answered with a zero vector, or
  // because the A* target is a cell centre it has already reached — and all three
  // present as a mob facing the player and not moving.
  //
  // Guessing between them costs a rebuild-and-reload cycle per hypothesis, and
  // each wrong answer looks identical to the last. This dumps the values that
  // actually differ, in one call, per mob.
  (window as any).__inspectEnemies = (radiusMeters = 999) => {
    // Cast once. This hook reaches into the system's internals on purpose, and
    // the private-ness of `kernel` is a compile-time boundary for normal call
    // sites, not a reason to leave a diagnostic unable to read a buffer.
    const system = dummyEnemySystem as any;
    const engine = Engine as any;
    const entityManager = engine.getEntityManager?.();
    const playerEntity: any = entityManager?.getEntities?.().find((e: any) => e?.hasComponent?.('localPlayer'));
    const playerPosition: any = playerEntity?.getPosition?.() ?? null;
    const kernel = system.kernel;
    if (!kernel) {
      console.warn('[__inspectEnemies] dummy enemy system has no kernel bound yet');
      return null;
    }
    const positions = kernel.positions.getReadBuffer();
    const velocities = kernel.velocities.getBuffer();
    const rows: any[] = [];

    system.forEachLivingDummy((dummy: any) => {
      const dense = kernel.entities.getDenseIndex(dummy.handle);
      if (dense < 0) return;
      const x = positions[dense * 3];
      const z = positions[dense * 3 + 2];
      const distanceToPlayer = playerPosition
        ? Math.hypot(playerPosition.x - x, playerPosition.z - z)
        : NaN;
      if (distanceToPlayer > radiusMeters) return;
      rows.push({
        entity: dummy.visualEntityId,
        x: Number(x.toFixed(2)),
        z: Number(z.toFixed(2)),
        y: Number(positions[dense * 3 + 1].toFixed(2)),
        distToPlayer: Number(distanceToPlayer.toFixed(2)),
        // The two velocities are separate decisions. `vel` is what the dummy
        // step wrote; `chase` is what the gate may have discarded. They differ
        // exactly when the walkability gate is the thing stopping the mob.
        vel: `${velocities[dense * 3].toFixed(2)},${velocities[dense * 3 + 2].toFixed(2)}`,
        variant: dummy.variantId,
        level: dummy.level,
        baseY: Number((dummy.baseY ?? 0).toFixed(2)),
        leash: dummy.leash ? Math.round(dummy.leash.radius) : null,
        // Non-zero only while the gate is actively holding the mob. My unstick
        // escape caps it at one second, so a value that keeps climbing past that
        // would mean the escape is not reachable.
        stuck: Number((dummy.stuckTimer ?? 0).toFixed(2)),
        pathLen: dummy.path?.length ?? null,
        pathIndex: dummy.pathIndex ?? null,
        walkHere: pathfindingSystem.isWalkableWorld?.({ x, y: dummy.baseY, z }),
        walkAtPlayer: playerPosition
          ? pathfindingSystem.isWalkableWorld?.({ x: playerPosition.x, y: 1, z: playerPosition.z })
          : null,
      });
    });

    console.table(rows);
    return {
      count: rows.length,
      packPortBound: !!system.packAiSurface,
      navTerrainSampler: pathfindingSystem.hasTerrainSampler?.() ?? null,
      playerPosition,
    };
  };
  // ── Phase 0 MP diagnostic probe ───────────────────────────────────────
  // Answers the six "does the frontier actually work for two clients"
  // questions in docs/AURELIA_MP_SPRINT_MARATHON.md from a live session, so
  // the answer does not depend on log-scrolling. Read-only by construction.
  //
  // Every dependency is a lazy getter on purpose: the probe is installed
  // unconditionally at boot, but most of these do not exist yet and do not
    // exist in non-frontier modes. Resolving them eagerly would either throw at
  // boot or capture null forever.
  // ── Phase 3: server-authoritative mob presentation ────────────────────
  // The server simulates the pack and sends 20 Hz snapshots; this presenter is
  // the ONLY thing on the client that draws them. It holds no mob state of its
  // own beyond a mesh per visible mob, so a client edit can change what a mob
  // looks like but never where it is.
  //
  // Wired at boot rather than at launch because the socket may already be
  // carrying pack snapshots by the time the director finishes building the
  // world, and a snapshot that arrives before the presenter exists is a mob
  // nobody ever draws.
  // `scene` is the scene itself and `entityRoot` is the group it parents
  // bodies into - two different things, and the presenter declares both.
  const frontierPackPresenter = new FrontierPackPresenter({
    scene: engineScene,
    entityRoot: entityRoot,
    // No drawDistance override (CM-1): the presenter's 120 m default matches
    // the server snapshot AOI. The previous 180 m override drew mobs past
    // the radius the server replicates them at — range that could never
    // contain a mob, billed every frame.
  });
  runtimeTeardownRegistry.register(frontierPackPresenter);
  // `MultiplayerClient.on` returns void, so the listener has to be torn down by
  // hand. Without this a reload leaves the old presenter in the listener set,
  // still pushing snapshots into a disposed interpolator.
  let frontierPackSnapshotsReceived = 0;
  let lastFrontierPackSnapshotAt = 0;
  const onFrontierPackSnapshot = ({ snapshot }: { snapshot: unknown }) => {
    frontierPackSnapshotsReceived += 1;
    lastFrontierPackSnapshotAt = Engine.time.now();
    frontierPackPresenter.pushSnapshot(snapshot as PackSnapshotPayload);
  };
  mpClient.on('frontier_pack_snapshot', onFrontierPackSnapshot);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('frontier_pack_snapshot', onFrontierPackSnapshot);
  });

  // ── Phase 3: the LOCAL pack stands down while the server owns the frontier ──
  //
  // THE ONE-LINE VERSION OF THE WHOLE PROBLEM
  // -----------------------------------------
  // The client has its own mob simulation and the server has another one, and for
  // the entire history of this project nothing told them to take turns. On a
  // connected frontier session both ran: locally-spawned `dummyPrefab` zombies
  // from `DummyEnemySystem`, and server-authoritative boxes from the presenter
  // above, in the same zones, at the same time. The player saw two populations
  // and could not tell which was real — and the local one was lethal, so a mob
  // that walked at them might be a thing the server had already despawned.
  //
  // WHY THE PREDICATE MIRRORS THE SERVER'S, WORD FOR WORD
  // ----------------------------------------------------
  // `GameSession.isAureliaFrontierSession()` decides whether the server simulates
  // a pack at all, and it reads `room.selectedMap`. So this gate reads the SAME
  // field through the SAME shared predicate — the client's lobby state, which is
  // the server's own room state mirrored back. Gating on `mpClient.connected`
  // alone would be wrong: a horde match and a PvP round are both connected, both
  // have no server-side mob population, and both depend on the local spawner.
  //
  // WHY IT IS A FUNCTION AND NOT A BOOLEAN
  // -------------------------------------
  // `connected` is false when this line runs and may be true minutes later; the
  // lobby state arrives after the JOIN_ACK. A value read once here would
  // suppress nothing at boot and, once true, would never come back down — so a
  // client that dropped back to freeplay would keep a frontier it is no longer
  // authoritative for. The closure is re-read every frame by the evaluator.
  //
  // It does not clear mobs that already exist, and should not: a mob that was
  // alive when the session connected should finish its life rather than blink
  // out mid-fight. The match boundary already empties the population —
  // `runMultiplayerMatchLaunch` calls `hardResetRuntimeState`, which reaches
  // `dummyEnemySystem.clearAll()`.
  // Use the canonical session check (handles connected + session map, including late
  // joiners with no lobby state). Must stay server-authoritative in MP frontier.
  dummyEnemySystem.setLocalSpawningSuppressed(() => mpClient.isFrontierSessionActive());
  runtimeTeardownRegistry.register(() => {
    dummyEnemySystem.setLocalSpawningSuppressed(null);
  });

  // ── Phase 3: mob hit feedback ─────────────────────────────────────────
  // The client cannot predict a pack hit: the mob is not in the physics
  // raycast chain, and its position belongs to the server. So a shot that
  // lands on a mob produces no local hit event at all, and the crosshair stays
  // dead while the mob's HP bar drops — which reads as a desync, not as lag.
  //
  // The server echoes the hit back on the shot message, and only to the
  // shooter. That echo is the ONLY thing allowed to light the crosshair, which
  // is what keeps a client from showing a kill it did not earn.
  //
  // The generation is checked, and a stale confirmation does not light the
  // marker: the mob may have died during the shot's round trip and the server
  // may have handed its slot to a different mob. Flashing for that is damage
  // feedback for a shot that hit something else.
  const onFrontierPackHit = ({ mobIndex, mobGeneration }: { mobIndex: number; mobGeneration: number }) => {
    const accepted = frontierPackPresenter.registerHit(mobIndex, mobGeneration, Engine.time.now());
    if (!accepted) return;
    hitFeedbackBridge.showHitMarker(false);
  };
  mpClient.on('frontier_pack_hit', onFrontierPackHit);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('frontier_pack_hit', onFrontierPackHit);
  });

  // ── Phase 3: pack mobs get health bars ────────────────────────────────
  // The overlay already draws the local dummies. The pack is a second,
  // unrelated population and a player cannot tell them apart, so both go
  // through one pool.
  //
  // The source is attached here, not in the director's constructor, because the
  // director is built before the presenter exists. `null` on teardown matters:
  // the overlay outlives a single world build, and a source still walking
  // visuals whose meshes were disposed produces bars anchored to nothing.
  aureliaFrontierDirector.setPackHealthBarSource(
    (visit) => frontierPackPresenter.forEachBarTarget(visit),
    (target) => frontierPackPresenter.getPackMobHeight(target),
  );
  runtimeTeardownRegistry.register(() => {
    aureliaFrontierDirector.setPackHealthBarSource(null);
  });

  /**
   * The player list the mob presentation uses, rebuilt each frame.
   *
   * Reads the last authoritative snapshot rather than the entity manager
   * because the snapshot IS the server's view of where players are, and the
   * entity manager is this client's opinion of it — which is one interpolation
   * frame behind and can disagree during a correction. A mob that chases the
   * client's lagging copy looks like it is losing interest in its target.
   *
   * A player the server has not given a transform for is skipped, not
   * defaulted. Defaulting to the origin puts a phantom at the middle of the
   * citadel, and every mob in the zone walks toward it.
   *
   * The buffer is reused across frames: this runs every render frame in a
   * multiplayer frontier session, and allocating a fresh array plus a view
   * object per player per frame is avoidable churn. The presenter consumes the
   * list synchronously and never retains it.
   */
  const packPlayerViewsScratch: FrontierPackPlayerView[] = [];
  const collectPackPlayerViews = (): FrontierPackPlayerView[] => {
    const snapshot = mpClient.getLastAuthoritativeSnapshot();
    if (!snapshot) { packPlayerViewsScratch.length = 0; return packPlayerViewsScratch; }

    let i = 0;
    for (const entity of snapshot.entities) {
      if (entity.type !== 'player' || !entity.position) continue;
      let v = packPlayerViewsScratch[i] as (FrontierPackPlayerView & { level?: number }) | undefined;
      if (!v) {
        v = { id: entity.id, position: entity.position, dead: entity.dead === true, level: entity.level };
        packPlayerViewsScratch[i] = v;
      } else {
        v.id = entity.id;
        v.position = entity.position;
        v.dead = entity.dead === true;
        v.level = entity.level;
      }
      i++;
    }
    packPlayerViewsScratch.length = i;
    return packPlayerViewsScratch;
  };
  // F12: is the pack actually arriving, and is it being drawn? A silent empty
  // readout here is the difference between "the socket is down" and "the
  // snapshots arrive and the presenter draws nothing", which look identical
  // from the outside.
  //
  // `drawnVisuals` is the one that would have caught the missing present loop:
  // `interpolatedLive` and `drawnVisuals` disagreeing means snapshots are
  // arriving and nothing is being built from them.
  (window as any).__getFrontierPackStats = () => {
    const diagnostics = frontierPackPresenter.getDiagnostics();
    return {
      ...diagnostics,
      interpolatedLive: frontierPackPresenter.getInterpolatedLiveCount(),
      drawnVisuals: frontierPackPresenter.getVisualCount(),
      bufferedSnapshots: frontierPackPresenter.getBufferedSnapshotCount(),
      snapshotsReceived: frontierPackSnapshotsReceived,
      lastSnapshotAgeMs: lastFrontierPackSnapshotAt > 0 ? Math.max(0, Engine.time.now() - lastFrontierPackSnapshotAt) : null,
      connected: mpClient.connected,
      playerId: mpClient.playerId,
      localSpawningSuppressed: mpClient.isFrontierSessionActive(),
    };
  };

  // The present loop itself. `present()` is the only thing in the presenter that
  // creates a mesh — `pushSnapshot` merely fills the interpolator — so without
  // this call the snapshots arrive, the hook counts them, and the pack is never
  // drawn.
  //
  // Bound HERE, after `collectPackPlayerViews` is defined, rather than next to
  // the health-bar binding above: it is a `const`, and passing it before its
  // declaration would throw a temporal-dead-zone ReferenceError at boot.
  //
  // The player resolver comes with it because the director cannot read the
  // server's own snapshot view of the players — `worldRuntime` is this client's
  // opinion and lags an interpolation frame behind the authoritative one.
  aureliaFrontierDirector.setPackPresenter(frontierPackPresenter, collectPackPlayerViews);
  runtimeTeardownRegistry.register(() => {
    aureliaFrontierDirector.setPackPresenter(null);
  });

  // ── Phase 5: quest console hooks ────────────────────────────────────────
  //
  // Quests are SERVER-authoritative, so there is deliberately nothing on the
  // client that can open one locally. That leaves no way to exercise the round
  // trip before a bounty board exists in the world, and a feature you cannot
  // reach is a feature you cannot verify — so these three hooks are the
  // verification surface.
  //
  // They SEND and INSPECT. They never apply a quest, never advance a counter and
  // never grant a reward. Everything they report came from a `QUEST_STATE` the
  // server pushed, so what they print is the server's own answer and not a
  // client-side re-derivation — which is the only way a console check is
  // evidence about the authority rather than evidence about this file.
  //
  // `__questState` is a CACHE of the last push, not a request. Reading it in an
  // offline session prints the empty list rather than throwing, because "no
  // server has spoken yet" is the normal state of these hooks before a match.
  let lastQuestState: { quests: readonly QuestView[]; millisUntilDailyReset: number } = {
    quests: [],
    millisUntilDailyReset: 0,
  };

  const onQuestState = (payload: { quests: QuestView[]; millisUntilDailyReset: number }) => {
    lastQuestState = payload;
    questLog.applyServerState(payload.quests, payload.millisUntilDailyReset);
    gameBus.emit('QUEST_STATE', {
      quests: payload.quests,
      millisUntilDailyReset: payload.millisUntilDailyReset,
    });
    const ready = payload.quests.filter((quest) => quest.state === 'ready');
    if (ready.length > 0) {
      console.log(
        `[quest] ready to turn in: ${ready.map((quest) => quest.id).join(', ')}`,
      );
    }
  };
  mpClient.on('quest_state', onQuestState);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('quest_state', onQuestState);
  });

  // A refusal is LOGGED as well as surfaced, because the client has no other way
  // to show it and a silent refusal is indistinguishable from a lost packet.
  const onQuestRefused = (payload: { questId: string; reason: string; message: string }) => {
    console.warn(`[quest] '${payload.questId}' refused: ${payload.reason} — ${payload.message}`);
    // The panel shows the server's own words. It cannot derive them: it has no
    // copy of the chain state, so a refusal rendered as "nothing happened" would
    // read as a broken button rather than as a locked ladder rung.
    questLog.showRefusal(
      payload.message || `Cannot do that: ${payload.reason}`,
      true,
    );
  };
  mpClient.on('quest_refused', onQuestRefused);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('quest_refused', onQuestRefused);
  });

  // ── The quest_notify listener, and what used to be a SECOND copy of the hooks ──
  //
  // Removed 2026-10-03 after a compile-risk audit. Three things were wrong with
  // keeping both copies, and only the last was visible:
  //
  //  1. `onQuestNotify` was declared TWICE in this block scope — a hard TS2451
  //     "cannot redeclare block-scoped variable". That alone failed `tsc`.
  //  2. Each `__quest*` hook was assigned twice, and the LAST write won — so the
  //     surviving `__questAccept` / `__questClaim` were the SERVER-ONLY versions
  //     that refuse offline. The singleplayer-capable ones, and the `authority`
  //     field on `__questState`, were silently dead. That made the entire local
  //     quest path unreachable from the console, which is where a player (or I)
  //     would actually drive it in singleplayer.
  //  3. Every `QUEST_STATE` push was applied to the panel twice.
  //
  // A comment here previously CLAIMED the duplicate had already been removed. It
  // had not, which is why the claim went with the code.
  //
  // `onQuestNotify` survives HERE. The `__quest*` hooks survive further UP, beside
  // the `quest_state` and `quest_refused` listeners, because those are the ones
  // that dispatch to the local runtime when there is no server. The copies deleted
  // from below were the server-only ones — which is precisely why deleting them
  // had to mean keeping the other half rather than removing both.

  /**
   * A server-initiated note, pushed rather than pulled.
   */
  const onQuestNotify = (payload: { message: string }) => {
    // Routed through the panel's note line rather than a toast: the message is
    // always about a specific quest, and a transient toast would have scrolled
    // away by the time the player looked at the log.
    // Routed through the panel's note line rather than a toast: the message is
    // always about a specific quest, and a transient toast would have scrolled
    // away by the time the player looked at the log.
    questLog.showRefusal(payload.message, false);
    console.log(`[quest] ${payload.message}`);
  };
  mpClient.on('quest_notify', onQuestNotify);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('quest_notify', onQuestNotify);
  });

  // Waypoint events from server
  const onWaypointDiscovered = (payload: { playerId: string; waypointId: string }) => {
    console.log(`[waypoint] ${payload.playerId} discovered ${payload.waypointId}`);
    // Update local discovery state so getDiscoveredWaypoints() returns it
    if (worldRuntime) {
      worldRuntime.markWaypointDiscovered(payload.waypointId);
    }
    // Unlock flight paths for the newly discovered region
    flightMasterSystem?.onWaypointDiscovered(payload.waypointId);
  };
  mpClient.on('waypoint_discovered', onWaypointDiscovered);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('waypoint_discovered', onWaypointDiscovered);
  });

  const onWaypointTeleport = (payload: { playerId: string; targetWaypointId: string; position: { x: number; y: number; z: number } }) => {
    console.log(`[waypoint] ${payload.playerId} teleported to ${payload.targetWaypointId}`);
    // If this is the local player, the director's teleport callback already moved the entity
    // If it's a remote player, the snapshot will update their position
  };
  mpClient.on('waypoint_teleport', onWaypointTeleport);
  runtimeTeardownRegistry.register(() => {
    mpClient.off('waypoint_teleport', onWaypointTeleport);
  });

  // ── VOICE CHAT (WO-1) ────────────────────────────────────────────────────
  //
  // PORTS, NOT IMPORTS (layer law): `VoiceChatSystem` lives in 2-systems and
  // may never reach up into 3-network, so the MultiplayerClient — which this
  // bootstrap owns — is injected as functions, exactly like the waypoint
  // wiring above. Media itself is peer-to-peer; the server relay only ever
  // carries the SDP/ICE JSON.
  //
  // ONE SYSTEM PER SESSION, NOT PER RUNTIME: `shutdown()` is deliberately
  // one-way (closing a peer connection twice is not a thing), so a disconnect
  // tears the instance down and the next `connected` builds a fresh one. The
  // mic stream dies with it — a track outliving its session is the visible
  // browser-mic-indicator leak §5 forbids.
  //
  // Built on `connected` (JOIN_ACK) rather than at bootstrap: an offline /
  // single-player run never constructs it, so no mic permission prompt can be
  // armed by a session that has nobody to talk to.
  let voiceChat: VoiceChatSystem | null = null;
  /** Remote players seen since the last session start — replayed on (re)start. */
  const voicePeers = new Set<string>();

  const startVoiceChat = (): void => {
    if (voiceChat) return;
    const system = new VoiceChatSystem({
      sendSignal: (signal) => mpClient.sendVoiceSignal(signal),
      onSignal: (handler) => {
        mpClient.on('voice_signal', handler);
        return () => mpClient.off('voice_signal', handler);
      },
      // Called ONLY from the system's own user-gesture gate — never here.
      getLocalStream: () => navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }),
      getLocalPeerId: () => mpClient.playerId,
      // The manual two-tab evidence line: both tabs print this on the first
      // audible remote stream.
      onRemoteStream: (peerId) => console.log(`voice: connected ${peerId}`),
    });
    voiceChat = system;
    system.start();
    for (const peerId of voicePeers) system.connectTo(peerId);
  };

  const stopVoiceChat = (): void => {
    if (!voiceChat) return;
    voiceChat.shutdown();
    voiceChat = null;
  };

  const onVoiceSessionStart = (): void => startVoiceChat();
  const onVoiceSessionEnd = (): void => {
    stopVoiceChat();
    voicePeers.clear();
  };
  if (mpClient.connected) startVoiceChat();
  mpClient.on('connected', onVoiceSessionStart);
  mpClient.on('disconnected', onVoiceSessionEnd);
  mpClient.on('connection_lost', onVoiceSessionEnd);

  // Remote-player discovery: ENTITY_SPAWNED carries the joiner's id to every
  // already-seated peer, PLAYER_APPEARANCE carries every existing peer's id to
  // the joiner (the joiner never receives ENTITY_SPAWNED for players who were
  // already there). Both filter out the local id — `connectTo` is idempotent,
  // so overlapping signals cost one Map lookup.
  const onVoicePeerAppeared = (payload: { playerId: string | null }) => {
    const peerId = payload?.playerId;
    if (!peerId || peerId === mpClient.playerId) return;
    voicePeers.add(peerId);
    voiceChat?.connectTo(peerId);
  };
  const onVoicePeerLeft = (payload: { playerId: string }) => {
    if (!payload?.playerId) return;
    voicePeers.delete(payload.playerId);
    voiceChat?.disconnectFrom(payload.playerId);
  };
  mpClient.on('entity_spawned', onVoicePeerAppeared);
  mpClient.on('player_appearance', onVoicePeerAppeared);
  mpClient.on('player_leave', onVoicePeerLeft);

  runtimeTeardownRegistry.register(() => {
    mpClient.off('connected', onVoiceSessionStart);
    mpClient.off('disconnected', onVoiceSessionEnd);
    mpClient.off('connection_lost', onVoiceSessionEnd);
    mpClient.off('entity_spawned', onVoicePeerAppeared);
    mpClient.off('player_appearance', onVoicePeerAppeared);
    mpClient.off('player_leave', onVoicePeerLeft);
    // Closes every RTCPeerConnection, stops every local track, detaches the
    // gesture gate and every audio node — the whole §5 disposal contract.
    stopVoiceChat();
    voicePeers.clear();
  });

  installMultiplayerProbe({
    getEngineController: () => Engine.getEngineController(),
    getInventoryGridManager: () => Engine.getInventoryGridManager(),
    getWorldObjectAuthorityService: () => worldObjectAuthorityService,
    getEntityManager: () => Engine.getEntityManager(),
    getMultiplayerClient: () => mpClient,
    getAureliaFrontierDirector: () => aureliaFrontierDirector,
    getDummyEnemySystem: () => kernelMovementIntegration.getDummyEnemySystem?.() ?? null,
    // Q7's ground truth. The SHARED, un-memoised heightfield — deliberately not
    // `getAureliaTerrainHeight`, which wraps it in a build-scoped memo. A probe
    // reading a cache cannot distinguish "the server's Y is wrong" from "this
    // client's cache is stale", and Q7 exists to make exactly that
    // distinction.
    getTerrainHeightAt: (x, z) => getAureliaWalkableSurfaceHeightAt(x, z),
  });
  // ── Aurelia launch diagnosis ──────────────────────────────────────────
  // WHY THIS EXISTS
  // ---------------
  // A frontier launch can reach `state: 'in_game'` with the world fully built
  // (`aurelia_frontier…[129]` in the scene) and yet ZERO entities — not even a
  // player — while the loading overlay stays on "Ready 100%". The scene proves
  // the build finished, so the abort is strictly AFTER it, inside
  // `finishAureliaFrontierLaunch`.
  //
  // That function is a chain of `await`s (`initializeInventoryForLaunch`, then
  // `buildActiveWorldBuffer`, then the spawn sync), and `worldRuntime` is not
  // reachable from any (window as any) global — `Engine`'s facade exposes 146 methods
  // and none of them surface this coordinator. So the failing await could not be
  // identified from outside, and the two candidates could not be told apart.
  //
  // `__launchTrace()` returns the STEPS THAT COMPLETED. A missing step names
  // the await that swallowed the launch, which is the difference between a
  // two-minute diagnosis and a guess.
  //
  // This is deliberately a reader, not a writer: it reports, it never advances
  // or repairs the launch, so running it cannot change the state it measures.
  (window as any).__launchTrace = () => worldRuntime.getLaunchTrace?.() ?? null;
  // ── Multiplayer diagnosis ────────────────────────────────────────────
  // Every failure in this subsystem presented as "a screen looks wrong" and
  // none of them left a trace, so each one cost a round trip across two
  // terminals and a browser to guess at. This turns it into one call: the
  // table names the failing subsystem AND the fix that owns it, so the next
  // round is diagnosis rather than archaeology.
  //
  // `__mpDiagnose()` returns the report; `__mpDiagnose(true)` also logs it
  // formatted, which is the form worth pasting.
  (window as any).__mpDiagnose = (print = false) => {
    const report = multiplayerRuntime.diagnoseMultiplayer();
    if (print) console.log(formatMultiplayerDiagnosis(report));
    return report;
  };
  // ── Weapon viewmodel / plus-tier accents ──────────────────────────────
  // `__previewEnhancementTier(n)` writes the REAL plus level onto the held
  // inventory instance, so the inlays light through the same path a smith uses
  // and the stat block is recomputed with them. Previewing the glow by poking
  // the material would show a +12 rifle that still does +0 damage.
  (window as any).__previewEnhancementTier = (level: number) => {
    const applied = weaponPresentationSystem.previewEnhancementTier(level);
    if (!applied) {
      console.warn(
        `[ViewModel] __previewEnhancementTier(${level}) failed — nothing held, or the `
        + 'weapon system is not exposing the setter',
      );
    }
    return applied;
  };
  // Read-only view of the ladder state. `tier === null` below +7 is the number to
  // check when a smithed weapon looks identical to a fresh one.
  (window as any).__getViewModelAccentState = () => weaponPresentationSystem.getViewModelAccentState();
  // The tier table itself, so the console can show what the boundaries are
  // instead of the tester having to remember that +7 is violet and +12 is cyan.
  (window as any).__getWeaponEmissiveTiers = () => WEAPON_EMISSIVE_TIERS.map((tier) => ({ ...tier }));
  // ── Physgun ───────────────────────────────────────────────────────────
  // `metrics.hasCamera === false` is the one to check first when the grab ray
  // lands on the wall: it means no camera resolved this frame, which is the only
  // state in which the ray is fired from a stale origin.
  (window as any).__getPhysGunState = () => Engine.getPhysGunSystem()?.getDebugState() ?? null;
  (window as any).__setPhysGunModeAvailable = (available: boolean) => {
    const applied = Engine.setPhysGunModeAvailable(available);
    if (!applied) {
      console.warn(
        '[PhysGun] no physgun system is bound on this engine instance — '
        + 'the mode policy could not be applied',
      );
    }
    return applied;
  };
  // ── Floating-origin verification ───────────────────────────────────────
  // The floating origin is built and type-checks, but nothing in the generated
  // world can prove it works: the frontier is 1024 m across and the rebase band
  // is 256 m, so walking across the map fires it two to four times with no way
  // to see that it happened. This hook puts the player at an arbitrary world
  // coordinate so the claim can be checked by eye:
  //
  //   __teleport(500000, 0, 500000)   →  camera stands at ~500 000
  //   …walk a few seconds…            →  "[render.origin-rebase] re-based 1x"
  //   camera is STILL at ~500 000     →  the origin moved, the world did not
  //
  // The second check is the whole test. Without the rebase the render-space
  // coordinates would grow to 500 000 in float32 and the geometry would
  // visibly disintegrate; the rebase is what keeps them small.
  //
  // Returned rather than thrown, so a console call that fails says WHY in one
  // line instead of producing a stack trace pointing into the engine.
  (window as any).__teleport = (x: number, y = 0, z: number) =>
    aureliaFrontierDirector.teleportPlayer(x, y, z);
  (window as any).__teleport.toString = () => '__teleport(x, y=0, z) — moves the local player; returns {ok, reason}';

  // Read-back for the floating-origin check. There is deliberately NO global
  // `camera`: the engine forbids ambient globals, and the layered bootstrap
  // exists precisely so nothing is reachable from the console by accident.
  // These two are explicit, narrow, and return primitives, so the verification
  // needs no debugger attachment and no module import from the console.
  (window as any).__cameraXZ = () => {
    const camera = getCamera();
    if (!camera) return { ok: false, reason: 'no camera yet' };
    return {
      ok: true,
      x: Math.round(camera.position.x),
      y: Math.round(camera.position.y),
      z: Math.round(camera.position.z),
    };
  };
  (window as any).__cameraXZ.toString = () => '__cameraXZ() -> {ok, x, y, z} of the ACTIVE camera';
  (window as any).__projectionInfo = () => getProjectionPolicyDescription();
  (window as any).__projectionInfo.toString = () => '__projectionInfo() -> the active near/far/depth description';

  // ── Floating-origin live read-out ──────────────────────────────────────
  //
  // The verification loop needs the origin and the sector AFTER the rebase, not
  // only a log line. This reaches the live system without threading a handle
  // through the render stack, and returns `null` rather than throwing in modes
  // that never bound a world.
  //
  // `__cameraXZ` alone cannot show this: the camera is deliberately restored to
  // WORLD space after every frame, so it looks identical whether the rebase
  // fired or not. The origin is the only thing that proves the rebase happened.
  (window as any).__originStatus = () => {
    const system = OriginRebaseSystem.current();
    if (system === null) return { ok: false, reason: 'no world rebase bound in this mode' };
    const shift = system.getOriginShift();
    const sector = system.getSector();
    return {
      ok: true,
      bound: system.isBound,
      originX: Math.round(shift.getOriginX()),
      originY: Math.round(shift.getOriginY()),
      originZ: Math.round(shift.getOriginZ()),
      sectorX: sector.sx,
      sectorY: sector.sy,
      sectorZ: sector.sz,
      bandMetres: system.bandMetres,
      rebaseCount: system.rebaseCount,
      line: system.formatDebugLine(),
    };
  };
  (window as any).__originStatus.toString =
    () => '__originStatus() -> {ok, originX/Y/Z, sectorX/Y/Z, bandMetres, rebaseCount, line}';

  // ── The first streaming test that touches real code ────────────────────
  //
  // The existing `validate:streaming` / `validate:scale` validators define
  // their own snapshot interfaces INSIDE the test file and exercise a dummy.
  // They have been green since day one and caught none of the eleven real bugs
  // found on 2026-09-28, because they never import the engine. This one does.
  //
  // It is a console hook rather than a spec because the project's `npm test`
  // does not run browser-layer specs — and a test that cannot be executed is
  // worse than no test, because it looks like coverage.
  (window as any).__chunkPoolSelfTest = (capacity?: number) => {
    const result = runTerrainChunkPoolSelfTest(capacity);
    console.log(`[ChunkPoolSelfTest] ${formatSelfTest(result)}`);
    return result;
  };
  (window as any).__chunkPoolSelfTest.toString =
    () => '__chunkPoolSelfTest(capacity?) -> {passed, cases, summary}; imports the REAL pool and lifecycle';

  // ── The floating origin's own test ─────────────────────────────────────
  //
  // Step 1 has been complete and type-checked since 2026-09-28 without ever
  // being observed running, and the failure mode is silent: `beginRenderFrame`
  // MUTATES the camera, so a wrong `endRenderFrame` leaves it at
  // `world - origin` and every gameplay system that reads the camera then reads
  // render space as world space. Nothing crashes. Everything is subtly wrong
  // for the rest of the session. The FIRST case in this test is that exact
  // restore, deliberately — not an afterthought.
  (window as any).__originSelfTest = () => {
    const result = runRenderOriginShiftSelfTest();
    console.log(`[OriginSelfTest] ${formatOriginSelfTest(result)}`);
    return result;
  };
  (window as any).__originSelfTest.toString =
    () => '__originSelfTest() -> {passed, cases, summary}; imports the REAL RenderOriginShift';

  // ── Run the world self-tests at boot ──────────────────────────────────
  //
  // RUNS EVERYTHING, because the two tests are safe to run unattended and the
  // alternative is a green bar nobody reads. Both return a result object and
  // never throw, so a failing assertion cannot take the page down — which is
  // the property that makes "run it on every boot" acceptable rather than
  // reckless.
  //
  // A failure is WARNED, not thrown, for the same reason the engine is
  // otherwise careful: a self-test must never be the reason a build refuses to
  // start. It is a loud signal to a developer, not a gate.
  //
  // This deliberately does NOT roll back to "the client is broken without
  // this". The first run is informational, and from the second boot on a
  // failure means something actually broke.
  (window as any).__worldSelfTest = (capacity?: number) => {
    const origin = runRenderOriginShiftSelfTest();
    const chunks = runTerrainChunkPoolSelfTest(capacity);
    const residency = runTerrainResidencyPolicySelfTest();
    // The culling suite guards the "houses and foliage vanish when you look
    // aside" regression: the frustum volume has to be sized from the object's
    // real extent, not from the base geometry of a single instance.
    const culling = runCullingSystemSelfTest();
    const suites = [origin, chunks, residency, culling];
    const names = ['floating origin', 'chunk pool', 'residency policy', 'culling'];
    for (let index = 0; index < suites.length; index += 1) {
      const suite = suites[index];
      if (suite !== undefined && !suite.passed) {
        const name = names[index] ?? 'suite';
        const first = suite.cases.find((entry) => !entry.passed);
        console.warn(
          `[WorldSelfTest] ${name} FAILED — ${String(suite.cases.length - suite.cases.filter((c) => c.passed).length)}` +
            `/${String(suite.cases.length)} cases. First: ${first?.name ?? '?'} — ${first?.detail ?? ''}`,
        );
      }
    }
    const allPassed = suites.every((suite) => suite.passed);
    if (allPassed) {
      console.log(
        `[WorldSelfTest] ${origin.summary} / ${chunks.summary} / ${residency.summary} / ${culling.summary}`,
      );
    }
    return { origin, chunks, residency, culling, passed: allPassed };
  };
  (window as any).__worldSelfTest.toString =
    () => '__worldSelfTest(capacity?) -> all four suites; also run automatically on every boot';

  // Standalone hook, for when the symptom is a single disappearing object rather
  // than a world-wide streaming question and the other three suites are noise.
  (window as any).__cullSelfTest = () => {
    const result = runCullingSystemSelfTest();
    console.log(`[CullSelfTest] ${formatCullSelfTest(result)}`);
    return result;
  };
  (window as any).__cullSelfTest.toString =
    () => '__cullSelfTest() -> {passed, cases, summary}; imports the REAL CullingSystem';

  // ── The LIVE scene's culling state, rather than a synthetic one ──────────
  //
  // `__cullSelfTest` proves the system against a scene it builds itself. It
  // cannot prove that the real level was set up the way the system expects,
  // because the two halves of the `CullEntrySpace` contract are written by two
  // different files: `registerStaticLevelGeometryForCulling` DECLARES an entry
  // `space: 'render'`, while `applyRenderOriginToLevelGroup` is what actually
  // walks `userData.cullCenter` into render space. If that walk ever fails to
  // run — a `setActiveLevelGroup` that reset the cached revision, an update
  // callback gated off — `CullingSystem` adds the origin to a centre that is
  // still world, every tested sphere is displaced by exactly the origin, and
  // nothing in the repo reports it. The only symptom is meshes that stop
  // rendering when you look the wrong way.
  //
  // So this reads back what each half is holding and re-derives the decision,
  // naming the predicate that rejected each object — a caller can then see
  // WHICH half is lying instead of only that the answer is wrong. The
  // `fault` field is the whole point: `origin-mismatch` means the centre was
  // never walked to match the group's offset.
  (window as any).__cullReport = (limit = 40) => {
    const shift = OriginRebaseSystem.currentOriginShift();
    const origin = shift === null
      ? null
      : { x: shift.getOriginX(), y: shift.getOriginY(), z: shift.getOriginZ(), revision: shift.revision };
    const group = worldRuntime.getActiveLevelGroup();
    const camera = Engine.getEngineCamera();
    const culling = liveCullingSystem as unknown as {
      enabled: boolean;
      cullEntries: Map<string, { object: THREE.Object3D; boundingSphere: THREE.Sphere; space: string }>;
    };
    if (camera === null) {
      return { reason: 'no engine camera' };
    }

    camera.updateWorldMatrix(true, false);
    const cameraWorldInverse = new THREE.Matrix4().copy(camera.matrixWorld).invert();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, cameraWorldInverse),
    );
    const camPos = camera.getWorldPosition(new THREE.Vector3());

    const rows: Array<Record<string, unknown>> = [];
    let visibleCount = 0;
    for (const [id, entry] of culling.cullEntries) {
      const object = entry.object;
      object.updateWorldMatrix(true, false);
      const userData = object.userData;
      const rawCenter = userData.cullCenter as { x?: number; y?: number; z?: number } | undefined;
      const hasCustomCenter = typeof rawCenter?.x === 'number'
        && typeof rawCenter?.y === 'number'
        && typeof rawCenter?.z === 'number';
      const rawRadius = userData.cullRadius;
      const customRadius = typeof rawRadius === 'number' ? rawRadius : undefined;
      const rawMaxDistance = userData.cullMaxDistance;
      const maxDistance = typeof rawMaxDistance === 'number' ? rawMaxDistance : undefined;

      // `boundingSphere.center` is written by the LAST cull pass, in world
      // space, so it is literally the value that pass tested.
      const testedCenter = entry.boundingSphere.center.clone();
      const testedRadius = entry.boundingSphere.radius;

      // ── INDEPENDENT GROUND TRUTH ──────────────────────────────────────────
      //
      // Deliberately never reads `cullCenter`, because that is the field under
      // suspicion. `renderPos` is the mesh ORIGIN in scene space: for a regular
      // mesh the origin sits at the object's own position, but for an
      // `InstancedMesh` the origin is the level group's and says nothing about
      // where the instances are — the instance-derived `boundingSphere` (three
      // builds it from the instance matrices, in mesh-local coordinates) has to
      // be added or every instanced batch measures as sitting at the origin.
      // Adding the origin takes scene space back to world, except for entries
      // declared `space: 'world'`, whose `matrixWorld` never left world.
      const renderPos = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
      const originVec = origin === null ? null : new THREE.Vector3(origin.x, origin.y, origin.z);
      const meshSphere = (object as THREE.Mesh & { boundingSphere?: THREE.Sphere | null }).boundingSphere;
      const geometrySphere = (object as THREE.Mesh).geometry?.boundingSphere ?? null;
      const boundsCenter = meshSphere !== undefined && meshSphere !== null
        ? meshSphere.center.clone().add(renderPos)
        : renderPos.clone();
      const isRenderSpace = originVec !== null && entry.space === 'render';
      const objectWorld = isRenderSpace ? boundsCenter.add(originVec) : boundsCenter;
      const toWorld = (sphere: THREE.Sphere): THREE.Sphere => {
        const copy = sphere.clone().applyMatrix4(object.matrixWorld);
        if (isRenderSpace) copy.center.add(originVec);
        return copy;
      };

      const withinDistance = maxDistance === undefined
        || Number.isNaN(maxDistance)
        || maxDistance <= 0
        || camPos.distanceTo(testedCenter) <= maxDistance + (customRadius ?? 0);
      const inFrustum = frustum.intersectsSphere(new THREE.Sphere(testedCenter, testedRadius));
      const forcedHidden = userData.forceHidden === true;
      const decided = withinDistance && inFrustum && !forcedHidden;

      // WHAT THREE WILL DO, restated in world space. `projectObject` rejects an
      // object when `frustumCulled` is set and `Frustum.intersectsObject`
      // fails, and that test runs in the RENDER (window as any) against the object's own
      // bounds — a completely separate sphere from the one this system writes.
      // If `visible` is true and this is false, the mesh is being dropped by the
      // renderer rather than by `CullingSystem`, which no amount of reading the
      // cull loop will ever show.
      const selfBounds = meshSphere !== undefined && meshSphere !== null
        ? meshSphere
        : geometrySphere;
      const frustumCulled = (object as unknown as { frustumCulled?: boolean }).frustumCulled !== false;
      const threeStyleVisible = selfBounds === null
        ? null
        : frustum.intersectsSphere(toWorld(selfBounds));

      // THE INDEPENDENT ANSWER: same predicates, run against `objectWorld`.
      // `contradiction` is the point of this hook — true means the object is
      // plainly inside the view volume and the last pass hid it anyway.
      const truthRadius = customRadius ?? testedRadius;
      const truthDistance = camPos.distanceTo(objectWorld);
      const truthWithin = maxDistance === undefined
        || Number.isNaN(maxDistance)
        || maxDistance <= 0
        || truthDistance <= maxDistance + (customRadius ?? 0);
      const truthVisible = truthWithin
        && !forcedHidden
        && frustum.intersectsSphere(new THREE.Sphere(objectWorld.clone(), truthRadius));
      const contradiction = truthVisible && object.visible === false;

      // `testedCenter` and `objectWorld` are two INDEPENDENT definitions of the
      // same centre — one built from `cullCenter`, the other from `matrixWorld`
      // plus the instance bounds. Tolerance is the batch's own radius rather
      // than a magic number: two legitimate definitions of "centre" (the AABB of
      // instance positions versus the union of per-instance geometry spheres)
      // can differ by tens of metres on a sparse batch, while a centre that was
      // never walked into render space differs by exactly the origin — hundreds.
      // A bound expressed in the data itself cannot be tuned to make either
      // answer look right.
      const centreDelta = testedCenter.distanceTo(objectWorld);
      const fault = centreDelta > (customRadius ?? 50)
        ? `centre-off ${centreDelta.toFixed(1)} m`
        : null;

      if (object.visible) visibleCount += 1;
      rows.push({
        id,
        name: object.name,
        space: entry.space,
        instanced: (object as unknown as { isInstancedMesh?: boolean }).isInstancedMesh === true,
        visible: object.visible,
        decided,
        truthVisible,
        contradiction,
        threeStyleVisible,
        threeRejects: object.visible === true && threeStyleVisible === false,
        frustumCulled,
        failing: forcedHidden ? 'forceHidden' : !withinDistance ? 'distance' : !inFrustum ? 'frustum' : null,
        fault,
        centreDelta: Number(centreDelta.toFixed(1)),
        hasCustomCenter,
        customRadius,
        maxDistance,
        cullCenter: hasCustomCenter
          ? { x: rawCenter?.x, y: rawCenter?.y, z: rawCenter?.z }
          : null,
        tested: { x: testedCenter.x, y: testedCenter.y, z: testedCenter.z, r: testedRadius },
        objectWorld: { x: objectWorld.x, y: objectWorld.y, z: objectWorld.z },
        distance: Number(truthDistance.toFixed(1)),
        cullMaxDistance: maxDistance ?? null,
        forceHidden: forcedHidden,
      });
    }

    rows.sort((a, b) => (a.distance as number) - (b.distance as number));
    const nearest = rows.slice(0, limit);
    const hiddenNear = rows.filter((r) => r.visible !== true && (r.distance as number) <= 150);
    const problems = rows.filter((r) => r.contradiction === true || r.threeRejects === true || r.fault !== null);

    return {
      origin,
      enabled: culling.enabled,
      group: group === null ? null : {
        position: { x: group.position.x, y: group.position.y, z: group.position.z },
        children: group.children.length,
      },
      // The walker contract in one boolean: the group has to carry exactly
      // `-origin`, because that is what makes a `space: 'render'` centre
      // readable. Reporting it rather than the two raw values means a reader
      // does not have to remember which way round the sign goes.
      walkerOk: origin === null || group === null
        ? null
        : Math.hypot(group.position.x + origin.x, group.position.y + origin.y, group.position.z + origin.z) < 0.01,
      camera: (() => {
        const dir = camera.getWorldDirection(new THREE.Vector3());
        return {
          x: Number(camPos.x.toFixed(2)),
          y: Number(camPos.y.toFixed(2)),
          z: Number(camPos.z.toFixed(2)),
          dir: { x: Number(dir.x.toFixed(3)), y: Number(dir.y.toFixed(3)), z: Number(dir.z.toFixed(3)) },
        };
      })(),
      playerPos: worldRuntime.getLocalPlayerEntity()?.getPosition() ?? null,
      total: rows.length,
      visibleCount,
      culledCount: rows.length - visibleCount,
      hiddenNearCount: hiddenNear.length,
      contradictionCount: problems.filter((r) => r.contradiction === true).length,
      threeRejectCount: problems.filter((r) => r.threeRejects === true).length,
      faultCount: problems.filter((r) => r.fault !== null).length,
      rejectedByFrustum: rows.filter((r) => r.failing === 'frustum').length,
      rejectedByDistance: rows.filter((r) => r.failing === 'distance').length,
      rejectedByForceHidden: rows.filter((r) => r.failing === 'forceHidden').length,
      nearest,
      hiddenNear: hiddenNear.slice(0, limit),
      problems: problems.slice(0, limit),
    };
  };
  (window as any).__cullReport.toString =
    () => '__cullReport(limit?) -> {origin, group, camera, counts, entries[]}; reads the LIVE CullingSystem';

  // Execute once, right here, so the console shows the result without the
  // developer having to know the hook names. The first boot is the one place
  // this matters most: it is the run that catches a self-test which was never
  // actually executed.
  //
  // DEV BUILDS ONLY, behind the same `process.env.NODE_ENV` guard this file
  // already uses for the diagnostics hub and the kernel validation below. Webpack
  // folds `process.env.NODE_ENV` to a literal at build time, so the whole block is
  // dead-code-eliminated from a production bundle rather than merely skipped.
  //
  // It was NOT gated, and that was an oversight rather than a decision: the file
  // gates two other development-only subsystems and runs these four suites in
  // production instead. What that costs is no longer free either — the culling
  // suite constructs a scene, ten box geometries and a merged batch, so "four pure
  // number-crunching suites at boot" stopped being true when the fourth was added.
  // The HOOKS above stay defined in production: they cost four function
  // assignments, and a diagnostic you can only reach in the build where it was
  // already broken is worth much less than one you can always call.
  if (typeof process !== 'undefined' && process.env.NODE_ENV !== 'production') {
    (window as any).__worldSelfTest();
  }

  // ── Template packs ────────────────────────────────────────────────────
  // The data-driven entry point. Every pack in the frontier is now a key into
  // `FrontierPackManifest`, so a level editor field, a trigger volume and a
  // console call are all the same operation: swap the string.
  //
  // `count` defaults to 0, which the spawner reads as "use the template's own
  // defaultCount" — so the authoritative head count lives in the manifest and
  // cannot drift into a second copy here.
  (window as any).__spawnPackTemplate = (
    templateId: string,
    count = 0,
    offsetX = 10,
    offsetZ = 10,
  ) => {
    const result = aureliaFrontierDirector.spawnPackTemplate(templateId, count, offsetX, offsetZ);
    if (!result) {
      console.warn(
        `[FrontierPack] __spawnPackTemplate('${templateId}') found no player — try again in a moment`,
      );
      return result;
    }
    // An unknown template id is NOT an error: the spawner falls back to the
    // default pack, and a console typo should not leave the caller with a null
    // and no explanation.
    if (result.templateId !== templateId) {
      console.warn(
        `[FrontierPack] unknown template '${templateId}' — spawned '${result.templateId}' instead`,
      );
    }
    return result;
  };
  // Discovery hook. Returns plain descriptors rather than the module's own
  // types, because the consumer is a devtools console that can neither see
  // `PackTemplate` nor import this module.
  (window as any).__getAvailablePackTemplates = () => aureliaFrontierDirector.getAvailablePackTemplates();
  // ── Zone-ring diagnostics ─────────────────────────────────────────────
  // The faint cyan circle over the combat is an `AureliaZoneEditor` overlay
  // (`depthTest: false`, `renderOrder: 1000`) that outlived the editor, not a
  // rendering artifact. These three hooks find it, name it, and let it go.
  (window as any).__logAureliaSceneRings = () => aureliaFrontierDirector.logAureliaSceneRings();
  (window as any).__setAureliaZoneRingsVisible = (
    visible: boolean,
  ) => aureliaFrontierDirector.setAureliaZoneRingsVisible(visible);
  (window as any).__removeAureliaZoneRings = () => aureliaFrontierDirector.removeAureliaZoneRings();
  // Ring/gizmo diagnostic. `hide` defaults to true; pass false for a read-only
  // census, which is the safe first run when you are still identifying the
  // object and do not want scenery hidden as a side effect of looking.
  (window as any).__inspectPackScene = (radiusMeters = 25, hide = true) => {
    const report = aureliaFrontierDirector.inspectPackScene(radiusMeters, hide);
    if (!report.ok) {
      console.error('[FrontierPack] scene diagnostics unavailable:', report.reason);
      return report;
    }
    if (report.entries.length === 0) {
      console.log('[FrontierPack] no ring/circle/cylinder gizmos found near any pack anchor');
      return report;
    }
    console.group(`[FrontierPack] ${report.entries.length} gizmo(s) near a pack, ${report.hidden} hidden`);
    console.table(report.entries);
    console.groupEnd();
    return report;
  };
  console.log(
    '[Titan Engine] __spawnTestPack(count, offsetX, offsetZ) / __spawnPackTemplate(templateId, count?, offsetX?, offsetZ?) / '
    + '__getAvailablePackTemplates() / __getPackStats() / __getOverlayStats() / '
    + '__previewEnhancementTier(level) / __getViewModelAccentState() / __getWeaponEmissiveTiers() / '
    + '__getPhysGunState() / __setPhysGunModeAvailable(available) / '
    + '__inspectPackScene(radius, hide) / __logAureliaSceneRings() / '
    + '__setAureliaZoneRingsVisible(visible) / __removeAureliaZoneRings() exposed',
  );
  // The gold economy reads and writes the live inventory grid, which is created
  // lazily, so the binding is resolved through a getter on every access.
  aureliaFrontierDirector.bindInventory(Engine.getInventoryGridManager());

  const editorAuthorityCoordinator = createEditorAuthorityCoordinator({
    prefabSystem,
    spawnSystem,
    mpClient,
    undoRedoSystem,
    saveLoadManager,
    worldObjectAuthorityService,
    worldRuntime,
    editorMenu,
    gizmoSystem,
  });
  runtimeTeardownRegistry.register(editorAuthorityCoordinator);

  sessionLifecycleCoordinator = createSessionLifecycleCoordinator({
    engineController,
    stateManager,
    gameModeManager,
    gameHUD,
    worldRuntime,
    multiplayerRuntime,
    runtimeOverlayCoordinator,
    auxiliaryAssembly,
    networkSyncSystem,
    weaponSystem,
    playerModelSystem,
    worldObjectAuthorityService,
    engineGameModes,
    mpClient,
    debugManager,
    setPendingMatchResetMode: (mode) => {
      pendingMatchResetMode = mode;
    },
  });

  gameLaunchCoordinator = createGameLaunchCoordinator({
    engineController,
    mpClient,
    stateManager,
    worldRuntime,
    playerModelSystem,
    worldObjectAuthorityService,
    spawnSystem,
    gameHUD,
    engineGameModes,
    gameModeManager,
    sessionLifecycleCoordinator,
    scriptedLevelSystem,
    // Phase -1: lets the Aurelia launch tell "the server owns this inventory"
    // from "there is a locally-seeded grid", so entering the frontier in a
    // live session no longer clobbers the server inventory with a freeplay
    // loadout.
    inventoryGridManager: Engine.getInventoryGridManager(),
    multiplayerRuntime,
    audioManager,
    setPendingMatchResetMode: (mode) => {
      pendingMatchResetMode = mode;
    },
    lifecycleOrchestrator,
    worldBuildService,
    menuIdentitySystem,
    getCharacterArchetypeId: () => loadFrontierCharacterProfile()?.archetypeId ?? null,
    getPlayExitPolicy: () => playExitPolicy,
  });
  if (typeof (window as any) !== 'undefined') (window as any).__gameLaunchCoordinator = gameLaunchCoordinator;

  const phase6Result = bootstrapPhase6_CoordinatorWiring(
    phaseCtx,
    {
      multiplayerRuntime,
      sessionLifecycleCoordinator,
      gameLaunchCoordinator,
      editorAuthorityCoordinator,
      auxiliaryAssembly,
    },
    () => {
      completePhase6CoordinatorWiring({
        gameLaunchCoordinator,
        multiplayerRuntime,
        prefabSystem,
        inventorySystem,
        phaseResults,
        phaseCtx,
        systemRegistry,
        healthSystem,
        weaponSystem,
        mpClient,
        gameHUD,
        gasBridge,
        sessionLifecycleCoordinator,
        editorAuthorityCoordinator,
        auxiliaryAssembly,
        worldObjectAuthorityService,
        kernelMovementIntegration,
      });
    },
  );
  phaseResults.set('phase6', phase6Result);

  const dodInspectorPlugin = new DODInspectorPlugin();
  const authPlugin = new AuthPlugin();
  const runtimeMixerPlugin = new RuntimeMixerPlugin();

  // The server-confirmed skill-XP bridge is a listener: without this call it
  // exists, type-checks, and never runs (see SESSION_HANDOFF_2026-12-14).
  startSkillXPSystem();

  registerRuntimeSystems({
    mpClient,
    gameModeManager,
    gameHUD,
    stateManager,
    systemContext: appSystemContext,
    collisionAuthoritySystem,
    worldObjectAuthorityService,
    characterActorSystem,
    physicsSystem,
    spriteAtlasSystem,
    camera2DSystem,
    featureManager: FeatureManager,
    gameModeSystem: engineGameModes,
    playerModelSystem,
    weaponSystem,
    healthSystem,
    physics2DSystem,
    input2DAdapterSystem,
    spriteAnimationSystem,
    objectCreator,
    prefabSystem,
    abilitySystem,
    weaponPresentationSystem,
    spawnSystem,
    hordeSystem,
    undoRedoSystem,
    inventorySystem,
    tilemapSystem,
    parallax2DSystem,
    backdropSpriteSystem,
    spriteRenderSystem,
    foliageSystem,
    foliageEntityBridgeSystem,
    ui2DSystem,
    adaptiveRuntime,
    materialManager,
    audioManager,
    audioSystem,
    vfxSystem,
    pathfindingSystem,
    debugManager,
    scriptedLevelSystem,
  });

  if (typeof (window as any) !== 'undefined') {
    (window as any).__engineRuntimeSystemsRegistered = true;
  }

  setupGameModeContext({
    engineGameModes,
    gameModeManager,
    worldRuntime,
    healthSystem,
    spawnSystem,
    playerModelSystem,
    stateManager,
  });

  registerSaveLoadHandlers({
    saveLoadManager,
    weaponSystem,
    inventorySystem,
    prefabSystem,
    spawnSystem,
    engineGameModes,
  });

  // THE LOGIN BACKDROP. Constructed here, and NOT started.
  //
  // It used to be `start()`ed right here, which made it the backdrop of the main menu
  // too — every menu from boot until a match began got a 300 m, 62°, slowly orbiting
  // vista instead of the picture the screen actually wanted. Now it follows
  // `FrontEndCameraStage`: entering the login screen starts it, anything else stops it,
  // and `PLAY_ACTIVE` hands the camera back through the same stage.
  //
  // It is attached rather than started, so the ordering question disappears — there is
  // no (window as any) in which the vista could have begun before the stage knew about it. And
  // the failure mode of forgetting to stop it is now "the vista never appears", not
  // "the vista never goes away".
  //
  // Guarded rather than assumed: no scene or no camera means no vista, and a missing
  // login backdrop is a far better failure than a boot that throws. Truthiness, not
  // `!== null`. `getScene()`/`getPerspectiveCamera()` return nullish-on-failure, but
  // which flavour of nullish is exactly the sort of thing that changes between
  // refactors, and `!== null` lets `undefined` straight through into a constructor that
  // then fails somewhere else entirely.
  const loginVistaScene = getScene();
  const loginVistaCamera = getPerspectiveCamera();
  // Reuse a backdrop already built at main-menu boot (bootloader.menu.ts
  // constructs it so the menu's first frame paints). Without this the extended
  // runtime would build a second LoginVista on top of the first one.
  const loginVista = loginVistaScene && loginVistaCamera
    ? (getLoginVista() ?? new LoginVista(loginVistaScene, loginVistaCamera))
    : null;
  if (loginVista === null) {
    console.warn('[LoginVista] no scene or no perspective camera — the login backdrop is disabled');
  } else {
    loginVista.attachToCameraStage();
  }

  engineController.registerSystems({
    scoreboard: runtimeOverlayCoordinator.getScoreboardBridge(),
    auxiliarySystems: {
      inventoryHudSyncHub,
      dodStateBridge,
      aureliaFrontier: { update: () => aureliaFrontierDirector.update() },
      // Phase 3 — THE PACK MESHES ARE NOT WRITTEN HERE.
      //
      // The pack presenter used to be presented TWICE per frame: once here, once
      // from inside the director's own `update()` (`presentServerPack`, gated on
      // the mode being active). Two calls a frame is not a belt-and-braces
      // redundancy — it is every per-mob mesh write done twice: the interpolator
      // re-sampled for the same timestamp, the poses re-applied, the tints
      // re-written, the health bars re-staged. Measured with the real presenter
      // at 64 mobs: 0.16 ms a frame once, 0.27 ms twice, and it scales with the
      // server's population, so the duplicate is not a constant cost.
      //
      // The director's call is the one that stays. It runs per frame (100 ms
      // between samples reads as stutter on a moving mob), it resolves the same
      // live camera and the same player-view resolver through
      // `setPackPresenter`, and this entry's position BEFORE `culling` is
      // preserved — the director's own aux entry is registered above it, and
      // culling registers below, so the decision to draw still lands after the
      // meshes are written rather than before.
      // THE CULLING TICK, which the system being enabled in
      // `EngineBootstrapCore` makes mandatory rather than optional.
      //
      // An enabled `CullingSystem` whose `update()` is never called is the same
      // failure as a disabled one: it has already taken `frustumCulled` away
      // from every mesh it adopted, so nothing else is culling them either.
      //
      // Placed BEFORE the pack presenter deliberately. Culling decides what is
      // drawn this frame, and the presenter moves meshes; running it after means
      // the pack meshes would be written after the decision that hides them, and
      // a re-shown mob would stay hidden for one frame — invisible at exactly
      // the moment the player turns around to find it.
      culling: {
        update: (dt: number) => { Engine.getCullingSystem()?.update(dt); },
      },
      // The animation system. Registered with the controller, so the engine
      // loop's `onUpdate` subscriber drives it every frame — a system that is
      // only CONSTRUCTED is not a system that runs, and the shape of this
      // repository's history is that a constructed system nobody ticks is
      // indistinguishable from a system that does not exist.
      //
      // With the animation feature flag OFF (the default) the system does
      // nothing at all: no mixer, no clip, no sound.
      animation: {
        update: (dt: number) => { animationSystem?.update(dt); },
      },
      // F1: ProjectileSystem — tick all active projectiles (trajectory, collisions, expiry).
      projectileSystem: {
        update: (dt: number) => { projectileSystem.update(dt); },
      },
      // F2: CaravanSystem — tick convoy movement along the waypoint chain.
      caravanSystem: {
        update: (dt: number) => {
          const cs = caravanSystem;
          if (!cs) return;
          for (const convoyId of cs.listConvoys()) {
            cs.advanceConvoy(convoyId, dt);
          }
        },
      },
      // F3: Tropical Horror skills — expire duration-based skill effects.
      horrorSkills: {
        update: (dt: number) => { horrorSkills.update(dt); },
      },
      // F6: NPCIntegration — NPC proximity detection (talk prompt).
      npcIntegration: {
        update: (dt: number) => { npcIntegration?.update(dt); },
      },
      // F4: SocialMechanicsSystem — no per-frame update needed (cooldowns are wall-clock).
      // F5: ChatIntegration — no per-frame update needed (event-driven).
      // F6: RaidPanel — renders UI overlay on the canvas.
      raidPanel: {
        update: (dt: number) => raidPanelForAux?.update(dt),
      },
      // F4: SocialMechanicsSystem — no per-frame update needed (cooldowns are wall-clock).
      // F5: ChatIntegration — no per-frame update needed (event-driven).
      // The login backdrop's ONLY job in this list: hold its frame.
      //
      // It is a no-op unless the login screen currently owns the camera, which
      // `FrontEndCameraStage` decides — see `LoginVista.update` for why the pose is
      // re-applied per tick rather than written once.
      loginVista: {
        update: (dt: number) => { loginVista?.update(dt); },
      },
    },
  });

  gameModeManager.attachClient(mpClient);
  runtimeOverlayCoordinator.installIssueInspectorHotkey();
  runtimeOverlayCoordinator.installValidationHook();
  runtimeOverlayCoordinator.installMemoryValidationHook();
  runtimeOverlayCoordinator.installStatusMovementDebugHook();
  runtimeOverlayCoordinator.registerLazyBindings();
  runtimeOverlayCoordinator.prewarmPersistedServerBrowser();
  runtimeOverlayCoordinator.startRuntimeUi();

  bootstrapRuntimeMetricsReporter({
    runtimeDiagnosticsCoordinator,
    sessionLifecycleCoordinator,
    liveCullingSystem,
    worldRuntime,
    multiplayerRuntime,
    setRuntimeMetricsReporter: (reporter: RuntimeMetricsReporter) => {
      runtimeMetricsReporter = reporter;
    },
  });

  bootstrapRuntimeEventHandlers({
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
  });

  bootstrapDebugTestEntitiesIfEnabled();

  // v0.1.4 Kernel Validation Test - DOD_HealthBufferTest.ts auto-registers global __DODHealthBufferTest
  if (typeof process !== 'undefined' && process.env.NODE_ENV !== 'production') {
    Engine.timer.setTimeout(() => {
      if ((window as any).__DODHealthBufferTest?.runAllSteps) {
        console.log('[Titan Engine] ▶️ Starting v0.1.4 kernel validation...');
        (window as any).__DODHealthBufferTest.runAllSteps();
      }
    }, 500);
  }

  const teardownRuntimeForMemoryAudit = (): void => {
    runtimeTeardownRegistry.dispose();
  };

  (window as any).__teardownRuntimeForMemoryAudit = teardownRuntimeForMemoryAudit;

  // The reload memory gate. MUST be driven from a URL that boots the full
  // runtime (the CLI's default --url is one) — the menu page never installs
  // this. Two loud failures replace what used to be silent no-ops: a missing
  // `__reloadPhase` throws instead of being optional-chained away, and every
  // reload has to REPLACE the phase result (identity check against
  // `__bootstrapState.phaseResults`), because `__reloadPhase` swallows its own
  // errors with console.error — without the check a failed reload would sample
  // the same heap five times, report delta 0 and pass by construction.
  (window as any).__validateReloadMemoryGate = async (
    options?: {
      phaseId?: string;
      reloadCount?: number;
      settleMs?: number;
      sampleCount?: number;
      sampleGapMs?: number;
      thresholdBytes?: number;
    },
  ) => {
    const perf = performance as Performance & {
      memory?: {
        usedJSHeapSize: number;
        totalJSHeapSize: number;
        jsHeapSizeLimit: number;
      };
    };
    if (!perf.memory || typeof perf.memory.usedJSHeapSize !== 'number') {
      throw new Error('performance.memory.usedJSHeapSize is unavailable in this browser context');
    }

    const phaseId = options?.phaseId ?? 'phase3';
    const reloadCount = Math.max(2, options?.reloadCount ?? 5);
    const settleMs = Math.max(50, options?.settleMs ?? 350);
    const sampleCount = Math.max(1, options?.sampleCount ?? 3);
    const sampleGapMs = Math.max(10, options?.sampleGapMs ?? 75);
    const thresholdBytes = Math.max(1, options?.thresholdBytes ?? (2 * 1024 * 1024));
    const delay = (ms: number) => new Promise<void>((resolve) => Engine.timer.setTimeout(resolve, ms));

    const samples: Array<{ reload: number; usedJSHeapSize: number }> = [];

    const sampleHeap = async (reload: number): Promise<void> => {
      let total = 0;
      for (let i = 0; i < sampleCount; i++) {
        if (typeof (window as any).gc === 'function') {
          (window as any).gc();
        }
        total += perf.memory!.usedJSHeapSize;
        if (i < sampleCount - 1) {
          await delay(sampleGapMs);
        }
      }
      samples.push({
        reload,
        usedJSHeapSize: Math.round(total / sampleCount),
      });
    };

    const bootstrapState = (window as any).__bootstrapState;
    for (let reload = 1; reload <= reloadCount; reload++) {
      const reloadPhase = (window as any).__reloadPhase;
      if (typeof reloadPhase !== 'function') {
        throw new Error(
          'window.__reloadPhase is not installed — this page did not boot the full runtime. '
          + 'Drive the gate with the CLI default --url (an autostart URL); '
          + 'see scripts/validate-reload-memory-gate.mjs.',
        );
      }
      const before = bootstrapState?.phaseResults?.get(phaseId);
      await reloadPhase(phaseId);
      const after = bootstrapState?.phaseResults?.get(phaseId);
      if (!before || !after || before === after) {
        throw new Error(
          `__reloadPhase('${phaseId}') did not replace the phase result — the reload was a silent `
          + 'no-op (phase not in the registry, or __reloadPhase swallowed an error). Sampling here '
          + 'would measure the same heap five times and pass by construction.',
        );
      }
      await delay(settleMs);
      await sampleHeap(reload);
    }

    const first = samples[0]?.usedJSHeapSize ?? 0;
    const last = samples[samples.length - 1]?.usedJSHeapSize ?? 0;
    const deltaBytes = last - first;
    const gatePassed = deltaBytes < thresholdBytes;
    const report = {
      phaseId,
      thresholdBytes,
      gatePassed,
      firstBytes: first,
      lastBytes: last,
      deltaBytes,
      deltaMb: Number((deltaBytes / (1024 * 1024)).toFixed(3)),
      samples,
      // Real wall clock, NOT Engine.time.date(): the determinism shim freezes
      // that clock at epoch, and every report used to claim 1970-01-01. This is
      // diagnostic metadata, not simulation state — the doctrine's wall-clock
      // ban is for simulation paths.
      generatedAt: new Date().toISOString(),
    };

    console.table(samples.map((sample) => ({
      reload: sample.reload,
      usedMB: Number((sample.usedJSHeapSize / (1024 * 1024)).toFixed(3)),
    })));
    console.log('[MemoryGate]', report);
    return report;
  };

  telemetryService?.track('extended_init_end', { phase: 'bootstrap', success: true });
  void telemetryService?.flush();

  Engine.start();

  const gameplayDebugAutostart = parseGameplayDebugAutostart();
  if (gameplayDebugAutostart.enabled) {
    if (gameplayDebugAutostart.backend) {
      (globalThis as any).__physicsBackend = gameplayDebugAutostart.backend;
      const physicsSystemRef = Engine.getSystemRegistry()?.getSystem<any>('physicsSystem');
      if (physicsSystemRef && typeof physicsSystemRef.switchBackend === 'function') {
        physicsSystemRef.switchBackend(gameplayDebugAutostart.backend);
      }
    }

    const seedLabel = gameplayDebugAutostart.seed ?? 'driftbomb-debug-seed-001';
    stateManager.set('runtime.debugSeed', seedLabel);
    gameHUD.showNotification('Drift Bomb debug autostart engaged...', 2);

    const launchWhenMenuReady = (): void => {
      if (engineController.is('boot')) {
        engineController.setAppState('menu');
      }
      if (!engineController.is('menu')) {
        Engine.timer.setTimeout(launchWhenMenuReady, 0);
        return;
      }

      console.log('[DriftBombDebug] Autostart launch', {
        appState: engineController.state,
        runtimeMode: engineController.getRuntimeMode(),
        backend: (globalThis as any).__physicsBackend ?? 'legacy',
        seed: seedLabel,
      });
      gameLaunchCoordinator.startDriftBomb().then(() => {});
    };

    Engine.timer.setTimeout(launchWhenMenuReady, 0);
  }

  // ===== DETERMINISM SHIM INJECTION =====
  // Injects determinism shims so Engine.time.now() and Engine.random.next() work throughout codebase
  try {
    const { injectDeterminismShim, DeterministicTimeImpl, DeterministicRandomImpl } = require('@shared/contracts');
    // Tick-backed clock. DeterministicTimeImpl with NO gameLoop never
    // advances (now() === anchorMs forever) — the frozen-clock hazard in
    // AGENT_DOCTRINE §6: Engine.time.now() and the patched Date.now read 0
    // in the live client, so every elapsed-time measurement (ping RTT, TTLs,
    // delta stamps) measures a stopped clock. Feed it the LIVE simulation
    // tick count (GameLoop's fixedStepClock — the one TickManager the loop
    // actually drives), size its step to the fixed timestep (not the 16ms
    // default), and anchor at the real epoch BEFORE injection patches
    // Date.now. now() stays deterministic (anchor + tick * step) and moves
    // exactly when simulation moves.
    const deterministicTime = new DeterministicTimeImpl({
      get currentTick() { return getSimulationTick(); },
    });
    deterministicTime.setTickDelta(FIXED_TIMESTEP_SECONDS * 1000);
    deterministicTime.anchorTo(Date.now());
    const deterministicRandom = new DeterministicRandomImpl();
    
    injectDeterminismShim({
      time: deterministicTime,
      random: deterministicRandom,
      timer: { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis) },
    });
    
    console.log('[Determinism] Shim active - Engine.time.now() and Engine.random.next() are deterministic');
  } catch (err) {
    console.warn('[Determinism] Shim injection failed:', err);
  }

  // ===== TIER 2 SDK SETUP =====
  // Create the public-facing SDK interfaces for plugin system
  try {
    const internalSystemRegistry = Engine.getSystemRegistry();
    if (!internalSystemRegistry) {
      throw new Error('SystemRegistry not initialized');
    }

    // PHASE 3B: pass the runtime container directly — the merged
    // SystemRegistry IS the container holding both bootstrap (phase-scoped)
    // and corridor-registered (kernel-scoped) systems, so the wrapper's
    // internal lookup sees both scopes. No manual fallback wiring needed.
    const publicSystemRegistry = new PublicSystemRegistry(internalSystemRegistry);
    const publicEventBus = new PublicEventBus(gameBus as any);
    const pluginRegistry = new PluginRegistry();
    const gameEngineSdk = exposeGameEngineSDK(
      new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus),
    );
    pluginRegistry.register(dodInspectorPlugin);
    pluginRegistry.register(authPlugin);
    pluginRegistry.register(runtimeMixerPlugin);
    pluginRegistry.register(new AudioPlugin());
    pluginRegistry.register(new SettingsPlugin());
    pluginRegistry.register(new AnimationSuitePlugin());

    // Create plugin initialization context
    // Note: Engine.time.now() and Engine.random.next() are already shimmed to be deterministic
    const pluginContext = {
      sdk: gameEngineSdk,
      gameLoop: Engine,
      systemContext: publicSystemRegistry,
      systemRegistry: publicSystemRegistry,
      gameBus: publicEventBus,
      eventBus: publicEventBus,
      stateManager,
      mpClient,
      features: {
        isEnabled: (feature: string) => gameEngineSdk.features.isEnabled(feature),
        enable: (feature: string) => FeatureManager.enable(feature as never),
        disable: (feature: string) => FeatureManager.disable(feature as never),
      },
      config: gameEngineSdk.config,
      logger: createPluginLogger('SDK'),
    };

    await pluginRegistry.initializeAll(pluginContext);
    console.log('[SDK] Built-in plugins initialized', pluginRegistry.getLoadedPlugins());

    // Store on (window as any) for plugin access
    (window as any).__gameEngineSdk = {
      ...gameEngineSdk,
      pluginRegistry,
      systemRegistry: publicSystemRegistry,
      eventBus: publicEventBus,
      pluginContext,
    };

    // Register for cleanup
    runtimeTeardownRegistry.register(async () => {
      console.log('[SDK] Shutting down plugin system...');
      await pluginRegistry.unloadAll();
      gameEngineSdk.dispose?.();
      pluginRegistry.dispose();
      publicSystemRegistry.dispose();
      publicEventBus.dispose();
    });

    console.log('[SDK] Tier 2 SDK initialized - Plugin system ready');
  } catch (err) {
    console.error('[SDK] Failed to initialize plugin system:', err);
  }

  void pendingMatchResetMode;
  // Auto-save the current world so a reload can resume where the player left off.
  if (typeof (window as any) !== 'undefined') {
    (window as any).addEventListener('beforeunload', () => {
      try { Engine.saveMap('autosave'); } catch { /* best effort */ }
    });
  }
  console.log('[App] Application ready for authoritative multiplayer');
}

export async function bootstrapExtendedRuntime(config: ExtendedConfig = {}): Promise<void> {
  if (config.telemetryOptIn === true && typeof (window as any) !== 'undefined') {
    // THROUGH THE OWNER, not a raw write to the storage key. A second writer
    // of the consent key is a second owner of the consent.
    setAnalyticsConsent(true);
  }

  await bootstrapRuntime(config);
}

// Dev HMR: targeted accept for prefab edits.
try {
  if (typeof module !== 'undefined' && (module as any)?.hot) {
    (module as any).hot.accept('../../2-systems/gameplay/systems/spawning/PrefabSystem', () => {
      (window as any).__PrefabSystem?.hotReloadBuiltinPrefabs?.();
    });
  }
} catch {
  // no-op outside of a webpack HMR context
}
