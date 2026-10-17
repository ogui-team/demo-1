import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { FoliageSystem } from '../../../2-systems/gameplay/systems/2d/FoliageSystem';
import type { FoliageEntityBridgeSystem } from '../../../2-systems/gameplay/systems/2d/FoliageEntityBridgeSystem';
import type { ObjectCreatorSystem } from '../../../2-systems/gameplay/game/ObjectCreatorSystem';
import type { AudioSystem } from '../../../2-systems/gameplay/systems/audio/AudioSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { VFXSystem } from '../../../2-systems/gameplay/systems/rendering/VFXSystem';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { PhysicsSystem } from '../../../2-systems/gameplay/systems/physics/PhysicsSystem';
import type { WeaponPresentationSystem } from '../../../2-systems/gameplay/game/WeaponPresentationSystem';
import type { HordeSystem } from '../../../2-systems/gameplay/systems/spawning/HordeSystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { GatherSystem } from '../../../2-systems/gameplay/systems/gather/GatherSystem';
import type { CastleRepairSystem } from '../../../2-systems/gameplay/systems/castle/CastleRepairSystem';
import type { SaveLoadManager } from '@engine/1-kernel/core/public-api';
import { orchestrateCorridorManifest } from '@engine/4-runtime/runtime/foundation/CorridorOrchestrator';
import { registerSystemMetadata } from '@engine/1-kernel/core/public-api';
import { getContextDeps } from './support';
import { getBoundFeelCoordinator } from './phase3-gameplay';

export interface RegisterSystemMetadataOptions {
  mpClient: MultiplayerClient;
  gameModeManager: GameModeManager;
  gameHUD: HUDSystem;
  stateManager: {
    get: (key: string) => unknown;
    set: (key: string, value: unknown) => void;
    update: (updates: Record<string, unknown>) => void;
  };
  systemContext: unknown; // SystemContext type
  collisionAuthoritySystem: CollisionAuthoritySystem;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  characterActorSystem: CharacterActorSystem;
  physicsSystem: PhysicsSystem;
  spriteAtlasSystem: unknown;
  camera2DSystem: unknown;
  featureManager: unknown;
  gameModeSystem: GameModeSystem;
  playerModelSystem: PlayerModelSystem;
  weaponSystem: WeaponSystem;
  healthSystem: HealthSystem;
  physics2DSystem: unknown;
  input2DAdapterSystem: unknown;
  spriteAnimationSystem: unknown;
  objectCreator: ObjectCreatorSystem;
  prefabSystem: PrefabSystem;
  abilitySystem: AbilitySystem;
  weaponPresentationSystem: WeaponPresentationSystem;
  spawnSystem: SpawnSystem;
  undoRedoSystem: unknown;
  inventorySystem: InventorySystem;
  tilemapSystem: unknown;
  foliageEntityBridgeSystem: FoliageEntityBridgeSystem;
  parallax2DSystem: unknown;
  spriteRenderSystem: unknown;
  foliageSystem: FoliageSystem;
  ui2DSystem: unknown;
  adaptiveRuntime: unknown;
  materialManager: unknown;
  audioManager: unknown;
  audioSystem: AudioSystem;
  vfxSystem: VFXSystem;
  pathfindingSystem: PathfindingSystem;
  debugManager: unknown;
  dodInspectorPlugin: unknown;
  authPlugin: unknown;
  runtimeMixerPlugin: unknown;
  scriptedLevelSystem: unknown | null;
  hordeSystem: HordeSystem;
  gatherSystem: GatherSystem;
  castleRepairSystem: CastleRepairSystem;
}

export interface RegisterGameModeContextOptions {
  engineGameModes: GameModeSystem;
}

export interface RegisterSaveLoadHandlersOptions {
  saveLoadManager: SaveLoadManager | null | undefined;
  weaponSystem: WeaponSystem;
  inventorySystem: InventorySystem;
  prefabSystem: PrefabSystem;
  spawnSystem: SpawnSystem;
  engineGameModes: GameModeSystem;
}

/**
 * Register all system metadata and corridor manifests for runtime systems
 */
