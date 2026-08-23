import * as Engine from '../../../0-foundation/foundation/Engine';
import type { Group } from 'three';
import type { RoundState } from './PlayerState';
import { MapModeManager, type GameModeMapCategory } from './MapModeManager';

type Vector3Like = { x: number; y: number; z: number };
type ResetPhase = 'soft' | 'full';

interface ScriptedLevelListEntry {
  id: string;
}

interface CachedLobbyState {
  roundDurationSec?: number;
  killLimit?: number;
}

interface CachedRoundState {
  status?: string | null;
  timeRemainingMs?: number | null;
}

type GameModeLaunchOptions = {
  mapId: string;
  roundLengthSeconds: number;
  botCount: number;
};

export interface MultiplayerGameStartPayload {
  map: string;
  mode: string;
  sessionId: string;
  late?: boolean;
}

export interface GameLaunchCoordinatorConfig {
  getAvailableScriptedLevels: () => ScriptedLevelListEntry[];
  getCurrentPlayerId: () => string | null;
  setActiveMapCollisionLayout: (mapId: string, sessionId: string) => void;
  setPendingMatchResetMode: (mode: ResetPhase) => void;
  configureFeatures: (config: Record<string, boolean>) => void;
  enableMultiplayerFeature: () => void;
  stopMusic: () => void;
  isInGame: () => boolean;
  isMultiplayerConnected: () => boolean;
  disconnectMultiplayerSession: () => void;
  transitionState: (state: 'menu' | 'lobby' | 'starting' | 'in_game' | 'post_game', reason: string) => void;
  hardResetRuntimeState: (reason: string, options?: { allowInGame?: boolean }) => void;
  resetGameplayWorld: () => void;
  clearPlayerModels: () => void;
  clearWorldObjects: () => void;
  buildScriptedLevel: (levelId: string) => Group | null;
  buildFlatTestMap: (mapId: string) => Group | null;
  buildMatchLevel: (sessionId: string, mapId: string) => Group | null;
  setActiveLevelGroup: (group: Group | null) => void;
  registerStaticLevelGeometryForCulling: (group: Group) => void;
  registerScriptedSpawnPoints: (levelId: string) => Vector3Like;
  buildHordeArena: (sessionId: string) => Group | null;
  registerArenaSpawnPoints: (kind: 'default' | 'test' | 'forest') => void;
  findFreeplaySpawnPosition: () => Vector3Like;
  getSpawnLoadoutWeapons: (playerId: string) => string[];
  showNotification: (text: string, durationSeconds: number) => void;
  initOfflineInventoryGrid: (playerId: string, weaponIds: string[]) => Promise<void> | void;
  setRuntimePlayerId: (playerId: string | null) => void;
  ensurePlayerRuntimeState: (playerId: string) => void;
  bindNetworkSyncLocalPlayer: (playerId: string, authorityMode: 'local' | 'remote') => void;
  showGameplayUi: () => void;
  requestGameplayPointerCapture?: () => void;
  setHudMode: (mode: 'play' | 'spectator' | 'editor' | 'hidden' | 'loading') => void;
  ensureGameplayUiActive: () => void;
  activateGameMode: (modeName: string) => void;
  syncLocalPlayerToAuthoritativeSpawn: (position: Vector3Like, rotation: Vector3Like) => void;
  syncPlayControllerToLocalRotation: () => void;
  syncCameraToLocalPlayerEntity: () => void;
  possessLocalPlayerFromEditorCamera?: () => boolean;
  releasePossessedPlayerToEditor?: () => boolean;
  getCameraPosition?: () => Vector3Like | null;
  getCameraRotation?: () => Vector3Like | null;
  getPinnedPlayerSpawnPosition?: () => Vector3Like | null;
  setRuntimeMetricsSession: (kind: 'multiplayer' | 'scripted' | 'freeplay', identifier: string) => void;
  setRuntimePlayerIdInState: (playerId: string | null) => void;
  getLocalFreeplayPlayerId: () => string;
  getCachedLobbyState: () => CachedLobbyState | null;
  getCachedRoundState: () => CachedRoundState | null;
  getNextRoundNumber: () => number;
  startRound: (round: RoundState) => void;
  prepareRoundInitialization: (reason: string, phase: ResetPhase) => void;
  setLocalPlayerDead: (dead: boolean) => void;
  syncFreeplayWorldObjects: (mapId: string) => void;
  disablePhysGun: () => void;
  resetLifecycle: () => void;
  suppressNextMenuShow: () => void;
  getEngineMode: () => 'editor' | 'play';
  buildActiveWorldBuffer: (reason: string) => Promise<{ success: boolean; reason?: string }>;
  applyActiveWorldBuffer: () => Promise<{ success: boolean; entitiesCreated: number; settingsApplied: number }>;
  rehydrateEditorPlacedColliders?: () => void;
  mergeRuntimeWorldIntoActiveBuffer?: (reason: string) => { success: boolean; mergedEntities: number; newEntityIds: string[] };
  onSceneLoadComplete?: (reason: string) => void;
}

