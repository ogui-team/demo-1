import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { FeatureManager } from '@engine/1-kernel/core/public-api';
import { type GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import { type GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import { GameLaunchCoordinator, type PlayExitPolicy } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import { type PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import { type ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import { type SessionLifecycleCoordinator } from '../../../2-systems/gameplay/game/SessionLifecycleCoordinator';
import { type WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import { setRuntimePlayerIdInState } from './hydrateStateManager';
import { type MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import { type HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import { type GameAudioManager } from '../../../2-systems/gameplay/systems/audio/GameAudioManager';
import { type SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import { type ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import { type MultiplayerRuntimeCoordinator } from '../coordinators/MultiplayerRuntimeCoordinator';
import { type StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import { type LifecycleOrchestrator } from '../../debug/LifecycleOrchestrator';
import { type WorldBuildService } from '../WorldBuildService';
import { AureliaCharacterSelect } from '../../ui/AureliaCharacterSelect';
import { type MenuIdentitySystem } from '../../ui/MenuIdentitySystem';
import {
  FRONTIER_ARCHETYPES,
  sanitizeFrontierArchetypeId,
  type FrontierArchetypeId,
} from '@shared/contracts';

interface CreateGameLaunchCoordinatorOptions {
  engineController: NonNullable<ReturnType<typeof Engine.getEngineController>>;
  mpClient: MultiplayerClient;
  stateManager: StateManager;
  worldRuntime: ClientWorldRuntimeCoordinator;
  playerModelSystem: PlayerModelSystem;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  spawnSystem: SpawnSystem;
  gameHUD: HUDSystem;
  engineGameModes: GameModeSystem;
  gameModeManager: GameModeManager;
  sessionLifecycleCoordinator: SessionLifecycleCoordinator;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  /**
   * Used only for the offline-vs-server inventory decision. Optional because
   * the grid manager is created during bootstrap and a minimal harness may not
   * have one; the launch degrades to "no server source", which is the safe
   * direction — it logs and does not seed.
   */
  inventoryGridManager?: {
    hasServerInventorySource(): boolean;
  } | null;
  multiplayerRuntime: MultiplayerRuntimeCoordinator;
  audioManager: GameAudioManager;
  setPendingMatchResetMode: (mode: 'soft' | 'full') => void;
  lifecycleOrchestrator: LifecycleOrchestrator;
  worldBuildService: WorldBuildService | null;
  /** Live avatar preview reused by the character gate. */
  menuIdentitySystem: MenuIdentitySystem | null;
  /**
   * The class in the persisted character sheet, or null when the player has
   * never created one. The bootstrap wires this to
   * `loadFrontierCharacterProfile()`, the same source `applyProfileToSpawnLoadout`
   * reads, so the inventory kit and the resolved weapon/stat kit cannot name
   * different classes. The gate's in-memory selection remains a fallback for the
   * no-sheet case.
   */
  getCharacterArchetypeId: () => FrontierArchetypeId | null;
  /** Defaults to strict PIE rollback; use 'keep' only for an explicit editor action. */
  getPlayExitPolicy?: () => PlayExitPolicy;
}

export function createGameLaunchCoordinator(options: CreateGameLaunchCoordinatorOptions): GameLaunchCoordinator {
  // The class the player picked in the character sheet, as the FRONTIER class
  // it corresponds to. The sheet speaks the presented (tropical-horror) class
  // names — Obsidian Ravager, Tattered Shaman, Jungle Stalker — and the kit
  // table speaks the frontier ones — Vanguard, Ranger, Arcanist. They are the
  // same three classes under two names; the bridge lives in shared-contracts
  // so the server can ask the same question.
  let selectedArchetypeId: FrontierArchetypeId = 'vanguard';
  return new GameLaunchCoordinator({
    getAvailableScriptedLevels: () => options.scriptedLevelSystem?.listLevels() ?? [],
    getCurrentPlayerId: () => options.mpClient.playerId || null,
    getWorldSeed: () => options.mpClient.worldSeed,
    setActiveMapCollisionLayout: (mapId, sessionId) => {
      options.worldRuntime.setActiveMapCollisionLayout(mapId, sessionId);
    },
    setPendingMatchResetMode: (mode) => {
      options.setPendingMatchResetMode(mode);
    },
    configureFeatures: (config) => {
      FeatureManager.configure(config);
    },
    enableMultiplayerFeature: () => {
      FeatureManager.enable('multiplayer');
    },
    stopMusic: () => {
      options.audioManager.stopMusic();
    },
    playMusic: (trackId, volume) => {
      // Register-then-play, exactly as the server AUDIO_EVENT handler does:
      // `playMusic` silently no-ops for an unregistered id, so skipping the
      // register half would make the hub launch's music request a dead call
      // whenever the server's own swap never landed (offline entry).
      options.audioManager.registerSynthesizedTrack(trackId, volume);
      options.audioManager.playMusic(trackId, volume);
    },
    isInGame: () => options.engineController.is('in_game'),
    isMultiplayerConnected: () => options.mpClient.connected,
    disconnectMultiplayerSession: () => {
      options.mpClient.disconnect();
    },
    transitionState: (state, reason) => {
      options.multiplayerRuntime.transitionEngineState(state, reason);
    },
    hardResetRuntimeState: (reason, resetOptions) => {
      options.worldRuntime.hardResetRuntimeState(reason, resetOptions);
    },
    resetGameplayWorld: () => {
      options.worldRuntime.resetGameplayWorld();
    },
    clearPlayerModels: () => {
      options.playerModelSystem.clearAll();
    },
    clearWorldObjects: () => {
      options.worldObjectAuthorityService.clear();
    },
    buildScriptedLevel: (levelId) => options.scriptedLevelSystem?.buildLevel(levelId) ?? null,
    buildHordeArena: (sessionId) => options.worldRuntime.buildHordeArena(sessionId),
    buildFlatTestMap: (mapId) => options.worldRuntime.buildFlatTestMap(mapId),
    buildMatchLevel: (sessionId, mapId) => options.worldRuntime.buildMatchLevel(sessionId, mapId),
    buildAureliaFrontierAsync: (
      sessionId: string,
      worldSeed?: number,
      reportBuildProgress?: (label: string, progress: number) => Promise<void> | void,
    ) => options.worldRuntime.buildAureliaFrontierAsync(sessionId, worldSeed, reportBuildProgress),
    buildPersistentHub: (
      sessionId: string,
      reportBuildProgress?: (label: string, progress: number) => Promise<void> | void,
    ) => options.worldRuntime.buildPersistentHub(sessionId, reportBuildProgress),
    connectToPersistentHub: async ({ playerName }) => {
      // The hub connects to the shared frontier as a persistent room. Resolve
      // the WebSocket/HTTP URLs from the multiplayer runtime rather than
      // passing empty strings — otherwise playOnline() would try to connect
      // to nothing and the player stays on the offline `local_freeplay_player`
      // id instead of a real multiplayer identity.
      //
      // `preserveActiveWorld` is not optional here. Both callers
      // (`startAureliaFrontier` → `finishAureliaFrontierLaunch`, and
      // `startAureliaHub`) connect AFTER their world has been built and
      // mounted, and `prepareMultiplayerLobby` hard-resets the runtime on the
      // way in. That reset ran `clearActiveLevel`, which removed the level
      // group from the scene (measured: 10,611 children gone) together with
      // the spawn resolver and terrain sampler, so the player stood in the
      // skybox with a live HUD. This seam therefore always tells the
      // coordinator the world is live; the menu paths (`playOnline` /
      // `joinLobby`) keep the reset they need, because there no world exists.
      await options.multiplayerRuntime.playOnline({
        playerName: playerName ?? options.mpClient.playerId ?? 'player',
        wsUrl: options.multiplayerRuntime.getServerWsUrl(),
        httpUrl: options.multiplayerRuntime.getServerHttpUrl(),
        backendFingerprint: `${options.multiplayerRuntime.getServerHttpUrl()}|${options.multiplayerRuntime.getServerWsUrl()}`,
        preserveActiveWorld: true,
      });
    },
    openCharacterSelect: async (settings) => {
      // A fresh instance per open: the gate is a one-shot promise, so reusing a
      // settled instance would resolve immediately with no screen shown.
      const select = new AureliaCharacterSelect(
        {
          get: (path) => options.stateManager.get(path),
          set: (path, value) => options.stateManager.set(path, value),
        },
        options.menuIdentitySystem,
      );
      const selection = await select.open(settings);
      if (selection) {
        // THE CLASS IS THE FRONTIER ARCHETYPE. The gate's selection carries the class
        // id itself, so there is nothing left to convert - the bridge that used to sit
        // here turned a PRESENTED id into a class, and it is the wrong way round now.
        //
        // A class the game cannot map must NOT become some other class. An id the
        // validator rejects leaves the previous choice in place - a player keeps the
        // class they had rather than silently becoming a different one.
        selectedArchetypeId = sanitizeFrontierArchetypeId(selection.archetypeId) ?? selectedArchetypeId;
      }
      return selection ? { archetypeId: selection.archetypeId } : null;
    },
    setActiveLevelGroup: (group) => {
      options.worldRuntime.setActiveLevelGroup(group);
    },
    registerStaticLevelGeometryForCulling: (group) => {
      options.worldRuntime.registerStaticLevelGeometryForCulling(group);
    },
    registerScriptedSpawnPoints: (levelId) => options.worldRuntime.registerScriptedSpawnPoints(levelId),
    registerArenaSpawnPoints: (kind, groundHeightAt) => options.worldRuntime.registerArenaSpawnPoints(kind, groundHeightAt),
    // Lets the launch read back the ground height for the level that was JUST
    // built, which is the only way the spawn ring can be placed on terrain
    // rather than on a hard-coded Y. Returning null when no sampler is
    // installed is the normal case for the flat arenas.
    getTerrainHeightSampler: () => options.worldRuntime.getTerrainHeightSampler(),
    findFreeplaySpawnPosition: () => options.spawnSystem.findSpawnPosition({ tag: 'player', clearance: 2 }),
    // Spawns must land on grid-walkable footing. The nav grid is the single
    // authority on "may the player stand here", and it already encodes the
    // ocean, thicket, and level-barrier exclusions. Without this the launch
    // could hand back a point inside one of those, producing a soft-lock where
    // horizontal movement is refused but jumping still works.
    isSpawnPointWalkable: (position) => options.worldRuntime.isWorldPositionWalkable({
      x: position.x,
      y: position.y,
      z: position.z,
    }),
    findNearestWalkablePosition: (origin) => options.worldRuntime.findNearestWalkablePosition({
      x: origin.x,
      y: origin.y,
      z: origin.z,
    }),
    getSpawnLoadoutWeapons: (playerId) => options.engineGameModes.getSpawnLoadout(playerId).weapons,
    getSpawnLoadoutItems: (playerId) => {
      const weapons = options.engineGameModes.getSpawnLoadout(playerId).weapons;
      // Only archetype-aware modes (drift_bomb, frontier) merge class items.
      // Other modes (horde, freeplay, etc.) should use their own loadout without
      // frontier archetype items leaking in.
      const activeMode = options.engineController.getGameMode();
      const archetypeAwareModes = ['drift_bomb', 'aurelia_frontier'];
      if (!archetypeAwareModes.includes(String(activeMode))) {
        return weapons;
      }
      // The resolver (`applyProfileToSpawnLoadout`) reads the persisted sheet.
      // Read the SAME class here: `selectedArchetypeId` is only the gate's
      // in-memory fallback, and a returning player never opens that gate. Using
      // it unconditionally gave a returning Arcanist the Vanguard's shortsword
      // and fireball tome while the resolver armed the Arcanist's staff.
      const profileArchetypeId = options.getCharacterArchetypeId();
      const archetypeId = profileArchetypeId ?? selectedArchetypeId;
      const classItems = FRONTIER_ARCHETYPES[archetypeId].startItems.map((item) => item.itemId);
      return [...new Set([...weapons, ...classItems])];
    },
    getCurrentGameMode: () => options.engineController.getGameMode(),
    initOfflineInventoryGrid: (playerId, itemIds) => {
      const offlineItemIds = itemIds.map((itemId) =>
        itemId.startsWith('weapon_')
          || itemId.startsWith('debug_')
          || itemId.startsWith('tome_')
          || itemId === 'physgun_tool'
          || itemId === 'torch'
          ? itemId
          : `weapon_${itemId}`,
      );
      return Engine.getInventoryGridManager()?.initOffline(playerId, offlineItemIds);
    },
    setRuntimePlayerId: (playerId) => {
      Engine.setRuntimePlayerId(playerId);
    },
    ensurePlayerRuntimeState: (playerId) => options.worldRuntime.ensurePlayerRuntimeState(playerId),
    bindNetworkSyncLocalPlayer: (playerId, authorityMode) => options.worldRuntime.bindNetworkSyncLocalPlayer(playerId, authorityMode),
    showGameplayUi: () => {
      options.engineController.setRuntimeMode('play', 'game-launch:show-gameplay-ui');
    },
    requestGameplayPointerCapture: () => {
      Engine.getPlayController()?.beginPlaySessionPointerCapture();
    },
    setHudMode: (mode) => {
      options.engineController.setHudMode(mode, 'game-launch');
      // Visibility is a SECOND, independent state, and the HUD needs both.
      //
      // `HUDSystem` starts `visible = false` and hides its whole root on
      // `(playerMode !== 'hidden') && visible`. Writing only the mode therefore
      // leaves the crosshair's own `display` set while the element containing it
      // stays `display: none` — the mode says play, nothing appears, and the
      // symptom reads as "the crosshair is missing" rather than as "the HUD was
      // never switched on".
      //
      // Paired here because this is the seam that already owns the mode write, and
      // the pairing is not a new idea: the debug bindings do exactly this
      // (`setHudMode(mode)` + `setHudVisible(mode !== 'hidden')`,
      // registerMainDebugBindings.ts:227). What was missing was the launch path.
      options.engineController.setHudVisible(mode !== 'hidden', 'game-launch');
    },
    ensureGameplayUiActive: () => {
      Engine.ensureGameplayUiActive();
    },
    activateGameMode: (modeName) => {
      options.engineController.setGameMode(modeName, 'game-launch');
    },
    syncLocalPlayerToAuthoritativeSpawn: (position, rotation) => {
      options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn(position, rotation);
    },
    possessLocalPlayerFromEditorCamera: () => {
      return options.worldRuntime.possessLocalPlayerFromEditorCamera();
    },
    releasePossessedPlayerToEditor: () => {
      return options.worldRuntime.releasePossessedPlayerToEditor();
    },
    getCameraPosition: () => {
      const cam = Engine.getEngineCamera();
      if (!cam) return null;
      const worldPos = new THREE.Vector3();
      cam.getWorldPosition(worldPos);
      return { x: worldPos.x, y: worldPos.y, z: worldPos.z };
    },
    getCameraRotation: () => {
      const cam = Engine.getEngineCamera();
      if (!cam) return null;
      return { x: cam.rotation.x, y: cam.rotation.y, z: cam.rotation.z };
    },
    getPinnedPlayerSpawnPosition: () => options.worldRuntime.getPinnedPlayerSpawnPosition(),
    registerPlacedSpawnMarkers: (activeMode) => options.worldRuntime.registerPlacedSpawnMarkers(activeMode),
    rehydrateEditorPlacedColliders: () => {
      options.worldRuntime.rehydrateEditorPlacedColliders();
    },
    reregisterStaticLevelHierarchyMarkers: () => {
      options.worldRuntime.reregisterStaticLevelHierarchyMarkers();
    },
    restoreGeneratedWorldEnvironment: () => {
      options.worldRuntime.restoreGeneratedWorldEnvironment();
    },
    rebuildNavMeshAfterWorldRestore: () => {
      options.worldRuntime.rebuildNavMesh();
    },
    setRuntimeMetricsSession: (kind, identifier) => {
      options.sessionLifecycleCoordinator.setRuntimeMetricsSession(kind, identifier);
    },
    showNotification: (text, durationSeconds) => {
      options.gameHUD.showNotification(text, durationSeconds);
    },
    setRuntimePlayerIdInState: (playerId) => {
      setRuntimePlayerIdInState(options.stateManager, playerId);
    },
    getLocalFreeplayPlayerId: () => options.worldRuntime.getLocalFreeplayPlayerId(),
    // Phase -1: the launch needs the *session* identity, not a constant. Read
    // through `worldRuntime` on every call so a socket that connects or drops
    // mid-launch is reflected without rebuilding this config object.
    getActiveRuntimePlayerId: () => options.worldRuntime.getActiveRuntimePlayerId(),
    hasServerInventorySource: () => options.inventoryGridManager?.hasServerInventorySource() ?? false,
    getCachedLobbyState: () => options.mpClient.getLastLobbyState(),
    getCachedRoundState: () => options.mpClient.getLastRoundState(),
    getNextRoundNumber: () => Math.max(1, options.gameModeManager.getRound().roundNumber + 1),
    startRound: (round) => {
      options.gameModeManager.startRound(round);
    },
    prepareRoundInitialization: (reason, phase) => {
      options.sessionLifecycleCoordinator.prepareRoundInitialization(reason, phase);
    },
    setLocalPlayerDead: (dead) => {
      options.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead(dead);
    },
    syncFreeplayWorldObjects: (mapId) => {
      // Publish the world's static colliders as remote world objects.
      //
      // WHICH LIST THIS READS, AND WHY IT IS NOT THE OBVIOUS ONE
      // -------------------------------------------------------
      // It used to read `getStaticLayout().boxes`. That is the AUTHORED MAP
      // LAYOUT, and it is a different list from the one the world actually
      // collides against. The system keeps two:
      //
      //  - `staticLayout.boxes`, populated by `setStaticLayout` from the shared
      //    map table (the authored buildings), and
      //  - `staticBoxes`, the system's OWN list — the one the broadphase indexes,
      //    `findFloorY` walks, and `batchRegisterStaticColliders` appends the
      //    world builder's geometry to.
      //
      // Two things then made the count read zero on a real launch:
      //
      //  1. The launch path calls `setActiveMapCollisionLayout` and then
      //     `hardResetRuntimeState`, which calls `clearStaticLayout` and empties
      //     the layout. The sync runs after the reset, so it read a list that had
      //     just been wiped.
      //  2. Even without the wipe it would have been wrong: the several hundred
      //     colliders the builder reports ("Batched N static colliders in one
      //     pass") arrive via `batchRegisterStaticColliders`, which appends to
      //     `staticBoxes` and never touches `staticLayout.boxes`. So the list
      //     being read could not have contained them at any point in the launch.
      //
      // `getStaticBoxesForNavigation` is the accessor for the owned list — the
      // second consumer of it being the AI nav grid, for exactly the same reason:
      // the nav grid has to rasterise the walls that are really there. It hands
      // back live storage, which is fine here because this runs once per launch
      // and copies each box into the payload immediately.
      try {
        const collisionAuthority = options.worldRuntime.getCollisionAuthoritySystem();
        const staticBoxes = collisionAuthority.getStaticBoxesForNavigation?.()
          ?? collisionAuthority.getStaticLayout().boxes;

        // Convert static boxes to world object format
        const worldObjects = staticBoxes.map((box: any) => ({
          id: box.id,
          entityType: 'static_collider',
          position: { ...box.position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: {
            meshType: 'box',
            color: 0x999999,
            geometry: {},
          },
          metadata: {
            colliderHalfExtents: { ...box.halfExtents },
            isStaticCollider: true,
            cleanupLayer: 'static-world-bounds',
          },
        }));

        console.log(`[GameLaunch] Syncing ${worldObjects.length} static colliders for freeplay map "${mapId}"`);
        console.log('[GameLaunch] Sample collider:', worldObjects[0]);
        options.worldObjectAuthorityService.syncRemoteWorldState(worldObjects as any);
      } catch (error) {
        console.error('[GameLaunch] Failed to sync freeplay world objects', error);
      }
    },
    resetLifecycle: () => {
      console.log('[GameLaunch] Resetting lifecycle orchestrator phase to BOOT');
      options.lifecycleOrchestrator.reset();
    },
    suppressNextMenuShow: () => {
      options.engineController.suppressNextMenuShow();
    },
    getEngineMode: () => options.engineController.getRuntimeMode(),
    getPlayExitPolicy: options.getPlayExitPolicy,
    buildActiveWorldBuffer: (reason) => options.worldBuildService?.buildActiveWorldBuffer(reason) ?? Promise.resolve({ success: false, reason: 'WorldBuildService unavailable.' }),
    // Forwards into the same trace the frontier build writes to. Routed through
    // here rather than read back off `worldRuntime` because this factory is the
    // only place that holds both — and because a reader reaching into the
    // coordinator would be the coupling the facade exists to prevent.
    markLaunchStep: (step) => options.worldRuntime?.markLaunchStep?.(step),
    applyActiveWorldBuffer: () => options.worldBuildService?.applyActiveWorldBuffer() ?? Promise.resolve({ success: false, entitiesCreated: 0, settingsApplied: 0 }),
    mergeRuntimeWorldIntoActiveBuffer: (reason) => options.worldBuildService?.mergeRuntimeWorldIntoActiveBuffer(reason) ?? {
      success: false,
      mergedEntities: 0,
      newEntityIds: [],
      rejectedEntityIds: [],
    },
    commitRuntimePhysics: (reason) => options.worldBuildService?.commitRuntimePhysics(reason) ?? {
      success: false,
      updatedEntities: 0,
    },
    onSceneLoadComplete: (reason) => {
      options.worldRuntime.onSceneLoadComplete(reason);
    },
    // The server's last known transform for the local player, sticky across the
    // delta frames that omit a standing player. Read by the multiplayer launch
    // so the player is seeded on the server's answer rather than on a spawn the
    // client derives for itself — the two disagree by 1.5 m on the frontier, which
    // the whole of the residual desync the join used to open with.
    getAuthoritativeLocalPlayerTransform: () => {
      const authoritative = options.worldRuntime
        .getLocalPlayerBootstrapCoordinator()
        .getLastAuthoritativeLocalPlayerTransform();
      if (!authoritative) return null;
      return {
        position: {
          x: authoritative.position.x,
          y: authoritative.position.y,
          z: authoritative.position.z,
        },
        tick: authoritative.tick,
      };
    },
  });
}
