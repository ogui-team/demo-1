import type { Group } from 'three';
import { reduceGliderView, type GliderViewState } from '../../2-systems/gameplay/systems/feel/GliderClientView';
import { checkWorldPresence, type WorldPresenceSnapshot, type WorldPresenceReport } from '../diagnostics/debug/worldPresence';
import { AURELIA_FRONTIER_MAP_ID, hostGameModeForMap } from '@shared/contracts';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { isTextEntryTarget } from '@engine/0-foundation/foundation/Utils';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import type { DevAutostartActions } from '../diagnostics/debug/devAutostart';
import { getEditorRuntimeContext } from '../editor/EditorRuntimeContext';
import type { MultiplayerClient } from '../../3-network/network/MultiplayerClient';
import type { InGamePlayerMode } from './InGameModePanel';
import type { AudioMenuChannel, AudioMenuState, GameModeLaunchOptions, GameModeMenuEntry, LevelMenuEntry, MainMenu, MenuUiSoundKind } from './MainMenu';
import type { ServerBrowser } from './ServerBrowser';
import * as Engine from '../runtime/foundation/Engine';
import { levelClock } from '../runtime/foundation/LevelClock';
import { DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID, PLAY_VIEWPORT_ID } from '../runtime/RendererRebindService';
import { TransitionGuardSystem } from './TransitionGuardSystem';
import { getLoginVista } from '../runtime/login/LoginVista';
import { setRenderBudgetOverride, EDITOR_RENDER_BUDGET_OVERRIDE } from '@engine/1-kernel/core/PerformanceBudgets';

type RuntimeAppState = 'menu' | 'lobby' | 'starting' | 'in_game' | 'play_in_editor' | 'post_game';
type EngineMode = 'editor' | 'play';

interface ModeListenerRegistration {
  onEnterPlay: () => void;
  onEnterEditor: () => void;
}

interface MultiplayerGameStartPayload {
  map: string;
  mode: string;
  sessionId: string;
  late?: boolean;
}

const REPEATED_EDITOR_COMMAND_KEYS: ReadonlySet<string> = new Set(['k', 's', 'z', 'y', 'r']);

/**
 * What "host my character" hosts.
 *
 * THE CANONICAL ID, NOT A LITERAL. The server's `isAureliaFrontierMap` matches on the
 * substring `aurelia` rather than one exact string, so a typo here would not fail — it
 * would build a room under a map name nothing recognises, and the world would come up
 * empty with no error anywhere. Every site that CREATES a frontier uses this constant;
 * sites that CONSUME one keep using `isAureliaFrontierMap`, which is loose on purpose.
 */
const CHARACTER_HOST_MAP = AURELIA_FRONTIER_MAP_ID;

/**
 * The mode that map carries.
 *
 * THE RULE LIVES IN `@shared/contracts`, NOT HERE. `hostGameModeForMap` owns the answer
 * to "given this map, what mode is this room", and this file only asks it — because the
 * rule was written twice, here and in `ServerBrowser`'s host dialog, and two writers of
 * one answer is how the two ended up disagreeing: this one hardcoded `'ffa'` while the
 * other derived it correctly.
 *
 * `ServerBrowser` still carries its own inline copy, deliberately NOT pointed at this
 * helper yet. That copy also normalises whatever string its mode `<select>` hands it
 * (anything unknown → `ffa`), which is boundary behaviour this function refuses to do:
 * swallowing unknown input inside a helper every caller trusts is the black-hole shape.
 * Consolidating it needs a real type guard on the DOM read first, and that is a separate
 * change to a working path — recorded here so the remaining second writer is a decision
 * rather than an oversight.
 *
 * THE DISAGREEMENT WAS THE BUG. This path hardcoded `'ffa'` while building a room on
 * `CHARACTER_HOST_MAP`, so a hosted frontier advertised the wrong mode: the lobby header
 * read `MODE FFA` on a frontier, the server's round state carried that mode, and the
 * round ruleset the mode names came with it — a kill limit and a countdown clock over an
 * open world that has neither. A map that carries its own mode cannot be hosted with the
 * mode of a different map.
 *
 * A constant, and derived rather than written, for the same reason the map above is one:
 * if `CHARACTER_HOST_MAP` ever changes, the mode follows it instead of silently
 * disagreeing with it.
 */
const CHARACTER_HOST_MODE = hostGameModeForMap(CHARACTER_HOST_MAP);

/**
 * Seat cap for a player-hosted frontier.
 *
 * AND THE CAP IS NOT THE INTERESTING PART. This is a lobby-level admission number the
 * host advertises; how many players a server can actually carry is a separate question
 * answered by `RoomCapacity` on the server. Raised from the round ceiling of 16 because
 * a frontier is meant to be a populated world — a host who opens one and finds four
 * people in it has learned nothing about their build.
 */
const CHARACTER_HOST_MAX_PLAYERS = 64;

/**
 * Round defaults carried into a persistent room for the sake of the type.
 *
 * NOT sent as "no limit" in disguise. They are simply ignored: `advanceActiveRoundClock`
 * and `hasReachedKillLimit` both short-circuit on `persistent`, and `endRound` refuses
 * outright. See `HostedRoomConfig.persistent` for why a zero here would be actively wrong.
 */
const DEFAULT_ROUND_KILL_LIMIT = 10;
const DEFAULT_ROUND_DURATION_SEC = 180;

export function shouldSuppressRepeatedEditorCommand(event: KeyboardEvent): boolean {
  return event.repeat
    && (event.ctrlKey || event.metaKey)
    && REPEATED_EDITOR_COMMAND_KEYS.has(event.key.toLowerCase());
}

/**
 * Whether the engine hotkey strip (F1 menu / F2 control tower / F3 debug /
 * P editor-play) is rendered.
 *
 * DEVELOPER BUILDS ONLY, and this is a BUILD-time fold, not a runtime switch:
 * `process.env.NODE_ENV` is replaced textually by webpack's `mode`, so in a
 * production bundle the predicate is the literal `false` and the entire
 * `renderHotkeyHint()` subtree is dead-code-eliminated. A runtime flag would
 * be the opposite of what we want — the strip is chrome that only means
 * anything to someone working on the engine, and anything a player can flip
 * is chrome a player will see.
 *
 * The hotkeys themselves keep working in every build; only the advertisement
 * is gated. Same pattern as the diagnostics-hub gate in
 * `bootstrapClientRuntime.ts:504`.
 */
export function isDevHotkeyHintEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