export class GameLaunchCoordinator {
  private readonly config: GameLaunchCoordinatorConfig;
  private isFirstPlay: boolean = true;
  private pendingEditorSpawnPosition: Vector3Like | null = null;
  private pendingEditorSpawnRotation: Vector3Like | null = null;

  constructor(config: GameLaunchCoordinatorConfig) {
    this.config = config;
  }

  private getRuntimeMetricsIdentifier(fallback: string): string {
    if (typeof window === 'undefined') return fallback;
    try {
      return new URLSearchParams(window.location.search).get('metricsSessionId') ?? fallback;
    } catch {
      return fallback;
    }
  }

  private isScriptedLevelMap(mapId: string): boolean {
    return this.config.getAvailableScriptedLevels().some((level) => level.id === mapId);
  }

  private registerModeSpawnPoints(mapId: string, fallbackKind: 'default' | 'test' | 'forest'): void {
    if (this.isScriptedLevelMap(mapId)) {
      this.config.registerScriptedSpawnPoints(mapId);
      return;
    }

    this.config.registerArenaSpawnPoints(mapId === 'forest_arena' ? 'forest' : fallbackKind);
  }

  private getCollisionLayoutId(mapId: string): string {
    const normalizedMap = MapModeManager.resolveInternalMapId(mapId);
    return this.isScriptedLevelMap(normalizedMap) ? `scripted:${normalizedMap}` : normalizedMap;
  }

  private syncOrPossessLocalPlayer(spawnPosition: Vector3Like): void {
    // Always sync to the calculated spawn position, not possession offset
    // This ensures editor→play toggle respects the selected spawn position
    // Use the editor camera rotation captured before play startup mutates runtime state.
    const spawnRotation = this.pendingEditorSpawnRotation
      ?? this.config.getCameraRotation?.()
      ?? { x: 0, y: 0, z: 0 };
    this.config.syncLocalPlayerToAuthoritativeSpawn(spawnPosition, spawnRotation);
    this.pendingEditorSpawnPosition = null;
    this.pendingEditorSpawnRotation = null;
  }

  private getForceSpawnPosition(): Vector3Like | null {
    const pinnedSpawn = this.config.getPinnedPlayerSpawnPosition?.() ?? null;
    if (pinnedSpawn) {
      console.log('[GameLaunch] HARD PRIORITY: using pinned player spawn position:', pinnedSpawn);
      return pinnedSpawn;
    }

    // Priority 1: Editor Camera World Position (always)
    const editorCameraPos = this.pendingEditorSpawnPosition ?? this.config.getCameraPosition?.() ?? null;
    if (editorCameraPos) {
      // Spawn slightly above the camera so physics can settle the player naturally.
      const cameraSpawnPos = { x: editorCameraPos.x, y: editorCameraPos.y + 0.2, z: editorCameraPos.z };
      console.log('[GameLaunch] HARD PRIORITY: using editor camera position (gravity-settled):', cameraSpawnPos);
      return cameraSpawnPos;
    }

    // Priority 2: Map spawn point (fallback only if Priority 1 fails)
    console.log('[GameLaunch] HARD PRIORITY: camera position unavailable, will use map default');
    return null;
  }