export function registerRuntimeSystems(options: RegisterSystemMetadataOptions): void {
  const {
    mpClient,
    gameModeManager,
    stateManager,
    systemContext,
    collisionAuthoritySystem,
    worldObjectAuthorityService,
    characterActorSystem,
    physicsSystem,
    spriteAtlasSystem,
    camera2DSystem,
    featureManager,
    gameModeSystem,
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
    undoRedoSystem,
    inventorySystem,
    tilemapSystem,
    parallax2DSystem,
    spriteRenderSystem,
    foliageEntityBridgeSystem,
    foliageSystem,
    ui2DSystem,
    adaptiveRuntime,
    materialManager,
    audioManager,
    audioSystem,
    vfxSystem,
    pathfindingSystem,
    debugManager,
    dodInspectorPlugin,
    authPlugin,
    runtimeMixerPlugin,
    scriptedLevelSystem,
    hordeSystem,
    gatherSystem,
    castleRepairSystem,
} = options;

  // -- Combat-feel audio ducking --
  //
  // Bound HERE, rather than from the gameplay phase, because this is the first
  // place the real `AudioSystem` is in scope. The coordinator polls the provider
  // until it yields a port, so it does not matter whether Phase 3 has already run
  // by the time this executes — the binding completes whenever the audio engine
  // exists, in either order.
  //
  // Both members are checked because `FeelAudioPort` requires them. A backend
  // missing either does not satisfy the port, and would compile into a duck call
  // that quietly does nothing if the check were skipped.
  getBoundFeelCoordinator()?.setAudioProvider(() => {
    const backend = audioSystem?.getAudioBackend?.();
    if (!backend || !backend.duck || !backend.injectTransient) return null;
    return {
      duck: backend.duck.bind(backend),
      injectTransient: backend.injectTransient.bind(backend),
    };
  });

  // Primary system registration (collision authority, characters, physics, etc.)
  orchestrateCorridorManifest({
    manifest: [
      {
        id: 'collisionAuthoritySystem',
        system: collisionAuthoritySystem,
        metadata: { displayName: 'Collision Authority System', category: 'Networking', order: 4 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'worldObjectAuthorityService',
        system: worldObjectAuthorityService,
        metadata: { displayName: 'World Object Authority Service', category: 'Networking', order: 4 },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'characterActorSystem',
        system: characterActorSystem,
        metadata: { displayName: 'Character Actor System', category: 'Gameplay', order: 9 },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'multiplayerClient',
        system: mpClient,
        metadata: {
          displayName: 'Multiplayer Client',
          category: 'Networking',
          order: 5,
          properties: [
            {
              key: 'disconnect',
              label: 'Disconnect Socket',
              type: 'action',
              description: 'Force-close the live multiplayer connection and return to the browser.',
              action: (system) => { (system as MultiplayerClient).disconnect(); },
            },
          ],
        },
        capabilities: { exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'physicsSystem',
        system: physicsSystem,
        metadata: { displayName: 'Physics System', category: 'Simulation', order: 10 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'spriteAtlasSystem',
        system: spriteAtlasSystem,
        metadata: { displayName: 'Sprite Atlas System', category: 'Rendering', order: 11 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'camera2DSystem',
        system: camera2DSystem,
        metadata: { displayName: '2D Camera System', category: 'Rendering', order: 12 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'featureManager',
        system: featureManager,
        metadata: { displayName: 'Feature Manager', category: 'Core', order: 13 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'gameModeManager',
        system: gameModeManager,
        metadata: {
          displayName: 'Game Mode Manager',
          category: 'Gameplay',
          order: 10,
          getState: (system) => {
            const manager = system as GameModeManager;
            const round = manager.getRound();
            return {
              lifecycleState: manager.getLifecycleState(),
              playerCount: manager.getPlayers().length,
              roundStatus: round.status,
              roundNumber: round.roundNumber,
              roundWinner: round.winnerId ?? null,
            };
          },
        },
        capabilities: { usesEventBus: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'healthSystem',
        system: healthSystem,
        metadata: { displayName: 'Health System', category: 'Gameplay', order: 20 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'physics2DSystem',
        system: physics2DSystem,
        metadata: { displayName: 'Physics 2D System', category: 'Gameplay', order: 21 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'input2DAdapterSystem',
        system: input2DAdapterSystem,
        metadata: { displayName: 'Input 2D Adapter System', category: 'Gameplay', order: 22 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'spriteAnimationSystem',
        system: spriteAnimationSystem,
        metadata: { displayName: 'Sprite Animation System', category: 'Gameplay', order: 23 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'objectCreatorSystem',
        system: objectCreator,
        metadata: {
          displayName: 'Object Creator System',
          category: 'Gameplay',
          order: 24,
          getState: (system) => {
            const debugState = (system as ObjectCreatorSystem).getDebugState();
            const metrics = (debugState.metrics ?? {}) as Record<string, unknown>;
            return {
              objectCount: metrics.objectCount,
              prefabCount: metrics.prefabCount,
            };
          },
        },
        capabilities: { usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'playerModelSystem',
        system: playerModelSystem,
        metadata: {
          displayName: 'Player Model System',
          category: 'Gameplay',
          order: 25,
          getState: (system) => ({
            playerCount: (system as PlayerModelSystem).getPlayerCount(),
            playerIds: (system as PlayerModelSystem).getPlayerIds().slice(0, 8),
          }),
        },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'weaponSystem',
        system: weaponSystem,
        metadata: {
          displayName: 'Weapon System',
          category: 'Gameplay',
          order: 30,
          // Weapon telemetry as READABLE PARAMETERS.
          //
          // The entry already carried `exposesDebug: true` but no `properties`
          // and no `getState`, so the F3 inspector rendered this row as a bare
          // status line: nothing told you what the player was holding, whether
          // a cooldown was running, or whether anything was in flight. The
          // data was already there — `getDiagnostics()` and `getEquippedState()`
          // were being called by nobody at render time.
          //
          // `readonly` rows, deliberately: this is telemetry to READ, and the
          // alternative (`getState`) would put the same numbers in a second
          // grid — two owners for one mapping is the shape
          // `duplicate-mapping-ownership` exists to catch.
          properties: [
            {
              key: 'status',
              label: 'Status',
              type: 'readonly',
              description: 'Weapon system readiness.',
              get: (system) => (system as WeaponSystem).getDebugState().status,
            },
            {
              key: 'trackedPlayers',
              label: 'Tracked players',
              type: 'readonly',
              description: 'Players with weapon state. 0 means nothing has been granted.',
              get: (system) => (system as WeaponSystem).getDiagnostics().trackedPlayers,
            },
            {
              key: 'equippedPlayers',
              label: 'Equipped players',
              type: 'readonly',
              description: 'Players actually holding a weapon right now.',
              get: (system) => (system as WeaponSystem).getDiagnostics().equippedPlayers,
            },
            {
              key: 'registeredWeapons',
              label: 'Registered weapon defs',
              type: 'readonly',
              description: 'Weapon definitions loaded from the item tables.',
              get: (system) => (system as WeaponSystem).getDiagnostics().registeredWeapons,
            },
            {
              key: 'cooldownWeapons',
              label: 'Weapons on cooldown',
              type: 'readonly',
              description: 'Weapons whose fire cooldown is still running. Non-zero while the player is shooting.',
              get: (system) => (system as WeaponSystem).getDiagnostics().coolingWeapons,
            },
            {
              key: 'reloadingWeapons',
              label: 'Weapons reloading',
              type: 'readonly',
              description: 'Weapons mid-reload. A reload that never clears reads here first.',
              get: (system) => (system as WeaponSystem).getDiagnostics().reloadingWeapons,
            },
            {
              key: 'burstingWeapons',
              label: 'Weapons bursting',
              type: 'readonly',
              description: 'Weapons firing a burst that has not finished.',
              get: (system) => (system as WeaponSystem).getDiagnostics().burstingWeapons,
            },
            {
              key: 'activeProjectiles',
              label: 'Active projectiles',
              type: 'readonly',
              description: 'Projectiles currently in flight — the only live "targets" this system has, because it is hitscan plus projectiles and holds no target list.',
              get: (system) => (system as WeaponSystem).getDiagnostics().activeProjectiles,
            },
            {
              key: 'heldWeapon',
              label: 'Held weapon (first player)',
              type: 'readonly',
              description: 'What the first tracked player is holding, and its magazine.',
              get: (system) => {
                const weapons = system as WeaponSystem;
                const first = weapons.getDiagnostics().players[0];
                if (!first) return 'no tracked players';
                const state = weapons.getEquippedState(first.playerId);
                if (!state) return 'nothing equipped';
                return `${state.itemDefId} — ${state.currentAmmo} / ${state.reserveAmmo}`;
              },
            },
            {
              key: 'fireCooldown',
              label: 'Fire cooldown (first player)',
              type: 'readonly',
              description: 'Remaining seconds before the next shot. 0 while the weapon is ready.',
              get: (system) => {
                const weapons = system as WeaponSystem;
                const first = weapons.getDiagnostics().players[0];
                if (!first) return 'no tracked players';
                const state = weapons.getEquippedState(first.playerId);
                if (!state) return 'nothing equipped';
                return `${Math.max(0, state.fireCooldown).toFixed(2)} s`;
              },
            },
          ],
        },
        capabilities: { usesEventBus: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'undoRedoSystem',
        system: undoRedoSystem,
        metadata: { displayName: 'Undo / Redo System', category: 'Editor', order: 31 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'abilitySystem',
        system: abilitySystem,
        metadata: {
          displayName: 'Ability System',
          category: 'Gameplay',
          order: 32,
          getState: (system) => {
            const debugState = (system as AbilitySystem).getDebugState();
            const metrics = (debugState.metrics ?? {}) as Record<string, unknown>;
            return {
              cooldowns: metrics.cooldownCount,
              projectiles: metrics.projectileCount,
              aoeZones: metrics.aoeZoneCount,
            };
          },
        },
        capabilities: { usesEventBus: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'pathfindingSystem',
        system: pathfindingSystem,
        metadata: { displayName: 'Pathfinding System', category: 'Gameplay', order: 33 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      // NO corridor-manifest entry for frontierCrowdSystem / frontierPackSystem.
      //
      // They are already registered by the phase 3 loop in
      // `bootstrapClientRuntime`, which calls `Engine.registerRuntimeSystem` for
      // every entry of `createdSystems`. Adding them here as well gave one
      // object two registry ids in two different registries — the admin panel
      // would have listed the crowd system twice, and the two entries could
      // disagree about debug state.
      //
      // This manifest is for systems the phase loops do NOT register. The
      // frontier pack AI is reachable for inspection through
      // `aureliaFrontierDirector.getPackStats()`.
      {
        id: 'prefabSystem',
        system: prefabSystem,
        metadata: {
          displayName: 'Prefab System',
          category: 'Gameplay',
          order: 35,
          getState: (system) => {
            const prefab = system as PrefabSystem;
            const debugState = typeof prefab.getDebugState === 'function' ? prefab.getDebugState() : {};
            const metrics = ((debugState as Record<string, unknown>).metrics ?? {}) as Record<string, unknown>;
            return {
              prefabCount: prefab.listPrefabs().length,
              liveInstances: typeof metrics.liveInstances === 'number' ? metrics.liveInstances : undefined,
            };
          },
        },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'tilemapSystem',
        system: tilemapSystem,
        metadata: { displayName: 'Tilemap System', category: 'World', order: 37 },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: true },
      },
      {
        id: 'spriteRenderSystem',
        system: spriteRenderSystem,
        metadata: { displayName: 'Sprite Render System', category: 'Rendering', order: 38 },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'foliageEntityBridgeSystem',
        system: foliageEntityBridgeSystem,
        metadata: { displayName: 'Foliage Entity Bridge', category: 'Rendering', order: 38.5 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'foliageSystem',
        system: foliageSystem,
        metadata: { displayName: 'Foliage System', category: 'Rendering', order: 39 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'parallax2DSystem',
        system: parallax2DSystem,
        metadata: { displayName: 'Parallax 2D System', category: 'Rendering', order: 39 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'ui2DSystem',
        system: ui2DSystem,
        metadata: { displayName: 'UI 2D System', category: 'UI', order: 40 },
        capabilities: { usesEventBus: true, usesReplication: true, exposesDebug: true, usesNetworkFacade: true, deterministic: false },
      },
      {
        id: 'adaptiveRuntime',
        system: adaptiveRuntime,
        metadata: { displayName: 'Adaptive Runtime Layer', category: 'Gameplay', order: 40 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: true },
      },
      {
        id: 'materialManager',
        system: materialManager,
        metadata: { displayName: 'Material Manager', category: 'Rendering', order: 14 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'vfxSystem',
        system: vfxSystem,
        metadata: { displayName: 'VFX System', category: 'Rendering', order: 15 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'gameAudioManager',
        system: audioManager,
        metadata: { displayName: 'Audio Manager', category: 'Audio', order: 16 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'audioSystem',
        system: audioSystem,
        metadata: { displayName: 'Audio System', category: 'Audio', order: 17 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      ...(scriptedLevelSystem
        ? [{
            id: 'scriptedLevelSystem',
            system: scriptedLevelSystem,
            metadata: { displayName: 'Scripted Level System', category: 'Gameplay', order: 34 },
            capabilities: { exposesDebug: true, deterministic: false },
          }]
        : []),
      {
        id: 'spawnSystem',
        system: spawnSystem,
        metadata: { displayName: 'Spawn System', category: 'Gameplay', order: 35 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'hordeSystem',
        system: hordeSystem,
        metadata: { displayName: 'Horde System', category: 'Gameplay', order: 36 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'gatherSystem',
        system: gatherSystem,
        metadata: { displayName: 'Gather System', category: 'Gameplay', order: 37 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'castleRepairSystem',
        system: castleRepairSystem,
        metadata: { displayName: 'Castle Repair System', category: 'Gameplay', order: 38 },
        capabilities: { exposesDebug: true, deterministic: true },
      },
      {
        id: 'weaponPresentationSystem',
        system: weaponPresentationSystem,
        metadata: {
          displayName: 'Weapon Presentation System',
          category: 'Rendering',
          order: 38,
          // Readable telemetry for the viewmodel layer. "The gun is invisible"
          // is the report that comes in; these rows answer it — `viewModelVisible`
          // and `viewModelLayerOccupied` disagree in exactly the state where the
          // weapon is on screen and transparent geometry paints over it.
          properties: [
            {
              key: 'viewModelVisible',
              label: 'Viewmodel visible',
              type: 'readonly',
              description: 'Whether the first-person weapon root is visible.',
              get: (system) => Boolean((system as WeaponPresentationSystem).getDiagnostics().viewModelVisible),
            },
            {
              key: 'viewModelLayerOccupied',
              label: 'Viewmodel layer occupied',
              type: 'readonly',
              description: 'Whether anything is actually drawn on the viewmodel layer.',
              get: (system) => Boolean((system as WeaponPresentationSystem).getDiagnostics().viewModelLayerOccupied),
            },
            {
              key: 'tracers',
              label: 'Live tracers',
              type: 'readonly',
              description: 'Tracers in flight, plus what the pool has free.',
              get: (system) => {
                const diagnostics = (system as WeaponPresentationSystem).getDiagnostics();
                return `${diagnostics.tracers} live (pool ${diagnostics.tracerPoolActive}/${diagnostics.tracerPoolTotal})`;
              },
            },
          ],
        },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'debugManager',
        system: debugManager,
        metadata: { displayName: 'Debug Manager', category: 'Debug', order: 2 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'dodInspectorPlugin',
        system: dodInspectorPlugin,
        metadata: { displayName: 'DOD Inspector Plugin', category: 'Debug', order: 3 },
        capabilities: { exposesDebug: true, deterministic: false },
      },
      {
        id: 'runtimeMixerPlugin',
        system: runtimeMixerPlugin,
        metadata: { displayName: 'Runtime Mixer Plugin', category: 'Debug', order: 5 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: false },
      },
      {
        id: 'authPlugin',
        system: authPlugin,
        metadata: { displayName: 'Auth Plugin', category: 'Core', order: 6 },
        capabilities: { usesEventBus: true, exposesDebug: true, deterministic: false },
      },
    ],
    contextDeps: getContextDeps(mpClient),
    systemContext: systemContext as any,
    strictDependencies: true,
  });

  // Secondary system registration (inventory and HUD)
  registerSecondarySystemsForCorridor(
    { inventorySystem },
    { mpClient, stateManager, systemContext }
  );

  // Register multiplayer client metadata
  registerSystemMetadata('multiplayerClient', {
    getState: (system: any) => ({
      connected: (system as MultiplayerClient).connected,
      ...(system as MultiplayerClient).getDebugStats(),
      protocol: (system as MultiplayerClient).getProtocolDiagnostics(),
    }),
  });
}

/**
 * Register secondary systems (inventory, HUD) in the corridor
 */
function registerSecondarySystemsForCorridor(
  systems: { inventorySystem: InventorySystem },
  options: { mpClient: MultiplayerClient; stateManager: any; systemContext: any }
): void {
  orchestrateCorridorManifest({
    manifest: [
      {
        id: 'inventorySystem',
        system: systems.inventorySystem,
        metadata: { displayName: 'Inventory System', category: 'Gameplay', order: 36 },
        capabilities: { usesReplication: true, exposesDebug: true, deterministic: false },
      },
    ],
    contextDeps: getContextDeps(options.mpClient),
    systemContext: options.systemContext,
    strictDependencies: true,
  });
}



/**
 * Register save/load handlers for various game systems
 */
export function registerSaveLoadHandlers(options: RegisterSaveLoadHandlersOptions): void {
  const { saveLoadManager, weaponSystem, inventorySystem, prefabSystem, spawnSystem, engineGameModes } = options;

  saveLoadManager?.registerSystemDataHandler('weapons', () => weaponSystem.exportState(), (data) => weaponSystem.importState(data as never));
  saveLoadManager?.registerSystemDataHandler('inventories', () => inventorySystem.exportState(), (data) => inventorySystem.importState(data as never));
  saveLoadManager?.registerSystemDataHandler('prefabs', () => prefabSystem.exportState(), (data) => prefabSystem.importState(data as never));
  saveLoadManager?.registerSystemDataHandler('spawns', () => spawnSystem.exportState(), (data) => spawnSystem.importState(data as never));
  saveLoadManager?.registerSystemDataHandler('gameModes', () => engineGameModes.captureSnapshot(), (data) => {
    if (data) engineGameModes.restoreSnapshot(data as never);
  });
}