interface UICompositionCoordinatorConfig {
  registerModeListener?: (listener: ModeListenerRegistration) => void | (() => void);
  shortcuts?: {
    undo?: () => void;
    redo?: () => void;
  };
  keyboard: {
    isInGame: () => boolean;
    isPlayInEditor?: () => boolean;
    canSwitchModes: () => boolean;
    setEngineMode: (mode: EngineMode) => void;
    requestPlayPointerCapture?: () => void;
  };
  rendererRebind?: {
    bindSceneRootToViewport: (sceneRootId: string, viewportId: string) => Promise<boolean>;
  };
  /** Re-bind the entity renderer to the live scene root. */
  rebindEditorVisuals?: () => void;
  /**
   * UI-002 pause-menu hooks. Invoked when Escape opens/closes the menu DURING a
   * live match so the runtime pauses the game loop and hides the first-person
   * viewmodel. Implemented by the bootstrap, which owns the world runtime; the
   * coordinator never reaches into the world itself.
   */
  pauseGameplay?: () => void;
  resumeGameplay?: () => void;
  inGamePanel: {
    client: MultiplayerClient;
  };
  /** Hide the gameplay HUD without closing the session. */
  hideGameplayHud?: () => void;
  /** Stop the verdant hub atmosphere (grass/fog/lake) when entering the editor. */
  stopVerdantAtmosphere?: () => void;
  mainMenu: {
    onFreeplay: (fromEditor?: boolean) => Promise<void> | void;
    onHorde: () => void;
    onDriftBomb: () => void;
    onLaunchMode?: (modeId: string, options: GameModeLaunchOptions) => void;
    /**
     * Voxel sandbox launch.
     *
     * Deliberately NOT routed through onLaunchMode: the slice has no map, no
     * round timer and no bot budget, it is a block world laid over a normal
     * freeplay session. Forcing it through the launch screen would mean
     * inventing three settings that do nothing.
     */
    onLaunchMinecraftSlice?: () => void | Promise<void>;
    /**
     * Editor -> play resume. Restores an already-built world from the in-memory
     * active world buffer instead of re-running the cold build.
     */
    resumeGameMode?: (modeId: string) => Promise<void> | void;
    onOpenModeInEditor?: (modeId: string, options: GameModeLaunchOptions) => Promise<void> | void;
    onQuickStart: () => void;
    onStartLevel: (levelId: string) => void;
    onExit: () => void;
    closeSessionForEditorTransition: () => void;
    restoreEditorWorldFromBuffer?: () => Promise<boolean> | boolean;
    /** Captures the currently generated world into the editor world buffer. */
    buildActiveWorldBuffer?: (reason: string) => Promise<{ success: boolean; reason?: string }>;
    builtInMaps: readonly string[];
    configureEditorFeatures: () => void;
    stopMusic: () => void;
    getHasActiveLevel: () => boolean;
    buildEditorPreviewLevel: () => Group | null;
    clearActiveLevel: () => void;
    buildBuiltInMap: (mapId: string) => Group | null;
    setActiveLevelGroup: (group: Group | null) => void;
    loadSavedMap: (name: string) => Promise<void>;
    saveMap: (name: string) => void;
    setEngineMode: (mode: EngineMode) => void;
    enableMultiplayerFeature: () => void;
    transitionState: (state: RuntimeAppState, reason: string) => void;
    getLevels: () => LevelMenuEntry[];
    getMaps: () => string[];
    getFeatures: () => { key: string; label: string; enabled: boolean }[];
    toggleFeature: (key: string) => void;
    configureFeatures: (config: Record<string, boolean>) => void;
    getAudioState: () => AudioMenuState;
    adjustAudio: (channel: AudioMenuChannel, delta: number) => void;
    toggleAudioMute: () => void;
    playUiSound: (kind: MenuUiSoundKind) => void;
    openDebug: () => void;
    onCustomize: () => void;
    onCustomizeExit: () => void;
    getCurrentMode: () => string;
    getCurrentGameMode: () => string | null;
    getGameModes: () => GameModeMenuEntry[];
    activateGameMode: (modeId: string) => void;
    getIdentityPanel: () => HTMLElement | null;
    getMenuIdentitySystem: () => import('./MenuIdentitySystem').MenuIdentitySystem | null;
    fetchServerCharacters: () => Promise<import('../../2-systems/gameplay/systems/frontier/FrontierContracts').ServerCharacterEntry[]>;
    deleteServerCharacter: (characterId: string) => Promise<boolean>;
    log: (message: string) => void;
  };
  serverBrowser: {
    httpUrl: string;
    wsUrl: string;
    client: MultiplayerClient;
    getMaps: () => string[];
    onClose: () => void;
    onGameStart: (data: MultiplayerGameStartPayload) => void;
    onHostLobby: (payload: {
      playerName: string;
      config: import('../../3-network/network/MultiplayerClient').HostedRoomConfig;
      wsUrl: string;
      httpUrl: string;
      backendFingerprint: string;
    }) => void;
    onJoinLobby: (payload: {
      playerName: string;
      roomId: string | null;
      wsUrl: string;
      httpUrl: string;
      backendFingerprint: string;
      allowLateJoin: boolean;
    }) => void;
    onPlayOnline: (payload: {
      playerName: string;
      wsUrl: string;
      httpUrl: string;
      backendFingerprint: string;
    }) => void;
  };
  dockLayout?: {
    setEditorMode: (active: boolean) => void;
    toggleCommandPalette?: () => void;
    destroy: () => void;
    getViewportLayer?: () => HTMLElement;
    getViewportBounds?: () => { width: number; height: number };
    getSlot?: (slot: 'left' | 'center' | 'right' | 'bottom' | 'topbar') => HTMLElement;
  };
}

export interface EditorOpenOptions {
  /** Keep the active generated level (the "OPEN IN EDITOR" handoff). */
  preserveActiveLevel?: boolean;
  /** Restore the last active world buffer (default true). Set false for a clean editor. */
  restoreFromBuffer?: boolean;
}

/**
 * Pure decision: does the editor restore the last active world buffer, or show
 * the neutral flat preview?
 *
 * The bug this prevents: "Map Editor" (no preserve) used to ALWAYS restore the
 * last active buffer — which could be the hub after a hub session — so
 * the editor opened on the hub and "Play" spawned the player there instead of in
 * a clean scene. Preserving the active level (handoff) or a clean editor
 * (`restoreFromBuffer: false`) both skip the restore.
 */
export function shouldRestoreEditorWorld(options: EditorOpenOptions): boolean {
  if (options.preserveActiveLevel === true) return false;
  if (options.restoreFromBuffer === false) return false;
  return true;
}

export class UICompositionCoordinator {
  private readonly config: UICompositionCoordinatorConfig;
  private readonly builtInMaps: Set<string>;
  private hideGameplayHudFn: (() => void) | null = null;
  private mainMenu: MainMenu | null = null;
  private mainMenuPromise: Promise<MainMenu> | null = null;
  private wantsMainMenuVisible = false;
  private serverBrowser: ServerBrowser | null = null;
  private serverBrowserPromise: Promise<ServerBrowser> | null = null;
  private inGameModePanelPromise: Promise<{ toggle(): void; destroy(): void; setCurrentMode(mode: InGamePlayerMode): void; attachClient(client: MultiplayerClient, isHost?: boolean): void; }> | null = null;
  private pendingInGameMode: InGamePlayerMode = 'play';
  // E11 (client): the last reduced glide view, fed from the authoritative
  // GlideState by the runtime and read by the HUD/avatar. Pure producer; the
  // runtime supplies the state + launch-key/air-height.
  private gliderView: GliderViewState = reduceGliderView(null, { holdingLaunchKey: false });
  // E6 (P6): last world-presence snapshot fed to the F8 overlay by the runtime.
  private worldPresence: WorldPresenceSnapshot = {
    cityBuildings: 0, waterBodies: 0, npcs: 0,
    mountsAvailable: false, gliderAvailable: false, mobMeshFactory: false,
    crossOriginIsolated: typeof globalThis !== 'undefined' && globalThis.crossOriginIsolated === true,
  };
  private pendingHostStatus = false;
  private suppressNextEscapeKeyupOpen = false;
  private pendingEscapeMenuOpen = false;
  private readonly transitionGuard = new TransitionGuardSystem();
  private readonly keyboardHandler: (event: KeyboardEvent) => void;
  private readonly keyupHandler: (event: KeyboardEvent) => void;
  private readonly pointerLockChangeHandler: () => void;
  private readonly toggleEditorPlayHandler: (event: Event) => void;
  private readonly hardResetHandler: () => void;
  private readonly spawnLibraryDragStartHandler: () => void;
  private readonly spawnLibraryDragEndHandler: () => void;
  private modeListenerDisposers: Array<() => void> = [];
  private editorContextDisposers: Array<() => void> = [];
  private currentDockRoot: HTMLElement | null = null;
  /**
   * Game mode of the current play session, used to resume the SAME mode when
   * the P toggle goes editor -> play. Tracked here because the toggle can fire
   * long after the launch entry point returned.
   */
  private activeGameModeId: string | null = null;