  private selectSpawnPosition(defaultSpawn: Vector3Like, context: 'scripted' | 'freeplay' | 'horde' | 'drift_defusal', isEditorToggle: boolean = false): Vector3Like {
    // If in EDITOR_TOGGLE mode, use hard spawn priority
    if (isEditorToggle) {
      const forceSpawn = this.getForceSpawnPosition();
      if (forceSpawn) {
        console.log(`[GameLaunch] ${context}: using forced editor camera position`);
        return forceSpawn;
      }
    }

    // Standard priority (non-EDITOR_TOGGLE or fallback)
    const pinnedSpawn = this.config.getPinnedPlayerSpawnPosition?.() ?? null;
    if (pinnedSpawn) {
      console.log(`[GameLaunch] ${context}: using pinned PlayerSpawnPoint prefab position:`, pinnedSpawn);
      return pinnedSpawn;
    }

    return defaultSpawn;
  }

  startScriptedLevel(levelId: string): void {
    console.log(`[GameLaunch] Starting SCRIPTED level: ${levelId}`);
    this.config.setActiveMapCollisionLayout(`scripted:${levelId}`, levelId);
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('scripted', this.getRuntimeMetricsIdentifier(levelId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState(`scripted_level:${levelId}`, { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      proceduralLevels: true,
      debugTools: true,
    });

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', `scripted_level:${levelId}`);
    }

    const levelGroup = this.config.buildScriptedLevel(levelId);
    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }

    const spawnPosition = this.selectSpawnPosition(this.config.registerScriptedSpawnPoints(levelId), 'scripted', false);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.config.activateGameMode('freeplay');
    void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.syncPlayControllerToLocalRotation();
    this.config.syncCameraToLocalPlayerEntity();
    this.config.requestGameplayPointerCapture?.();
    this.config.onSceneLoadComplete?.(`scripted:${levelId}`);
  }

  startLaunchMode(modeId: string, options: GameModeLaunchOptions): void {
    console.log('[GameLaunch] Launch options received', { modeId, options });
    switch (modeId) {
      case 'freeplay':
        void this.startLocalFreeplay(false, options);
        break;
      case 'horde':
        this.startHorde(options);
        break;
      case 'drift_defusal':
        this.startDriftBomb(options);
        break;
      case 'rts':
        this.startRTS(options);
        break;
      default:
        console.warn('[GameLaunch] Unknown launch mode:', modeId, options);
    }
  }

