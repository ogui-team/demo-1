import * as Engine from './foundation/Engine';
import type { Group } from 'three';
import type { RoundState } from '@engine/2-systems/gameplay/game/PlayerState';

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
  transitionState: (state: 'menu' | 'lobby' | 'starting' | 'in_game' | 'play_in_editor' | 'post_game', reason: string) => void;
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
    return this.isScriptedLevelMap(mapId) ? `scripted:${mapId}` : mapId;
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

  private selectSpawnPosition(defaultSpawn: Vector3Like, context: 'scripted' | 'freeplay' | 'horde' | 'drift_bomb', isEditorToggle: boolean = false): Vector3Like {
    // If in EDITOR_TOGGLE mode, use hard spawn priority
    if (isEditorToggle) {
      const forceSpawn = this.getForceSpawnPosition();
      if (forceSpawn) {
        // Ensure minimum ground clearance: player should not spawn at Y=0
        const correctedSpawn = { ...forceSpawn, y: Math.max(forceSpawn.y, 1.0) };
        console.log(`[GameLaunch] ${context}: using forced editor camera position (ground-corrected)`);
        return correctedSpawn;
      }
    }

    // Standard priority (non-EDITOR_TOGGLE or fallback)
    const pinnedSpawn = this.config.getPinnedPlayerSpawnPosition?.() ?? null;
    if (pinnedSpawn) {
      // Ensure minimum ground clearance: player should not spawn at Y=0
      const correctedSpawn = { ...pinnedSpawn, y: Math.max(pinnedSpawn.y, 1.0) };
      console.log(`[GameLaunch] ${context}: using pinned PlayerSpawnPoint prefab position (ground-corrected):`, correctedSpawn);
      return correctedSpawn;
    }

    // Ensure minimum ground clearance for default spawn position
    const correctedDefaultSpawn = { ...defaultSpawn, y: Math.max(defaultSpawn.y, 1.0) };
    console.log(`[GameLaunch] ${context}: using default spawn position (ground-corrected):`, correctedDefaultSpawn);
    return correctedDefaultSpawn;
  }

  private activateLocalGameplayInput(mode: string): void {
    const playController = Engine.getPlayController();
    const inputRouter = Engine.getInputRouter();
    playController?.enable?.();
    inputRouter?.forceMode('play');

    const gameplayCanvas = Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined;

    // ── CANVAS INIT: focus immediately; defer pointer lock to a real gesture ──
    // Browsers reject requestPointerLock() outside a user gesture (click/keydown)
    // with "A user gesture is required to request Pointer Lock". The launch flow
    // is not a gesture, so requesting here was rejected — and since the modern
    // API returns a Promise, the rejection surfaced as an UNCAUGHT runtime error
    // on every autostart. The play controller arms PENDING_LOCK instead; the
    // first genuine click acquires the lock (drag-look covers the interim).
    if (gameplayCanvas && typeof gameplayCanvas.focus === 'function') {
      try {
        gameplayCanvas.focus();
        console.info('[GameLaunch] Canvas focused for gameplay input');
      } catch (focusError) {
        console.warn('[GameLaunch] Canvas focus attempted', focusError);
      }

      if (typeof gameplayCanvas.requestPointerLock === 'function') {
        const playControllerForLock = playController as { armPendingPointerLock?: () => void } | undefined;
        if (typeof playControllerForLock?.armPendingPointerLock === 'function') {
          playControllerForLock.armPendingPointerLock();
          console.info('[GameLaunch] Pointer lock deferred to first user click (browser gesture requirement)');
        }
      }
    }

    // ── ENHANCED DIAGNOSTICS: report input state and give clear guidance ──
    if (typeof document !== 'undefined') {
      const isFocused = gameplayCanvas && document.activeElement === gameplayCanvas;
      const isPointerLocked = document.pointerLockElement === gameplayCanvas;
      const activeEl = document.activeElement?.tagName ?? 'none';
      const canvasTag = gameplayCanvas?.tagName ?? 'none';

      console.info('[GameLaunch] Canvas input state', {
        canvasFocused: isFocused,
        pointerLocked: isPointerLocked,
        activeElement: activeEl,
        canvasTag: canvasTag,
        inputContext: (Engine.getInputRouter() as any)?.getCurrentContext ?? 'unknown',
      });

      // Provide clear guidance based on current state
      if (!isFocused || !isPointerLocked) {
        console.info('[GameLaunch] Input guidance:',
          'Click on the game canvas to focus it and enable pointer lock.',
          'Without canvas focus and pointer lock, player movement and HUD may not work.',
          'If the game is embedded in a webpage, you may need to click the webpage first.',
        );
      }
    }

    console.info('[GameLaunch] Local gameplay input readiness', {
      mode,
      playerId: this.config.getLocalFreeplayPlayerId(),
      playControllerEnabled: playController?.isEnabled?.() ?? false,
      inputContext: inputRouter?.getCurrentContext() ?? null,
      canvasFocused: gameplayCanvas ? document.activeElement === gameplayCanvas : false,
    });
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
    this.activateLocalGameplayInput('scripted');
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode('freeplay');
    void this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.(`scripted:${levelId}`);
  }

  startLaunchMode(modeId: string, options: GameModeLaunchOptions): void {
    console.log('[GameLaunch] Launch options received', { modeId, options });
    switch (modeId) {
      case 'freeplay':
        void this.startLocalFreeplay(false, options);
        break;
      case 'horde':
        void this.startHorde(options);
        break;
      case 'drift_bomb':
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
      console.error(`[GameLaunch] RTS map "${selectedMapId}" failed to build (0 entities or build error); falling back to flat test map`);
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
    this.activateLocalGameplayInput('rts');
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode('rts');

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay');
    this.syncOrPossessLocalPlayer(spawnPosition);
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
      const customLevel = this.config.buildMatchLevel('freeplay_launch', launchOptions.mapId);
      if (customLevel) {
        this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(launchOptions.mapId), 'freeplay_launch');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(launchOptions.mapId));
        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });
        this.config.setActiveLevelGroup(customLevel);
        this.config.registerStaticLevelGeometryForCulling(customLevel);
        this.registerModeSpawnPoints(launchOptions.mapId, 'test');
        this.config.syncFreeplayWorldObjects(launchOptions.mapId);
        // Snapshot the generated map into the active world buffer so that a
        // later P-toggle into the editor can restore it (openEditor calls
        // restoreEditorWorldFromBuffer). Without this the editor opened empty.
        const mapBufferResult = await this.config.buildActiveWorldBuffer(`freeplay_map:${launchOptions.mapId}`);
        if (!mapBufferResult.success) {
          console.warn('[GameLaunch] Failed to snapshot freeplay map world buffer', { reason: mapBufferResult.reason ?? 'unknown' });
        } else {
          console.log('[GameLaunch] Freeplay map world buffer snapshotted', { mapId: launchOptions.mapId });
        }
      } else {
        console.error(`[GameLaunch] Custom freeplay map "${launchOptions.mapId}" failed to build; falling back to active editor world`);
      }
    }

    if (!launchOptions?.mapId || launchOptions.mapId === 'default') {
      const buildResult = await this.config.buildActiveWorldBuffer('play');
      if (!buildResult.success) {
        console.warn('[GameLaunch] Active editor world snapshot unavailable; using flat freeplay fallback', {
          reason: buildResult.reason ?? 'unknown',
        });
        this.config.showNotification('Editor world unavailable; loading fallback arena.', 4);
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));
        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }
        this.config.hardResetRuntimeState('freeplay_fallback', { allowInGame: true });
        const fallbackLevel = this.config.buildFlatTestMap('freeplay_test');
        this.config.setActiveLevelGroup(fallbackLevel);
        if (fallbackLevel) {
          this.config.registerStaticLevelGeometryForCulling(fallbackLevel);
        }
        this.config.registerArenaSpawnPoints('test');
        this.config.syncFreeplayWorldObjects('freeplay_test');
      } else {
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));

        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }

        console.log(`[GameLaunch] Calling hardResetRuntimeState()`);
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });

        const worldApplyResult = await this.config.applyActiveWorldBuffer();
        if (worldApplyResult.success) {
          console.log('[GameLaunch] Applied active world buffer for freeplay');
          this.config.rehydrateEditorPlacedColliders?.();
          this.config.setActiveLevelGroup(null);
        } else {
          console.warn('[GameLaunch] Active world buffer failed to apply; using flat freeplay fallback', worldApplyResult);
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
    await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.config.showGameplayUi();
    this.activateLocalGameplayInput('freeplay');
    const toolbar = Engine.getToolbarSystem();
    toolbar?.enable();
    if (toolbar) {
      console.log('[GameLaunch] Toolbar lifecycle state', toolbar.getDiagnostics());
    }
    console.log('[GameLaunch] Gameplay inventory UI armed', {
      playerId,
      toolbarEnabled: toolbar?.isEnabled() ?? false,
    });
    this.config.requestGameplayPointerCapture?.();
    console.log(`[GameLaunch] Calling activateGameMode('freeplay')`);
    this.config.activateGameMode('freeplay');

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay', isEditorToggle);
    console.log(`[GameLaunch] Syncing player to spawn position:`, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.('freeplay');
    console.log(`[GameLaunch] Freeplay startup complete`);
  }

  async startHorde(launchOptions?: GameModeLaunchOptions): Promise<void> {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, bots=${launchOptions.botCount}`
      : 'default arena';
    console.log(`[GameLaunch] Starting HORDE MODE (${launchLabel})`);
    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default' ? launchOptions.mapId : 'horde_arena';
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), 'horde_mode');
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('horde', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      debugTools: true,
    });
    this.config.stopMusic();

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'horde');
    }

    let levelGroup = this.config.buildHordeArena('horde_mode');
    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      const customGroup = this.config.buildMatchLevel('horde_mode', launchOptions.mapId);
      if (customGroup) {
        levelGroup = customGroup;
      } else {
        console.error(`[GameLaunch] Custom horde map "${launchOptions.mapId}" failed to build; falling back to default horde arena`);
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
    this.activateLocalGameplayInput('horde');
    await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.config.setHudMode('play');
    const toolbar = Engine.getToolbarSystem();
    toolbar?.enable();
    console.info('[GameLaunch] Horde gameplay UI readiness', {
      playerId,
      hudMode: 'play',
      toolbarEnabled: toolbar?.isEnabled?.() ?? false,
      inventoryReady: true,
    });
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode('horde');
    this.config.showNotification(`Horde ready: ${launchLabel}`, 30);
    this.config.disablePhysGun();

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'horde');
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.('horde');
  }

  async startDriftBomb(launchOptions?: GameModeLaunchOptions): Promise<void> {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'debug map';
    console.log(`[GameLaunch] Starting DRIFT BOMB MODE (${launchLabel})`);
    this.config.setHudMode('loading');
    this.config.showNotification(`Loading Drift Bomb: ${launchLabel}`, 2);
    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default' ? launchOptions.mapId : 'drift_bomb_debug_map';
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), selectedMapId);
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('drift_bomb', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: true,
      weapons: true,
      debugTools: true,
    });
    this.config.stopMusic();

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'drift_bomb');
    }

    let levelGroup = this.config.buildFlatTestMap('drift_bomb_debug_map');
    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      const customGroup = this.config.buildMatchLevel('drift_bomb_debug_map', launchOptions.mapId);
      if (customGroup) {
        levelGroup = customGroup;
      } else {
        console.error(`[GameLaunch] Custom drift bomb map "${launchOptions.mapId}" failed to build; falling back to flat test map`);
      }
    }
    this.config.setActiveLevelGroup(levelGroup);
    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);

    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.config.requestGameplayPointerCapture?.();
    this.config.disablePhysGun();

    // Calculate and apply spawn position (ensure ground clearance Y >= 1.0)
    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'drift_bomb', false);
    console.log(`[GameLaunch] Syncing player to drift bomb spawn position:`, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition);

    // Initialize offline inventory with role-appropriate loadout
    await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));

    this.config.showNotification(`Drift Bomb ready. ${launchLabel}`, 30);
    this.config.onSceneLoadComplete?.('drift_bomb');
  }

  startEngineShowcase(): void {
    console.log('[GameLaunch] Starting ENGINE SHOWCASE mode');
    this.config.setHudMode('play');
    this.config.showNotification('Engine Showcase mode activated', 5);
    this.config.activateGameMode('showcase');
    this.config.onSceneLoadComplete?.('showcase');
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

    console.log('[GameLaunch] Transitioning state to play_in_editor');
    this.config.transitionState('play_in_editor', 'close_session_editor');
  }

  onExitPlayMode(): void {
    if (this.config.getEngineMode() !== 'play') {
      return;
    }

    const dummyEnemySystem = Engine.getSystemRegistry()?.getSystem<{ clearAll?: () => void }>('dummyEnemySystem');
    dummyEnemySystem?.clearAll?.();
    console.log('[GameLaunch] Cleared runtime enemy visuals before editor handoff');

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
      : data.mode === 'drift_bomb'
        ? 'drift_bomb'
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
          : data.mode === 'drift_bomb'
            ? 'drift_bomb'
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
}