  constructor(config: UICompositionCoordinatorConfig) {
    this.config = config;
    this.builtInMaps = new Set(config.mainMenu.builtInMaps);
    this.keyboardHandler = (event: KeyboardEvent) => {
      // A focused text field owns its own keys. This check is FIRST and it is on the
      // event target, not on `document.activeElement`, because this handler is
      // registered in the CAPTURE phase (see the `addEventListener` call below) and
      // capture runs before the event reaches the field — so a field cannot protect
      // itself with `stopPropagation()`, and this predicate is the only thing that can.
      //
      // The `P` play/editor toggle below is the concrete casualty: it is a bare letter
      // key on a capture-phase window listener, so typing `p` into the developer
      // console tore the player out of the horde and into the editor. `escape` is
      // deliberately NOT exempted — the console's input handler closes on Escape
      // itself, and a global Escape that fires while typing is the same class of bug.
      if (isTextEntryTarget(event.target as Element | null)) {
        return;
      }

      const inEditorWorkspace = this.config.mainMenu.getCurrentMode() === 'editor';

      if (shouldSuppressRepeatedEditorCommand(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      if (inEditorWorkspace && (event.key === 'F1' || event.key === 'Escape')) {
        event.preventDefault();
        return;
      }

      const isCommandPalette = (event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K');
      if (isCommandPalette && (this.config.keyboard.canSwitchModes() || inEditorWorkspace)) {
        event.preventDefault();
        this.config.dockLayout?.toggleCommandPalette?.();
        return;
      }

      const isSave = (event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S');
      if (isSave && (this.config.keyboard.canSwitchModes() || inEditorWorkspace)) {
        event.preventDefault();
        this.config.mainMenu.log('[Editor] Save shortcut triggered (Ctrl/Cmd+S)');
        // Typed channel (4-runtime -> 4-runtime). `ui:hard-reset-input-stack`
        // below stays a window event: `InputRouter` listens for it from layer 1,
        // which may not import this context.
        getEditorRuntimeContext().requestSave();
        return;
      }

      const isUndo = (event.ctrlKey || event.metaKey) && (event.key === 'z' || event.key === 'Z');
      if (isUndo && (this.config.keyboard.canSwitchModes() || inEditorWorkspace)) {
        event.preventDefault();
        this.config.mainMenu.log('[Editor] Undo shortcut triggered (Ctrl/Cmd+Z)');
        this.config.shortcuts?.undo?.();
        return;
      }

      const isRedo = (event.ctrlKey || event.metaKey)
        && ((event.shiftKey && (event.key === 'z' || event.key === 'Z')) || event.key === 'y' || event.key === 'Y');
      if (isRedo && (this.config.keyboard.canSwitchModes() || inEditorWorkspace)) {
        event.preventDefault();
        this.config.mainMenu.log('[Editor] Redo shortcut triggered');
        this.config.shortcuts?.redo?.();
        return;
      }

      const isHardReset = (event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key === 'r' || event.key === 'R');
      if (isHardReset) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('ui:hard-reset-input-stack'));
        return;
      }

      if (event.key === 'Escape' && this.isMenuVisible()) {
        // Let MainMenu process Escape (back/hide), but do not reopen on keyup.
        this.suppressNextEscapeKeyupOpen = true;
        return;
      }
      // NOTE: opening the menu on Escape is deliberately NOT done here on keydown.
      // It lives in the window `keyup` handler below, which is pointer-lock aware.
      // Opening on keydown forced a `preventDefault()` that suppressed the
      // browser's own Escape→release-pointer-lock action, so the first press opened
      // a menu the player still could not click (pointer still captured) and the
      // second press was needed. The keyup handler opens after the lock is gone.
      if (event.key === 'F1') {
        event.preventDefault();
        this.toggleMainMenu();
      }
      if (isActionBindingActive(event, 'mode_panel') && this.config.keyboard.isInGame()) {
        event.preventDefault();
        void this.toggleInGameModePanel();
      }      if (isActionBindingActive(event, 'editor_toggle')) {
        event.preventDefault();
        if (event.repeat) {
          return;
        }
        if (this.config.inGamePanel?.client?.connected === true) {
          return;
        }
        void this.toggleEditorPlay();
        return;
      }

      // C key toggles the character stats sheet. Dispatched as a custom event so
      // CharacterStatsPanel can handle it regardless of input-stack propagation.
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
        && (event.key === 'c' || event.key === 'C')
        && this.config.keyboard.isInGame()) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('ui:toggle-character-stats'));
        return;
      }
    };