  startRTS(launchOptions?: GameModeLaunchOptions): void {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'RTS test arena';
    console.log(`[GameLaunch] Starting RTS MODE (${launchLabel})`);

    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default'
      ? launchOptions.mapId
      : 'rts_test_arena';

    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), 'rts_mode');
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('rts', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: true,
      weapons: true,
      debugTools: true,
    });

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'rts');
    }

    let levelGroup = this.config.buildMatchLevel('rts_mode', selectedMapId);
    if (!levelGroup) {
      levelGroup = this.config.buildFlatTestMap('rts_mode');
    }

    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }

    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.config.activateGameMode('rts');
    void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay');
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.syncPlayControllerToLocalRotation();
    this.config.syncCameraToLocalPlayerEntity();
    this.config.requestGameplayPointerCapture?.();
    this.config.onSceneLoadComplete?.('rts');
  }

  async startLocalFreeplay(fromEditor = false, launchOptions?: GameModeLaunchOptions): Promise<void> {
    console.log(`[GameLaunch] Starting LOCAL FREEPLAY (isFirstPlay=${this.isFirstPlay}, options=${JSON.stringify(launchOptions ?? {})})`);
    const isEditorToggle = fromEditor;
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'editor world';

    if (isEditorToggle) {
      this.pendingEditorSpawnPosition = this.config.getCameraPosition?.() ?? null;
      this.pendingEditorSpawnRotation = this.config.getCameraRotation?.() ?? null;
    } else {
      this.pendingEditorSpawnPosition = null;
      this.pendingEditorSpawnRotation = null;
    }

    // Dirty-State-Reset: If first play, create clean snap of editor world
    if (this.isFirstPlay && isEditorToggle) {
      console.log('[GameLaunch] First play detected: clearing active world buffer for clean snap');
      this.isFirstPlay = false;
    }

    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      this.config.showNotification(`Freeplay: ${launchLabel}`, 2);
      const normalizedMapId = this.getCollisionLayoutId(launchOptions.mapId);
      const customLevel = this.config.buildMatchLevel('freeplay_launch', launchOptions.mapId);
      if (customLevel) {
        this.config.setActiveMapCollisionLayout(normalizedMapId, 'freeplay_launch');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(normalizedMapId));
        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });
        this.config.setActiveLevelGroup(customLevel);
        this.config.registerStaticLevelGeometryForCulling(customLevel);
        this.registerModeSpawnPoints(normalizedMapId, 'test');
        this.config.syncFreeplayWorldObjects(normalizedMapId);
      } else {
        console.log('[GameLaunch] Custom freeplay map not found, falling back to active editor world');
      }
    }

    if (!launchOptions?.mapId || launchOptions.mapId === 'default') {
      if (!isEditorToggle) {
        console.log('[GameLaunch] Non-editor freeplay default startup: building flat test map');
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));

        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }

        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });

        const levelGroup = this.config.buildFlatTestMap('freeplay_test');
        this.config.setActiveLevelGroup(levelGroup);
        this.config.registerArenaSpawnPoints('test');
        this.config.syncFreeplayWorldObjects('freeplay_test');
      } else {
        const buildResult = await this.config.buildActiveWorldBuffer('play');
        if (!buildResult.success) {
          this.config.showNotification(buildResult.reason ?? 'Build World failed.', 4);
          return;
        }
        
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));

        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }

        console.log(`[GameLaunch] Calling hardResetRuntimeState()`);
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });

        const worldApplyResult = await this.config.applyActiveWorldBuffer();
        if (worldApplyResult.success && worldApplyResult.entitiesCreated > 0) {
          console.log('[GameLaunch] Applied active world buffer for freeplay');
          this.config.rehydrateEditorPlacedColliders?.();
          this.config.setActiveLevelGroup(null);
        } else {
          console.log(`[GameLaunch] Building flat test map`);
          const levelGroup = this.config.buildFlatTestMap('freeplay_test');
          this.config.setActiveLevelGroup(levelGroup);
          this.config.registerArenaSpawnPoints('test');
          this.config.syncFreeplayWorldObjects('freeplay_test');
        }
      }
    }

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'freeplay');
    }

    const playerId = this.config.getLocalFreeplayPlayerId();
    console.log(`[GameLaunch] Local freeplay player ID: ${playerId}`);
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    console.log(`[GameLaunch] Calling activateGameMode('freeplay')`);
    this.config.activateGameMode('freeplay');
    void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay', isEditorToggle);
    console.log(`[GameLaunch] Syncing player to spawn position:`, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.syncPlayControllerToLocalRotation();
    this.config.syncCameraToLocalPlayerEntity();
    this.config.requestGameplayPointerCapture?.();
    this.config.onSceneLoadComplete?.('freeplay');
    console.log(`[GameLaunch] Freeplay startup complete`);
  }

  private startArenaMode(
    modeId: 'horde' | 'drift_defusal',
    launchOptions: GameModeLaunchOptions | undefined,
    defaultMapId: string,
    buildDefaultLevel: () => Group | null,
    featureConfig: Record<string, boolean>,
    notificationText: (launchLabel: string) => string,
    setHudMode?: 'loading' | 'spectator',
    disablePhysGun: boolean = false,
  ): void {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : modeId === 'horde' ? 'default arena' : 'debug map';
    console.log(`[GameLaunch] Starting ${modeId.toUpperCase()} MODE (${launchLabel})`);

    const requestedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default'
      ? launchOptions.mapId
      : defaultMapId;
    const selectedMapId = MapModeManager.resolveLaunchMapId(modeId as GameModeMapCategory, requestedMapId, defaultMapId);
    const isEditorToggle = this.config.getEngineMode?.() === 'editor';

    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), `${modeId}_mode`);
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    if (disablePhysGun) {
      this.config.disablePhysGun();
    }
    this.config.hardResetRuntimeState(modeId, { allowInGame: true });

    this.config.configureFeatures(featureConfig);
    this.config.stopMusic();

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', modeId);
    }

    let levelGroup = buildDefaultLevel();
    if (selectedMapId !== defaultMapId) {
      const customGroup = this.config.buildMatchLevel(`${modeId}_mode`, selectedMapId);
      if (customGroup) {
        levelGroup = customGroup;
      }
    }

    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }

    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();

    if (disablePhysGun) {
      this.config.disablePhysGun();
    }
    if (setHudMode) {
      this.config.setHudMode(setHudMode);
    }

    this.config.activateGameMode(modeId);
    void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.config.showNotification(notificationText(launchLabel), 30);
    this.config.onSceneLoadComplete?.(modeId);

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), modeId, isEditorToggle);
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.syncPlayControllerToLocalRotation();
    this.config.syncCameraToLocalPlayerEntity();
    this.config.requestGameplayPointerCapture?.();
  }

  startHorde(launchOptions?: GameModeLaunchOptions): void {
    this.startArenaMode(
      'horde',
      launchOptions,
      'horde_arena',
      () => this.config.buildHordeArena('horde_mode'),
      {
        fog: true,
        visualEffects: true,
        enemyAI: true,
        audio: true,
        weapons: true,
        debugTools: true,
      },
      (launchLabel) => `Horde ready: ${launchLabel}`,
      undefined,
      true,
    );
  }

  startDriftBomb(launchOptions?: GameModeLaunchOptions): void {
    this.startArenaMode(
      'drift_defusal',
      launchOptions,
      'drift_bomb_debug_map',
      () => this.config.buildFlatTestMap('drift_bomb_debug_map'),
      {
        fog: true,
        visualEffects: true,
        enemyAI: false,
        audio: true,
        weapons: true,
        debugTools: true,
      },
      (launchLabel) => `Drift Defusal ready. ${launchLabel}`,
      'spectator',
      true,
    );
  }

  closeSessionToMainMenu(): void {
    console.log('[GameLaunch] Closing active session and returning to main menu');
    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('close_session', { allowInGame: true });
    this.config.setRuntimePlayerId(null);
    this.config.setRuntimePlayerIdInState(null);
    this.config.transitionState('menu', 'close_session');
  }

  closeSessionForEditorTransition(): void {
    console.log('[GameLaunch] Closing active session for editor transition');
    this.onExitPlayMode();
    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }

    this.config.releasePossessedPlayerToEditor?.();
    this.config.setHudMode('spectator');
    this.config.setLocalPlayerDead(false);
    this.config.setRuntimePlayerId(null);
    this.config.setRuntimePlayerIdInState(null);

    // ─ CRITICAL: Reset lifecycle orchestrator phase back to BOOT so editor mode works ─
    this.config.resetLifecycle();
    // ─ CRITICAL: Transition app state back to menu so P-toggle works again ─
    // Suppress the auto-show of MainMenu that _onEnter('menu') would trigger.
    this.config.suppressNextMenuShow();
    console.log('[GameLaunch] Transitioning state back to menu for editor mode');
    this.config.transitionState('menu', 'close_session_editor');
  }

  onExitPlayMode(): void {
    if (this.config.getEngineMode() !== 'play') {
      return;
    }

    // Clear all velocities on all entities before merging back to editor
    // This prevents velocity carryover from play mode affecting editor mode movement
    console.log('[GameLaunch] Clearing all entity velocities before exit...');
    this.clearAllVelocitiesForEditorTransition();

    // Merge play-mode edits back into the editor buffer so moved/edited editor
    // objects persist when returning to the editor.
    const mergeResult = this.config.mergeRuntimeWorldIntoActiveBuffer?.('onExitPlayMode');
    console.log('[GameLaunch] Merged runtime world into editor buffer on exit', mergeResult ?? { success: false });
  }

  private clearAllVelocitiesForEditorTransition(): void {
    try {
      const entityManager = (globalThis as any).__entityManager;
      if (!entityManager || typeof entityManager.getEntities !== 'function') {
        return;
      }

      const physicsSystem = (globalThis as any).__physicsSystem;
      if (!physicsSystem || typeof physicsSystem.setVelocity !== 'function') {
        return;
      }

      const ZERO_VEL = { x: 0, y: 0, z: 0 };
      let clearedCount = 0;

      for (const entity of entityManager.getEntities()) {
        try {
          physicsSystem.setVelocity(entity.id, ZERO_VEL);
          clearedCount++;
        } catch {
          // Silently skip entities without physics bodies
        }
      }

      console.log(`[GameLaunch] Cleared velocities for ${clearedCount} entities on editor transition`);
    } catch (error) {
      console.warn('[GameLaunch] Error clearing velocities:', error);
    }
  }

  startMultiplayerMatch(data: MultiplayerGameStartPayload): void {
    if (!this.config.isMultiplayerConnected()) {
      console.warn('[GameLaunch] Ignoring multiplayer launch without active multiplayer connection', {
        map: data.map,
        mode: data.mode,
        sessionId: data.sessionId,
      });
      return;
    }

    console.log(`[GameLaunch] Starting MULTIPLAYER: map=${data.map}, mode=${data.mode}, sessionId=${data.sessionId}`);
    // Gate 1A: MODE-SCOPED COLLISION - Load collision for multiplayer mode immediately
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(data.map), data.sessionId);
    
    this.config.enableMultiplayerFeature();
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('multiplayer', this.getRuntimeMetricsIdentifier(data.sessionId));
    this.config.hardResetRuntimeState(`multiplayer_match:${data.sessionId}`);

    if (!data.late) {
      this.config.transitionState('starting', 'multiplayer_game_start');
      this.config.transitionState('in_game', 'multiplayer_game_start');
    } else if (!this.config.isInGame()) {
      this.config.transitionState('starting', 'multiplayer_game_start_late');
      this.config.transitionState('in_game', 'multiplayer_game_start_late');
    }
    const levelGroup = this.config.buildMatchLevel(data.sessionId, data.map);
    this.config.setActiveLevelGroup(levelGroup);
    this.config.ensureGameplayUiActive();
    this.registerModeSpawnPoints(data.map, 'default');
    this.config.setLocalPlayerDead(false);

    // Ensure spawn loadout resolution uses the selected multiplayer mode.
    const selectedMode = data.mode === 'horde'
      ? 'horde'
      : data.mode === 'drift_defusal'
        ? 'drift_defusal'
        : 'round';
    this.config.activateGameMode(selectedMode);

    const playerId = this.config.getCurrentPlayerId();
    if (playerId) {
      this.config.setRuntimePlayerId(playerId);
      // ─ DYNAMIC-PLAYER-ID-HYDRATION: Update state manager with current player ID
      this.config.setRuntimePlayerIdInState(playerId);
      
      this.config.ensurePlayerRuntimeState(playerId);
      // Multiplayer inventory can be empty/late; seed local grid from mode loadout.
      // Server sync can still overwrite later when authoritative inventory arrives.
      void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
      this.config.bindNetworkSyncLocalPlayer(playerId, 'remote');
    }

    this.config.onSceneLoadComplete?.(`multiplayer:${data.map}`);

    const cachedLobby = this.config.getCachedLobbyState();
    const cachedRound = this.config.getCachedRoundState();
    if (!cachedRound || cachedRound.status !== 'active' || (cachedRound.timeRemainingMs ?? 0) <= 0) {
      const startedAt = Engine.time.now();
      const durationMs = (cachedLobby?.roundDurationSec ?? 180) * 1000;
      this.config.startRound({
        mode: data.mode === 'horde'
          ? 'horde'
          : data.mode === 'drift_defusal'
            ? 'drift_defusal'
            : 'ffa',
        status: 'active',
        phase: 'in_round',
        roundNumber: this.config.getNextRoundNumber(),
        killLimit: cachedLobby?.killLimit ?? 10,
        timeRemainingMs: durationMs,
        startedAt,
        endsAt: startedAt + durationMs,
        winnerId: null,
        reason: null,
      });
    }

    this.config.prepareRoundInitialization('game_start', 'full');
  }

  private clearCurrentGameplay(): void {
    this.config.clearPlayerModels();
    this.config.clearWorldObjects();
    this.config.resetGameplayWorld();
  }

  startEngineShowcase(): void {
        console.log(`[GameLaunch] Starting ENGINE SHOWCASE (PS1 Classic preset)`);
        this.startLocalFreeplay(false, {
            mapId: 'default',
            roundLengthSeconds: 0,
            botCount: 0,
        });
        this.config.configureFeatures({
            fog: true,
            visualEffects: true,
            enemyAI: false,
            audio: false,
            weapons: false,
            multiplayer: false,
            proceduralLevels: false,
            debugTools: false,
        });
    }
}