    this.keyupHandler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (this.suppressNextEscapeKeyupOpen) {
        this.suppressNextEscapeKeyupOpen = false;
        return;
      }
      // ESC can first release pointer lock at browser level; open menu on keyup
      // if gameplay is active and no menu is visible yet.
      if (!this.config.keyboard.isInGame()) return;
      if (this.isMenuVisible()) return;
      if (typeof document !== 'undefined' && document.pointerLockElement) {
        this.pendingEscapeMenuOpen = true;
        return;
      }
      this.pendingEscapeMenuOpen = false;
      this.show({ asPauseMenu: true });
    };

    this.pointerLockChangeHandler = () => {
      if (!this.pendingEscapeMenuOpen) {
        return;
      }
      if (!this.config.keyboard.isInGame()) {
        this.pendingEscapeMenuOpen = false;
        return;
      }
      if (this.isMenuVisible()) {
        this.pendingEscapeMenuOpen = false;
        return;
      }
      if (typeof document !== 'undefined' && document.pointerLockElement) {
        return;
      }
      this.pendingEscapeMenuOpen = false;
      this.show({ asPauseMenu: true });
    };

    this.toggleEditorPlayHandler = () => {
      void this.toggleEditorPlay();
    };
    this.hardResetHandler = () => {
      this.hardResetState('event');
    };
    this.spawnLibraryDragStartHandler = () => {
      this.setDockRootPointerEvents('none');
    };
    this.spawnLibraryDragEndHandler = () => {
      this.releaseDockRootPointerEvents();
    };

    window.addEventListener('keydown', this.keyboardHandler, true);
    window.addEventListener('keyup', this.keyupHandler, true);
    document.addEventListener('pointerlockchange', this.pointerLockChangeHandler, true);
    window.addEventListener('ui:toggle-editor-play', this.toggleEditorPlayHandler as EventListener);
    window.addEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    // Typed channels for the 4-runtime-only events. `ui:toggle-editor-play` and
    // `ui:hard-reset-input-stack` stay window events: `InputRouter` (layer 1)
    // listens for both and may not import an editor-layer context.
    this.editorContextDisposers.push(
      getEditorRuntimeContext().onSpawnLibraryDragStart(() => this.spawnLibraryDragStartHandler()),
    );
    this.editorContextDisposers.push(
      getEditorRuntimeContext().onSpawnLibraryDragEnd(() => this.spawnLibraryDragEndHandler()),
    );
    // Dev-only, and the bare `process.env.NODE_ENV` comparison is deliberate:
    // webpack's `mode` replaces it textually, so this branch folds to `false`
    // in a production bundle and the strip is dead-code-eliminated rather than
    // hidden by a runtime flag a player could flip. Same pattern as the
    // diagnostics-hub gate in `bootstrapClientRuntime.ts:504`.
    //
    // The strip itself is not a debug surface's UI — it ADVERTISES three of
    // them (F1 menu, F2 control tower, F3 debug panel) to whoever is sitting in
    // front of a player build. It renders for developers on a dev build and
    // for nobody on a shipped one; the keys still work in both.
    if (isDevHotkeyHintEnabled()) {
      this.renderHotkeyHint();
    }
    this.rebindSpawnLibraryDragDelegates();
    const disposeModeListener = this.config.registerModeListener?.({
      onEnterPlay: () => {
        this.config.dockLayout?.setEditorMode(false);
        this.hide();
      },
      onEnterEditor: () => {
        this.hide();
        this.releaseDockRootPointerEvents();
        this.config.dockLayout?.setEditorMode(true);
        this.rebindSpawnLibraryDragDelegates();
      },
    });
    if (typeof disposeModeListener === 'function') {
      this.modeListenerDisposers.push(disposeModeListener);
    }
  }

  startRuntimeUi(search: string, actions: Pick<DevAutostartActions, 'startLocalFreeplay' | 'startEngineShowcase' | 'startScriptedLevel' | 'startLaunchMode' | 'hostMultiplayer' | 'joinMultiplayer' | 'openEditor'>): void {
    this.prewarmPersistedServerBrowser();
    this.preloadMainMenu();
    const autoStartMode = new URLSearchParams(search).get('autostart');
    if (autoStartMode === 'driftbomb' || autoStartMode === 'driftbomb_debug') {
      return;
    }

    this.config.mainMenu.transitionState('menu', 'app_start');

    if (!search.includes('autostart=')) {
      return;
    }

    void import('../diagnostics/debug/devAutostart').then(({ runAutostartFromQuery }) => {
      runAutostartFromQuery(search, {
        hideMenu: () => this.hide(),
        showMenu: () => this.show(),
        startLocalFreeplay: actions.startLocalFreeplay,
        startEngineShowcase: actions.startEngineShowcase,
        startScriptedLevel: actions.startScriptedLevel,
        startLaunchMode: actions.startLaunchMode,
        hostMultiplayer: actions.hostMultiplayer,
        joinMultiplayer: actions.joinMultiplayer,
        // The autostart path bypassed `openMultiplayer`, which is the only
        // caller of `showServerBrowser` on the manual route. It must be opened
        // explicitly here or the lobby is invisible. The preset pre-fills the
        // host dialog rather than connecting, so the room is never created
        // invisibly behind the server list.
        showMultiplayerLobby: (preset) => (
          preset
            ? this.showHostDialogPreset(preset)
            : this.showServerBrowser()
        ),
        openEditor: () => this.openEditor(),
      });
    }).catch((error) => {
      console.error('[UICompositionCoordinator] Failed to load autostart helpers', error);
    });
  }

  show(options?: { asPauseMenu?: boolean }): void {
    // If the menu is already visible, avoid pushing a redundant show() that would
    // flash the DOM or confuse the state machine.
    if (this.mainMenu?.isVisible()) return;
    this.wantsMainMenuVisible = true;
    void this.ensureMainMenu().then((menu) => {
      if (this.wantsMainMenuVisible) {
        // UI-002: any menu opened while gameplay is active is a pause overlay, not
        // the front-end menu. Escape passes this explicitly; every other in-game
        // open (F1, autostart) inherits it from the input context, and the boot
        // menu — where `isInGame()` is false — still gets the vista backdrop.
        menu.show({ asPauseMenu: options?.asPauseMenu ?? this.config.keyboard.isInGame() });
      }
    }).catch((error) => {
      console.error('[UICompositionCoordinator] Failed to load MainMenu', error);
    });
  }

  preloadMainMenu(): void {
    void this.ensureMainMenu().catch((error) => {
      console.error('[UICompositionCoordinator] Failed to preload MainMenu', error);
    });
  }

  hide(): void {
    this.wantsMainMenuVisible = false;
    this.pendingEscapeMenuOpen = false;
    this.mainMenu?.hide();
  }

  toggleMainMenu(): void {
    if (!this.mainMenu) {
      if (this.wantsMainMenuVisible) {
        this.hide();
      } else {
        this.show();
      }
      return;
    }

    this.mainMenu.toggle();
    this.wantsMainMenuVisible = this.mainMenu.isVisible();
  }

  isMenuVisible(): boolean {
    return this.mainMenu?.isVisible() ?? this.wantsMainMenuVisible;
  }

  async showServerBrowser(): Promise<void> {
    const browser = await this.ensureServerBrowser();
    await browser.show();
  }

  /**
   * Opens the host dialog pre-filled, for the `?autostart=host` entry point.
   *
   * Not a convenience: the autostart path cannot call `hostLobby` itself. Doing
   * so connects the socket behind the server list, and the room it creates is
   * then invisible — the player presses "HOST GAME" and creates a second one.
   */
  async showHostDialogPreset(preset: {
    roomName?: string;
    map?: string;
    mode?: 'ffa' | 'horde' | 'drift_bomb';
    maxPlayers?: number;
    botCount?: number;
    killLimit?: number;
    roundDurationSec?: number;
  }): Promise<void> {
    const browser = await this.ensureServerBrowser();
    // The dialog is a child of the browser root, so the browser has to be
    // visible first or the dialog renders behind a hidden subtree.
    await browser.show();
    await browser.showHostDialogPreset(preset);
  }

  async reopenServerBrowserToList(status: string): Promise<void> {
    const browser = await this.ensureServerBrowser();
    await browser.reopenToServerList(status);
  }

  prewarmPersistedServerBrowser(): void {
    if (typeof window === 'undefined' || window.localStorage == null) return;
    if (window.localStorage.getItem('ps1-engine.serverBrowser.visible') === '1') {
      void this.ensureServerBrowser();
    }
  }

  getAutostartActions(): { hideMenu: () => void; showMenu: () => void } {
    return {
      hideMenu: () => this.hide(),
      showMenu: () => this.show(),
    };
  }

  setInGameMode(mode: InGamePlayerMode): void {
    this.pendingInGameMode = mode;
    void this.ensureInGameModePanel().then((panel) => {
      panel.setCurrentMode(mode);
    }).catch((error) => {
      console.error('[UICompositionCoordinator] Failed to update in-game mode panel state', error);
    });
  }

  attachInGameModePanelClient(hosted: boolean): void {
    this.pendingHostStatus = hosted;
    void this.ensureInGameModePanel().then((panel) => {
      panel.attachClient(this.config.inGamePanel.client, hosted);
    }).catch((error) => {
      console.error('[UICompositionCoordinator] Failed to attach multiplayer client to in-game mode panel', error);
    });
  }

  toggleInGameModePanel(): Promise<void> {
    return this.ensureInGameModePanel().then((panel) => {
      panel.toggle();
    }).catch((error) => {
      console.error('[UICompositionCoordinator] Failed to toggle in-game mode panel', error);
    });
  }

  destroy(): void {
    setRenderBudgetOverride(null);
    while (this.modeListenerDisposers.length > 0) {
      this.modeListenerDisposers.pop()?.();
    }
    while (this.editorContextDisposers.length > 0) {
      this.editorContextDisposers.pop()?.();
    }
    window.removeEventListener('keydown', this.keyboardHandler, true);
    window.removeEventListener('keyup', this.keyupHandler, true);
    document.removeEventListener('pointerlockchange', this.pointerLockChangeHandler, true);
    window.removeEventListener('ui:toggle-editor-play', this.toggleEditorPlayHandler as EventListener);
    window.removeEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    this.detachSpawnLibraryDragDelegates();
    this.mainMenu?.destroy();
    this.serverBrowser?.destroy();
    document.getElementById('engine-hotkey-hint')?.remove();
    void this.ensureInGameModePanel().then((panel) => {
      panel.destroy();
    }).catch(() => {
      // Ignore lazy panel teardown failures during unload.
    });
    this.transitionGuard.destroy();
    this.config.dockLayout?.destroy();
  }

  private setDockRootPointerEvents(value: 'none' | 'auto'): void {
    if (typeof document === 'undefined') {
      return;
    }
    const root = document.querySelector('.editor-dock-layout') as HTMLElement | null;
    if (!root) {
      return;
    }
    root.style.pointerEvents = value;
  }

  /**
   * Drops the inline override and hands the dock back to its stylesheet value.
   *
   * `setDockRootPointerEvents('auto')` looked like the obvious counterpart to the
   * drag-start call, but it is not: the stylesheet already declares
   * `pointer-events: none` on `.editor-dock-layout`, and an INLINE `auto` beats
   * that. So the first prefab drag permanently promoted the full-viewport dock
   * root to a hit target — a `position: fixed; inset: 0` element covering the
   * whole window, sitting above the canvas at z-index 1200. Every subsequent
   * viewport click then resolved to the dock root instead of the canvas.
   *
   * That is the same class of bug the center-slot fix removed one layer up, and
   * it was still live: `openEditor()` and the editor-mode listener also write an
   * inline `auto`, so the state persisted across mode switches too.
   */
  private releaseDockRootPointerEvents(): void {
    if (typeof document === 'undefined') {
      return;
    }
    const root = document.querySelector('.editor-dock-layout') as HTMLElement | null;
    if (!root) {
      return;
    }
    root.style.removeProperty('pointer-events');
  }

  private rebindSpawnLibraryDragDelegates(): void {
    const nextDockRoot = this.resolveDockRoot();
    if (nextDockRoot === this.currentDockRoot) {
      return;
    }

    this.detachSpawnLibraryDragDelegates();
    this.currentDockRoot = nextDockRoot;
    // The dock-root listeners that used to be attached here were dead: both
    // dispatchers emitted on `window`, and an event dispatched on `window` does
    // not propagate down to an element. The typed channel replaced them.
  }

  private detachSpawnLibraryDragDelegates(): void {
    // No element listeners to remove: see `attachSpawnLibraryDragDelegates`.
    this.currentDockRoot = null;
  }

  private resolveDockRoot(): HTMLElement | null {
    const fromLayout = this.config.dockLayout?.getSlot?.('topbar')?.closest('.editor-dock-layout') as HTMLElement | null | undefined;
    if (fromLayout) {
      return fromLayout;
    }
    if (typeof document === 'undefined') {
      return null;
    }
    return document.querySelector('.editor-dock-layout') as HTMLElement | null;
  }

  private async ensureMainMenu(): Promise<MainMenu> {
    if (this.mainMenu) return this.mainMenu;
    if (!this.mainMenuPromise) {
      this.mainMenuPromise = import('./MainMenu').then(({ MainMenu }) => {
        const menu = new MainMenu({ showOnCreate: false });
        this.configureMainMenu(menu);
        this.mainMenu = menu;
        if (this.wantsMainMenuVisible) {
          menu.show();
        }
        return menu;
      }).catch((error) => {
        this.mainMenuPromise = null;
        throw error;
      });
    }
    return this.mainMenuPromise;
  }

  private configureMainMenu(menu: MainMenu): void {
    // The backdrop is constructed by `bootstrapClientRuntime` and this coordinator never
    // sees it, so the menu is given a setter rather than the vista itself. `null` at call
    // time is expected — the vista is built later in the boot — which is why the menu
    // resolves it on every call instead of capturing whatever existed now.
    menu.setBackdropComposition((composition) => {
      getLoginVista()?.setComposition(composition);
    });
    // UI-002: an in-game Escape pause delegates the loop pause + viewmodel hide to
    // the boot layer through these handlers, keeping the menu free of world refs.
    menu.setPauseHandlers(
      () => this.config.pauseGameplay?.(),
      () => this.config.resumeGameplay?.(),
    );
    menu.onFreeplay(() => {
      this.primeGameplayPointerCapture();
      this.config.mainMenu.onFreeplay();
    });
    menu.onHorde(() => {
      this.primeGameplayPointerCapture();
      this.config.mainMenu.onHorde();
    });
    menu.onDriftBomb(() => {
      this.primeGameplayPointerCapture();
      this.config.mainMenu.onDriftBomb();
    });
    menu.onLaunchMinecraftSlice(() => {
      this.primeGameplayPointerCapture();
      void this.config.mainMenu.onLaunchMinecraftSlice?.();
    });
    menu.onLaunchMode((modeId, options) => {
      this.activeGameModeId = modeId;
      this.primeGameplayPointerCapture();
      if (this.config.mainMenu.onLaunchMode) {
        this.config.mainMenu.onLaunchMode(modeId, options);
        return;
      }
      switch (modeId) {
        case 'freeplay': this.config.mainMenu.onFreeplay(); break;
        case 'horde': this.config.mainMenu.onHorde(); break;
        case 'drift_bomb': this.config.mainMenu.onDriftBomb(); break;
      }
    });
    menu.onQuickStart(() => {
      this.primeGameplayPointerCapture();
      this.config.mainMenu.onQuickStart();
    });
    menu.onStartLevel((levelId) => {
      this.primeGameplayPointerCapture();
      this.config.mainMenu.onStartLevel(levelId);
    });
    menu.onOpenEditor(() => {
      void this.openEditor();
    });
    menu.onOpenModelBuilder(() => {
      void (async () => {
        await this.openEditor();
        // Switch the bottom dock to the Model Builder tab so the entry does
        // not just re-open the default Spawn Library view.
        window.setTimeout(() => {
          const btns = Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
          const tab = btns.find((b) => (b.textContent || '').trim() === 'Model Builder');
          if (tab) tab.click();
        }, 50);
      })();
    });
    // "OPEN IN EDITOR" on a generated world (e.g. Aurelia Frontier) must build
    // the world, capture it into the editor buffer, and only then switch to the
    // editor. Without this registration the callback stays null and the mode is
    // left half-launched, which surfaces as a black screen.
    menu.onOpenModeInEditor((modeId, options) => {
      void this.openGeneratedModeInEditor(modeId, options);
    });
    menu.onOpenMultiplayer(() => {
      this.openMultiplayer();
    });
    // The character screen's HOST action. Deliberately NOT routed through
    // `showServerBrowser()`: the browser is a room list, and a player who has just made a
    // character wants a frontier, not a list of frontiers somebody else chose. This calls
    // the same `onHostLobby` the browser's own button calls, so there is one host path
    // and one place that knows how a room is made.
    //
    // `playerName` is the character's name, not a `Host_xxxx` handle. That was a genuine
    // gap: the sheet's name was written to storage and read by nothing, so a hosted
    // frontier listed its host as `Host_a3f1` next to a character called Vaelen.
    //
    // THE BROWSER MUST EXIST BEFORE THE SOCKET OPENS. The lobby the host is supposed
    // to land in is rendered by `ServerBrowser._renderLobby`, and the listener that
    // triggers it (`connected` → reveal) is registered in the ServerBrowser
    // CONSTRUCTOR — which is lazy. This path deliberately skips `showServerBrowser()`
    // (the host wants a frontier, not the room list), but that skip also used to skip
    // the construction, so the host's JOIN_ACK had no UI consumer: menu hidden,
    // engine in `lobby` state, no level built — a grey viewport, and a room the
    // host could see only from a second browser. Constructing is not showing: the
    // constructor leaves the root hidden, so the list never flashes; the incoming
    // JOIN_ACK reveals the lobby directly. The `await` matters because the chunk is
    // lazy-imported — firing `hostLobby` before it lands races a fast connection
    // (the exact race devAutostart.ts documents for `?autostart=host`).
    menu.onHostCharacter((profile) => {
      const { wsUrl, httpUrl } = this.config.serverBrowser;
      void (async () => {
        await this.ensureServerBrowser();
        this.config.serverBrowser.onHostLobby({
          playerName: profile.name,
          config: {
            name: `${profile.name}'s Frontier`,
            map: CHARACTER_HOST_MAP,
            mode: CHARACTER_HOST_MODE,
            // A world, not a match. `persistent` rather than zeroed limits, because the
            // server clamps those — `Math.max(1, Math.min(100, 0))` is 1 and
            // `Math.max(30, 0)` is 30, so a "no limit" sent as a zero arrives as "one kill
            // and thirty seconds", and `endRound` destroys the frontier with it.
            persistent: true,
            // Carried, and ignored for a persistent room. They still have to be numbers,
            // because `HostedRoomConfig` has no way to express "unset" for them without
            // making every existing caller optional, and nothing reads them server-side
            // when `persistent` is set.
            killLimit: DEFAULT_ROUND_KILL_LIMIT,
            roundDurationSec: DEFAULT_ROUND_DURATION_SEC,
            maxPlayers: CHARACTER_HOST_MAX_PLAYERS,
            botCount: 0,
          },
          wsUrl,
          httpUrl,
          // The same fingerprint `ServerBrowser` builds from the two URLs it resolved. It
          // is how the client and server agree they are talking to the same deployment,
          // and leaving it out would silently host on a backend the player did not choose.
          backendFingerprint: `${httpUrl}|${wsUrl}`,
        });
      })();
    });
    menu.onJoinCharacter((profile) => {
      const { wsUrl, httpUrl } = this.config.serverBrowser;
      void (async () => {
        // Constructed, not shown — the same "constructing is not showing" rule
        // `onHostCharacter` follows. JOIN_ACK has no UI consumer otherwise, and
        // the room list must never flash in a flow whose whole point is that it
        // skips the lobby.
        await this.ensureServerBrowser();
        this.config.serverBrowser.onPlayOnline({
          playerName: profile.name,
          wsUrl,
          httpUrl,
          backendFingerprint: `${httpUrl}|${wsUrl}`,
        });
      })();
    });
    menu.onLoadMap((name) => {
      void this.loadMap(name);
    });
    menu.onSaveMap((name) => {
      this.config.mainMenu.saveMap(name);
      this.config.mainMenu.log(`[App] Saved map: ${name}`);
    });
    menu.onExit(() => {
      this.config.mainMenu.onExit();
    });
    menu.setLevelProvider(this.config.mainMenu.getLevels);
    menu.setMapListProvider(this.config.mainMenu.getMaps);
    menu.setFeatureProvider(this.config.mainMenu.getFeatures);
    menu.setFeatureToggle(this.config.mainMenu.toggleFeature);
    menu.setFeatureConfigure((config) => {
      this.config.mainMenu.configureFeatures(config);
      this.config.mainMenu.log('[App] Feature preset applied & saved');
    });
    menu.setAudioStateProvider(this.config.mainMenu.getAudioState);
    menu.setAudioAdjust(this.config.mainMenu.adjustAudio);
    menu.setAudioToggleMute(this.config.mainMenu.toggleAudioMute);
    menu.setUiSoundPlayer(this.config.mainMenu.playUiSound);
    menu.setOpenDebug(this.config.mainMenu.openDebug);
    menu.setCurrentModeProvider(this.config.mainMenu.getCurrentMode);
    menu.setCurrentGameModeProvider(this.config.mainMenu.getCurrentGameMode);
    menu.setGameModeProvider(this.config.mainMenu.getGameModes);
    menu.setGameModeActivate(this.config.mainMenu.activateGameMode);
    menu.setIdentityPanel(this.config.mainMenu.getIdentityPanel());
    menu.setMenuIdentitySystem(this.config.mainMenu.getMenuIdentitySystem());
    menu.setCharacterServerProvider(this.config.mainMenu.fetchServerCharacters);
    menu.setCharacterDeleteProvider(this.config.mainMenu.deleteServerCharacter);
  }

  /**
   * Generates a procedural mode's world, captures it into the editor world
   * buffer, and then enters the editor with that world loaded.
   *
   * Order matters: `openEditor()` calls `clearActiveLevel()`, so the buffer must
   * be captured while the generated level is still alive. Restoring the
   * generated geometry into the editor would rebuild thousands of instanced
   * props, so the buffer is captured as data and the static level group is
   * dropped in favour of the editor's own representation.
   */
  public async openGeneratedModeInEditor(modeId: string, options: GameModeLaunchOptions): Promise<void> {
    this.transitionGuard.arm(500);
    try {
      this.config.mainMenu.log(`[App] Generating ${modeId} for editor handoff`);
      if (this.config.mainMenu.onLaunchMode) {
        this.config.mainMenu.onLaunchMode(modeId, options);
      }
      // onLaunchMode is synchronous at the call site but the world build and
      // inventory init are async, so yield until the level group exists.
      await this.waitForGeneratedLevel();

      const captured = await (this.config.mainMenu.buildActiveWorldBuffer?.('open_mode_in_editor')
        ?? Promise.resolve({ success: false }));
      this.config.mainMenu.log(`[App] Editor handoff capture: ${captured?.success ? 'ok' : 'failed'}`);
      await this.openEditor({ preserveActiveLevel: true });
    } catch (error) {
      this.config.mainMenu.log(`[App] Editor handoff failed: ${String(error)}`);
      throw error;
    } finally {
      this.transitionGuard.releaseInputLock();
    }
  }

  /** Polls briefly for the generated level to finish building. */
  private async waitForGeneratedLevel(timeoutMs = 4000): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (this.config.mainMenu.getHasActiveLevel()) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    return this.config.mainMenu.getHasActiveLevel();
  }

  /** Installed by the runtime overlay coordinator to hide the gameplay HUD. */
  setGameplayHudHider(fn: (() => void) | null): void {
    this.hideGameplayHudFn = fn;
  }

  // ─── E11 (client): glide view ───────────────────────────────────────────────
  /**
   * Feeds the authoritative GlideState (from the server/netcode) plus the local
   * launch-key/air-height into the pure reducer; the HUD/avatar read
   * getGliderView(). The runtime calls this each frame (or on state change).
   */
  setGlideState(state: { isGliding: boolean; sinkRateMs: number; forwardSpeedMs: number; timeMs: number; staminaRemaining: number } | null, options: { holdingLaunchKey: boolean }): void {
    this.gliderView = reduceGliderView(state, options);
  }

  /** Current reduced glide view (isGliding / hudText / staminaText / showLaunchHint). */
  getGliderView(): GliderViewState {
    return this.gliderView;
  }

  // ─── E6 (P6): world presence (F8 overlay) ──────────────────────────────────
  /** Feeds the live presence snapshot; the F8 overlay reads getWorldPresenceReport(). */
  setWorldPresenceSnapshot(snapshot: WorldPresenceSnapshot): void {
    this.worldPresence = snapshot;
  }

  /** Report against the default frontier-hub expectations (ok + named missing). */
  getWorldPresenceReport(): WorldPresenceReport {
    return checkWorldPresence(this.worldPresence);
  }

  public async openEditor(options: { preserveActiveLevel?: boolean; restoreFromBuffer?: boolean } = {}): Promise<void> {
    this.transitionGuard.arm(500);
    // Play → Editor: level time ends here. The loop itself is NOT stopped —
    // the editor viewport renders through it — so the freeze is the time
    // scale (below) plus this reset: no level timer may carry play time
    // into the editor or back into the next play session (which re-enters
    // through `buildMatchLevel`'s reset + mount-time start regardless).
    levelClock.reset();
    // The verdant atmosphere is a play-time layer: grass, fireflies, lake fog.
    // In the editor it is expensive, resets fog on movement, and hides the lake
    // the player is trying to edit. Remove it for the editor session.
    this.config.stopVerdantAtmosphere?.();
    // The editor flycam is not a gameplay camera: rebasing it snaps the view
    // back to the spawn and reads as "the editor teleported me". Re-enabled on
    // editor→play and on exit.
    OriginRebaseSystem.setOriginRebaseEnabled(false);
    const t0 = performance.now();
    try {
      const preserve = options.preserveActiveLevel === true;
      // The editor is a frozen diorama: gameplay updates (mobs, player movement,
      // combat) must not run while the player is placing objects. Time scale 0
      // stops them without tearing down the generated level.
      Engine.setEngineTimeScale(0);
    // The editor scene (placed objects + terrain + gizmo + thumbnails) has far
    // more shadow casters than the gameplay budget of 400, so the PS1 pipeline
    // threw RenderBudgetExceededError every frame. The material budget was
    // already raised for the editor; raise the shadow-caster ceiling too.
    // Restored on destroy().
    setRenderBudgetOverride(EDITOR_RENDER_BUDGET_OVERRIDE);
      // Stop the player controller and tell the frontier director to stand
      // down: this hides quest/gold/affiliation/compass and despawns packs,
      // but it does NOT clear the generated level. Without it the player keeps
      // shooting/zooming and the HUD stays over the editor.
      Engine.getPlayController()?.disable();
      const weaponPresentation = Engine.getWeaponPresentationSystem();
      weaponPresentation?.setAds(false);
      weaponPresentation?.clearTracers();
      weaponPresentation?.setViewModelVisible(false);
      gameBus.emit('gameModeEnded', { modeName: 'aurelia_frontier', winnerId: null, reason: 'editor' });
      // Hide the local player avatar: the editor flycam owns the camera, and a
      // third-person avatar standing in front of it reads as "spawned in as the
      // player with the editor UI on top".
      const sceneForAvatar = Engine.getEngineScene();
      sceneForAvatar?.traverse((object) => {
        if (object.userData?.isLocalPlayerAvatar) object.visible = false;
      });
      // Coming from live gameplay, clear runtime session first so editor opens with a clean state.
      // When the caller wants to keep the generated level (the Aurelia frontier
      // handoff), do NOT close the session: that would clear the terrain and
      // leave the editor's empty default map. Hide the gameplay HUD instead and
      // switch the input context below.
      if (!preserve && this.config.keyboard.isInGame()) {
        this.config.mainMenu.closeSessionForEditorTransition();
        this.hide();
      }
      if (preserve) {
        // Remove a leftover editor_preview flat map: it is a previous editor
        // session's default ground, and it would paint over the generated
        // terrain we are deliberately keeping.
        const scene = Engine.getEngineScene();
        const preview = scene?.getObjectByName('editor_preview');
        preview?.removeFromParent();
        (this.hideGameplayHudFn ?? this.config.hideGameplayHud)?.();
        this.hide();
      }
      this.releaseDockRootPointerEvents();
      this.config.mainMenu.configureEditorFeatures();
      this.config.mainMenu.stopMusic();
      const t1 = performance.now();
      if (!preserve) {
        const restoreFromBuffer = this.shouldRestoreBuffer(options);
        const restoredFromBuffer = restoreFromBuffer
          ? await (this.config.mainMenu.restoreEditorWorldFromBuffer?.() ?? Promise.resolve(false))
          : false;
        const t2 = performance.now();
        if (!restoredFromBuffer) {
          // No buffered world to restore (or the caller asked for a clean editor):
          // show the neutral flat preview instead of a stale/hub world.
          this.config.mainMenu.setActiveLevelGroup(this.config.mainMenu.buildEditorPreviewLevel());
        }
      }
      const t3 = performance.now();
      this.rebindSpawnLibraryDragDelegates();
      await this.config.rendererRebind?.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
      if (preserve) {
        // The generated level was kept, so the entity renderer was never
        // rebound by restoreEditorWorldFromBuffer. Without this, spawn-library
        // placement writes into the gameplay scene root and the placed object is
        // in the hierarchy but not the viewport.
        this.config.rebindEditorVisuals?.();
      }
      const t4 = performance.now();
      // Show the dock/toolbar only after the scene root is rebound so the
      // toolbar does not pop in mid-transition while the world is still
      // restoring.
      //
      // NOTE: an `EditorMenu.open()` fallback was tried here and REVERTED. The
      // dock is absent in this tree, so the fallback made the LEGACY menu the
      // spawn surface — a different library with different drag/drop
      // positioning, which read as "dragging in is misplaced". Which surface is
      // authoritative is a product decision, not a fallback.
      this.config.dockLayout?.setEditorMode(true);
      const t5 = performance.now();

      this.config.keyboard.setEngineMode('editor');
      this.config.mainMenu.setEngineMode('editor');
      this.config.mainMenu.log(`[App] Editor mode entered in ${(t5 - t0).toFixed(0)}ms (preserve=${preserve}, restore=${(t3 - t1).toFixed(0)}ms, rebind=${(t4 - t3).toFixed(0)}ms, show=${(t5 - t4).toFixed(0)}ms)`);
    } finally {
      this.transitionGuard.releaseInputLock();
    }
  }

  private primeGameplayPointerCapture(): void {
    this.config.keyboard.requestPlayPointerCapture?.();
  }

  /**
   * Decides whether the editor should show the restored active world buffer or
   * fall back to the neutral flat preview.
   *
   * The bug this prevents: "Map Editor" (no preserve) used to ALWAYS restore the
   * last active buffer — which could be the hub after a hub session — so
   * the editor opened on the hub and "Play" spawned the player there instead of
   * in a clean scene. When the caller asked for a clean editor
   * (`restoreFromBuffer: false`), or the buffer restore failed and no level is
   * active, we build the neutral preview.
   */
  private shouldRestoreBuffer(options: EditorOpenOptions): boolean {
    return shouldRestoreEditorWorld(options);
  }

  /**
   * True when the current session is one of the play-only frontier modes, read
   * from the ENGINE's game mode (authoritative, every launch path writes it via
   * `activateGameMode`) with a fallback to the remembered id for hosts that do
   * not provide it, plus a belt-and-suspenders check for a live frontier
   * multiplayer session when the engine mode has momentarily not settled (a
   * reconnect or a mode flicker mid-session).
   *
   * WHY NOT `activeGameModeId` ALONE: that field is only written by
   * `menu.onLaunchMode`, but several launch paths enter the runtime directly
   * (`startLaunchMode` / `startMultiplayerMatch` / `resumeGameMode`) and never
   * touch it. After one of those — in particular the shared-hub / multiplayer
   * frontier join, which lands through `runMultiplayerMatchLaunch` — it can be
   * stale or null while the ENGINE is plainly in the frontier mode. The P
   * toggle then failed to recognise the play-only mode and fell through to
   * `openEditor()`, which restores the frontier buffer into the editor and
   * shows the generated world WITH its zone rings and spawner gizmos.
   *
   * `getCurrentGameMode()` reads the engine's own `game.mode`, which every
   * launch path writes (`activateGameMode`), so it is authoritative. The
   * remembered id stays as a fallback for hosts that do not provide it.
   */
  private isPlayOnlyFrontierMode(): boolean {
    const engineMode = this.config.mainMenu.getCurrentGameMode?.() ?? null;
    if (engineMode === 'aurelia_frontier' || engineMode === 'aurelia_hub') return true;
    try {
      if (this.config.inGamePanel?.client?.isFrontierSessionActive?.() === true) return true;
    } catch {
      // the MP client may not be constructed in every host; fall through
    }
    return false;
  }

  private async toggleEditorPlay(): Promise<void> {
    if (this.config.inGamePanel?.client?.connected === true) {
      return;
    }
    if (this.transitionGuard.isActive()) {
      return;
    }

    // The frontier and the persistent hub are play-only gamemodes: the editor
    // has no authoring surface for a procedurally generated world, so the P
    // toggle is disabled while one is active. Pressing P does nothing — the
    // player stays in play. The mode is read from the ENGINE (see
    // `isPlayOnlyFrontierMode`), not from a field that some launch paths never
    // update, so the toggle cannot be slipped past by a stale value.
    if (this.isPlayOnlyFrontierMode()) {
      this.config.mainMenu.log('[App] Editor toggle blocked: the Aurelia frontier/hub is play-only');
      return;
    }

    const currentlyInGame = this.config.keyboard.isInGame();
    const inPlayInEditor = this.config.keyboard.isPlayInEditor?.() === true;
    const menuVisible = this.isMenuVisible();
    this.config.mainMenu.log(`[App] Toggle Editor/Play key received (inGame=${currentlyInGame}, menuVisible=${menuVisible})`);

    if (menuVisible && !currentlyInGame && !inPlayInEditor) {
      return;
    }

    if (menuVisible && currentlyInGame) {
      this.hide();
    }

    this.transitionGuard.arm(500);

    try {
      this.config.mainMenu.log(`[App] Toggle Editor/Play requested (inGame=${currentlyInGame}, playInEditor=${inPlayInEditor})`);
      if (currentlyInGame) {
        // Going to editor - move canvas into center slot
        await this.openEditor();
      } else {
        // Hiding the menu restores the current (still editor) input context.
        // Do that before capture so it cannot release the P gesture's lock.
        Engine.setEngineTimeScale(1);
        Engine.getPlayController()?.enable();
        const weaponPresentation = Engine.getWeaponPresentationSystem();
        weaponPresentation?.setViewModelVisible(true);
        gameBus.emit('gameModeStarted', { modeName: 'aurelia_frontier' });
        const sceneForAvatar = Engine.getEngineScene();
        sceneForAvatar?.traverse((object) => {
          if (object.userData?.isLocalPlayerAvatar) object.visible = true;
        });
        this.hide();
        // Reparent synchronously before capture: moving a locked canvas drops
        // its lock. Request within the P gesture, without waiting for the
        // bind's asynchronous layout flush; launch still awaits layout below.
        const viewportReady = this.config.rendererRebind?.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID);
        this.primeGameplayPointerCapture();
        await viewportReady;
        this.config.dockLayout?.setEditorMode(false);
        // Resume the mode that is actually in play, not a generic freeplay.
        // Routing this through onFreeplay() unconditionally re-entered
        // "LOCAL FREEPLAY", so leaving Aurelia and pressing P again silently
        // downgraded the session to the flat test arena. resumeGameMode also
        // restores the world from the in-memory buffer instead of re-running
        // the staged cold build, which is what made the toggle feel slow.
        const currentMode = this.config.mainMenu.getCurrentGameMode?.() ?? this.activeGameModeId;
        if (currentMode && currentMode !== 'freeplay') {
          await this.config.mainMenu.resumeGameMode?.(currentMode);
        } else {
          await this.config.mainMenu.onFreeplay(true);
        }
      }
    } catch (error) {
      throw error;
    } finally {
      this.transitionGuard.releaseInputLock();
    }
  }

  private hardResetState(source: 'keyboard' | 'event'): void {
    if (typeof document !== 'undefined' && typeof document.exitPointerLock === 'function' && document.pointerLockElement) {
      document.exitPointerLock();
    }

    this.transitionGuard.releaseInputLock();
    this.releaseDockRootPointerEvents();
    this.config.keyboard.setEngineMode('editor');
    this.config.mainMenu.setEngineMode('editor');
    // Ensure the flycam is live on the FIRST editor open. The mode manager's
    // initial mode is already 'editor', so `applyMode` early-returns and the
    // `onEnterEditor → editorController.enable()` listener never fires — the
    // flycam only came alive after a play→editor cycle (which does fire it).
    Engine.getEditorController()?.enable();
    this.config.dockLayout?.setEditorMode(true);
    this.config.mainMenu.log(`[App] Input stack hard reset (${source})`);
  }

  private async loadMap(name: string): Promise<void> {
    // Block all input for the entire level transition: the old level is being
    // torn down and the new one built, and a player driving into a half-built
    // level is exactly the fall-through-ground class of bug.
    const inputRouter = Engine.getInputRouter();
    inputRouter?.setLoadingContext(true);
    try {
      // Dispose the previous level before loading anything, so geometries,
      // materials and listeners from the old level do not survive into the new
      // one. This runs for both built-in and saved-map paths.
      this.config.mainMenu.clearActiveLevel();
      // Guard the scene swap so the shell/toolbar fade and input is blocked
      // during the entire level transition (parity with openEditor/toggleEditorPlay).
      this.transitionGuard.arm(500);
      try {
        if (this.builtInMaps.has(name)) {
          this.config.mainMenu.stopMusic();
          this.config.mainMenu.setActiveLevelGroup(this.config.mainMenu.buildBuiltInMap(name));
          this.config.mainMenu.setEngineMode('editor');
          this.config.mainMenu.log(`[App] Built-in map loaded: ${name}`);
          return;
        }

        await this.config.mainMenu.loadSavedMap(name);
        this.config.mainMenu.setEngineMode('editor');
        this.config.mainMenu.log(`[App] Loaded map: ${name}`);
      } finally {
        this.transitionGuard.releaseInputLock();
      }
    } finally {
      inputRouter?.setLoadingContext(false);
    }
  }

  private openMultiplayer(): void {
    // Hide MainMenu FIRST to ensure clean transition
    this.mainMenu?.hide();

    // Force a fresh multiplayer entry state so stale reconnect attempts or
    // persisted browser visibility cannot auto-attach to an old session.
    try {
      this.config.serverBrowser.client.disconnect();
    } catch (error) {
      console.warn('[UICompositionCoordinator] Failed to disconnect stale multiplayer session', error);
    }
    if (typeof window !== 'undefined' && window.localStorage != null) {
      window.localStorage.setItem('ps1-engine.serverBrowser.visible', '0');
    }
    
    // Initialize game world for multiplayer lobby display
    this.config.mainMenu.enableMultiplayerFeature();
    this.config.mainMenu.stopMusic();
    
    // Transition to lobby state for multiplayer
    this.config.mainMenu.transitionState('lobby', 'open_multiplayer');
    
    // Now show the server browser with initialized game world behind it
    void this.showServerBrowser();
  }

  private async ensureServerBrowser(): Promise<ServerBrowser> {
    if (this.serverBrowser) return this.serverBrowser;
    if (!this.serverBrowserPromise) {
      this.serverBrowserPromise = import('./ServerBrowser').then(({ ServerBrowser }) => {
        const browser = new ServerBrowser(
          {
            httpUrl: this.config.serverBrowser.httpUrl,
            wsUrl: this.config.serverBrowser.wsUrl,
            hostLobby: this.config.serverBrowser.onHostLobby,
            joinLobby: this.config.serverBrowser.onJoinLobby,
          },
          this.config.serverBrowser.client,
        );
        browser.setMapsProvider(this.config.serverBrowser.getMaps);
        browser.onClose(() => {
          this.config.serverBrowser.onClose();
        });
        browser.onGameStart((data) => {
          this.config.serverBrowser.onGameStart(data);
        });
        this.serverBrowser = browser;
        return browser;
      }).catch((error) => {
        this.serverBrowserPromise = null;
        throw error;
      });
    }
    return this.serverBrowserPromise;
  }

  private async ensureInGameModePanel(): Promise<{ toggle(): void; destroy(): void; setCurrentMode(mode: InGamePlayerMode): void; attachClient(client: MultiplayerClient, isHost?: boolean): void; }> {
    if (!this.inGameModePanelPromise) {
      this.inGameModePanelPromise = import('./InGameModePanel').then(({ InGameModePanel }) => {
        const panel = new InGameModePanel();
        panel.setCurrentMode(this.pendingInGameMode);
        panel.attachClient(this.config.inGamePanel.client, this.pendingHostStatus);
        return panel;
      }).catch((error) => {
        this.inGameModePanelPromise = null;
        throw error;
      });
    }
    return this.inGameModePanelPromise;
  }

  /**
   * The engine hotkey strip.
   *
   * It used to be one `<p>` of inline-styled text written into `#ui` — a layer
   * the bootloader sets to `display: none` as soon as the runtime comes up. The
   * hint was therefore invisible for the entire time it was meant to be useful,
   * and the styling (11px, `sans-serif`) was not the engine's anyway.
   *
   * It is a real element now, on the OGUI scale, with proper key caps. It is
   * non-interactive: `pointer-events: none` keeps it from ever intercepting a
   * click meant for the world.
   */
  private renderHotkeyHint(): void {
    if (typeof document === 'undefined') return;

    const existing = document.getElementById('engine-hotkey-hint');
    if (existing) existing.remove();

    const container = document.createElement('div');
    container.id = 'engine-hotkey-hint';
    Object.assign(container.style, {
      position: 'fixed',
      bottom: '2px',
      left: '50%',
      transform: 'translateX(-50%)',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '0 8px',
      zIndex: '8990',
      fontFamily: OGUI.font,
      fontSize: '9px',
      letterSpacing: '1px',
      color: OGUI.textDim,
      userSelect: 'none',
      pointerEvents: 'none',
      whiteSpace: 'nowrap',
    });

    const hints: Array<[string, string]> = [
      ['F1', 'Menu'],
      ['F2', 'Control Tower'],
      ['F3', 'Debug'],
      ['P', 'Editor / Play'],
    ];

    for (const [key, label] of hints) {
      const group = document.createElement('span');
      Object.assign(group.style, {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
      });

      // `.ogui-kbd` is the shared key-cap primitive from the OGUI stylesheet.
      const cap = document.createElement('span');
      cap.className = 'ogui-kbd';
      cap.textContent = key;

      const text = document.createElement('span');
      text.textContent = label;

      group.appendChild(cap);
      group.appendChild(text);
      container.appendChild(group);
    }

    document.body.appendChild(container);
  }
}
