/**
 * MainMenu (NEXUS ENGINE v0.1.4 - Optimized)
 *
 * Central hub for the game engine — high performance, zero GC allocations.
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import * as THREE from 'three';
import { MainMenuRenderer, SubMenuDef } from './MainMenuRenderer';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { setContext } from '@engine/1-kernel/core/public-api';
import { hydrateOverworldToEditor, DEFAULT_HYDRATION } from '../editor/OverworldHydration';
import {
  createFlythroughCameraSystem,
  disposeFlythroughCameraSystem,
} from '@engine/4-runtime/runtime/flythrough/FlythroughCameraRuntime';
import type { FlythroughCameraSystem } from '@engine/2-systems/render/cinematic';
import {
  createVerdantHollowSystem,
  disposeVerdantHollowSystem,
} from '@engine/4-runtime/runtime/verdant/VerdantHollowRuntime';
import type { VerdantHollowSystem } from '@engine/2-systems/render/cinematic/verdant/VerdantHollowSystem';
import { AuthHudPanel } from './AuthHudPanel';
import type { FrontEndBackdropComposition } from '@engine/4-runtime/runtime/login/LoginVista';
import {
  ownsFrontEndCamera,
  setFrontEndCameraMode,
} from '@engine/4-runtime/runtime/camera/FrontEndCameraStage';
import { CharacterSheetPanel } from './CharacterSheetPanel';
import { MenuIdentitySystem } from './MenuIdentitySystem';
import {
  applyCharacterSilhouette,
  FRONTIER_ARCHETYPES,
  type ICharacterProfile,
  type ServerCharacterEntry,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { AURELIA_FRONTIER_MAP_ID } from '@shared/contracts';
import { SettingsPanel, loadSettingsState, applyDebugGraphicsSettings, type SettingsState } from './SettingsPanel';
import { CommerceShopPanel } from './CommerceShopPanel';
import { NetworkConnectionResolver } from '../../3-network/network/NetworkConnectionResolver';
import { getModeManager } from '../../2-systems/gameplay/modes/ModeManager';
import { MinigameHarness } from '@engine/games/minigames/MinigameHarness';
import { MinigameStage } from './MinigameStage';
import {
  MINIGAME_QUADRANTS,
  createAction52Registry,
} from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import { requireFeature } from '@engine/games/minigames/ENGINE_FEATURES';
import type { MinigameCatalogueEntry } from '@engine/games/minigames/types';

// Pre-allocated static vectors to prevent GC allocations during menu display
const _STATIC_LOOKAT = new THREE.Vector3();
const _STATIC_PLAYER_POS = new THREE.Vector3(0, 1.35, 0);

// THE MENU'S FRAME
// -----------------
// A held pose, written once. It is the orbit this used to run, frozen at angle zero:
// the camera 3.8 m out from the local player at chest height, looking at their chest.
// Same picture the menu has always framed, minus the 3.8 m circle it used to walk.
//
// Fixed WORLD-space offsets rather than the player's facing, on purpose. A
// player-relative pose would be a better shot, and it would also be a camera that has to
// be re-evaluated whenever the facing changes — which is the loop that was removed. If
// the framing ever needs to follow the character, it is these three numbers and one
// `getRotation()` read, not a per-frame rewrite.
const MENU_CAMERA_DISTANCE_METRES = 3.8;
const MENU_CAMERA_HEIGHT_METRES = 1.8;
const MENU_CAMERA_LOOK_AT_HEIGHT_METRES = 1.2;

/**
 * How often the settings changes are applied OUTWARD (render pipeline, audio).
 *
 * One frame's worth. A slider drag fires `input` up to ~120 times a second,
 * and each of those events used to run its own `applyDebugGraphicsSettings` —
 * which rebuilds the debug menu's DOM when that menu is open. The first
 * change is still applied immediately; only the coalesced remainder waits.
 */
const SETTINGS_APPLY_INTERVAL_MS = 16;

// ─── Types ────────────────────────────────────────────────────────────

export interface MenuAction {
  id: string;
  label: string;
  action: () => void;
  header?: boolean;
  getToggle?: () => boolean;
  description?: string;
}

export interface FeaturePreset {
  name: string;
  description: string;
  config: Record<string, boolean>;
}

export interface LevelMenuEntry {
  id: string;
  label: string;
  description?: string;
}

export interface AudioMenuState {
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
  toneAvailable: boolean;
}

export type MenuUiSoundKind = 'navigate' | 'confirm';

export interface GameModeMenuEntry {
  id: string;
  label: string;
  description?: string;
}

export interface GameModeLaunchOptions {
  mapId: string;
  roundLengthSeconds: number;
  botCount: number;
}

export type AudioMenuChannel = 'master' | 'music' | 'sfx';

export interface MainMenuConfig {
  showOnCreate?: boolean;
}

export type MenuScreen =
  | 'root'
  | 'play'
  | 'launch'
  | 'map_select'
  | 'customize'
  | 'levels'
  | 'modes'
  | 'tools'
  | 'load'
  | 'save'
  | 'audio'
  | 'options'
  | 'presets'
  | 'login'
  /** Dedicated character selection and its separate create/edit form. */
  | 'character'
  | 'settings';

// ─── Built-in presets ─────────────────────────────────────────────────

const BUILT_IN_PRESETS: FeaturePreset[] = [
  {
    name: 'Horror',
    description: 'Full PS1 horror experience — fog, effects, AI, audio',
    config: {
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      multiplayer: false,
      proceduralLevels: false,
      debugTools: false,
    },
  },
  {
    name: 'Gritty',
    description: 'Stripped-down grit — fog + weapons, no AI or audio',
    config: {
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: false,
      weapons: true,
      multiplayer: false,
      proceduralLevels: false,
      debugTools: false,
    },
  },
  {
    name: 'PS1 Classic',
    description: 'Visual effects only — pure PS1 rendering showcase',
    config: {
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: false,
      weapons: false,
      multiplayer: false,
      proceduralLevels: false,
      debugTools: false,
    },
  },
  {
    name: 'Full Sandbox',
    description: 'Everything enabled — all features active',
    config: {
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      multiplayer: true,
      proceduralLevels: true,
      debugTools: true,
    },
  },
  {
    name: 'Minimal',
    description: 'All features off — clean empty scene',
    config: {
      fog: false,
      visualEffects: false,
      enemyAI: false,
      audio: false,
      weapons: false,
      multiplayer: false,
      proceduralLevels: false,
      debugTools: false,
    },
  },
];

// ─── MainMenu ─────────────────────────────────────────────────────────

export class MainMenu {
  private renderer: MainMenuRenderer;
  private screen: MenuScreen = 'root';
  private items: MenuAction[] = [];
  private selectedIndex: number = 0;
  private _visible: boolean = false;
  private _keyHandler: ((e: KeyboardEvent) => void) | null = null;

  /* ── External callbacks ────────────────────────────────────────── */
  private _onFreeplay: (() => void) | null = null;
  private _onQuickStart: (() => void) | null = null;
  private _onStartLevel: ((levelId: string) => void) | null = null;
  private _onOpenEditor: (() => void) | null = null;
  private _onOpenModelBuilder: (() => void) | null = null;
  private _onOpenMultiplayer: (() => void) | null = null;
  private _onHostCharacter: ((profile: ICharacterProfile) => void) | null = null;
  private _onJoinCharacter: ((profile: ICharacterProfile) => void) | null = null;
  private _onLaunchMode: ((modeId: string, options: GameModeLaunchOptions) => void) | null = null;
  private _onHorde: (() => void) | null = null;
  private _onDriftBomb: (() => void) | null = null;
  private _onLaunchMinecraftSlice: (() => void) | null = null;
  private _onOpenModeInEditor: ((modeId: string, options: GameModeLaunchOptions) => void) | null = null;
  /**
   * E23: optional hook the editor host installs to receive the hydrated
   * overworld document (terrain + patch layers) when opening the map editor.
   * Absent in hosts that do not support the editor load; the launch still works.
   */
  private _onEditorDocument: ((document: import('../../4-runtime/editor/OverworldHydration').HydratedOverworld) => void) | null = null;

  /** E23: installs the consumer for a hydrated editor document. */
  onEditorDocument(cb: (document: import('../../4-runtime/editor/OverworldHydration').HydratedOverworld) => void): void {
    this._onEditorDocument = cb;
  }
  private _onLoadMap: ((name: string) => void) | null = null;
  private _onSaveMap: ((name: string) => void) | null = null;
  private _onExit: (() => void) | null = null;
  private _onCustomize: (() => void) | null = null;
  private _onCustomizeExit: (() => void) | null = null;
  private commerceShopPanel: CommerceShopPanel | null = null;
  private _levelProvider: (() => LevelMenuEntry[]) | null = null;
  private _mapListProvider: (() => string[]) | null = null;
  private _featureProvider: (() => { key: string; label: string; enabled: boolean }[]) | null = null;
  private _featureToggle: ((key: string) => void) | null = null;
  private _featureConfigure: ((config: Record<string, boolean>) => void) | null = null;
  private _audioStateProvider: (() => AudioMenuState) | null = null;
  private _audioAdjust: ((channel: AudioMenuChannel, delta: number) => void) | null = null;
  private _audioToggleMute: (() => void) | null = null;
  /** Set by `setBackdropComposition`. Null when no backdrop is wired to this menu. */
  private _setBackdropComposition: ((composition: FrontEndBackdropComposition) => void) | null = null;
  private _playUiSound: ((kind: MenuUiSoundKind) => void) | null = null;
  private _openDebug: (() => void) | null = null;
  private _getCurrentMode: (() => string) | null = null;
  private _gameModeProvider: (() => GameModeMenuEntry[]) | null = null;
  private _gameModeActivate: ((modeId: string) => void) | null = null;
  private _gameModeCurrent: (() => string | null) | null = null;
  private _identityPanel: HTMLElement | null = null;
  private pendingLaunchMode: string | null = null;
  private pendingLaunchOptions: GameModeLaunchOptions = {
    mapId: 'default',
    roundLengthSeconds: 120,
    botCount: 0,
  };
  private settingsState: SettingsState;
  private settingsPanel: SettingsPanel;
  /** Throttle state for {@link applySettings}, see its docblock. */
  private lastSettingsApplyAt = Number.NEGATIVE_INFINITY;
  private settingsApplyScheduled = false;
  /**
   * The sign-in panel, built on first visit to the login screen.
   *
   * Cached for the same reason `settingsPanel` is: `setAccessoryPanel` replaces
   * by node identity, so rebuilding per visit would leave the previous node
   * mounted and detached. `AuthHudPanel` additionally starts a 1 s binding poll
   * in its constructor, so a rebuild per visit would leak a timer per visit.
   */
  private authPanel: AuthHudPanel | null = null;

  /**
   * The character selector/editor, built on first visit and cached.
   *
   * Cached for the same reason as `settingsPanel` and `authPanel`, and the
   * reason is a correctness one rather than a tidiness one:
   * `setAccessoryPanel` replaces by node identity, so rebuilding per visit
   * leaves the old node mounted and detached — and the old node holds the name
   * field the player has been typing into.
   */
  private characterSheet: CharacterSheetPanel | null = null;
  private characterSelectionFlow = false;
  /**
   * The menu's identity system, injected by the bootstrap. Supplies the live 3D avatar
   * preview canvas for the character screen. Null until `setMenuIdentitySystem` runs —
   * the sheet works without it (placeholder), so injection order never breaks the menu.
   */
  private menuIdentitySystem: MenuIdentitySystem | null = null;
  /**
   * Fetches the server-held characters for the current identity, or null when the server
   * knows none (or cannot be reached). Injected by the bootstrap alongside the identity
   * system; the screen falls back to the browser copy when no provider is set.
   */
  private fetchServerCharacters: (() => Promise<ServerCharacterEntry[]>) | null = null;
  /** Deletes a server character by id. Null when the bootstrap provides none. */
  private deleteServerCharacter: ((characterId: string) => Promise<boolean>) | null = null;
  /**
   * The cinematic fly-through.
   *
   * Constructed here rather than lazily on the menu entry so the F9 hotkey
   * exists from boot — a hotkey that only works after you have found the entry
   * that creates it is not a hotkey. It is a singleton, so a second MainMenu
   * gets the same instance instead of a second camera owner.
   */
  private readonly flythrough: FlythroughCameraSystem;

  /**
   * The forest benchmark.
   *
   * A second cinematic demo, not a second camera: it has its own front-end mode
   * (`verdant`) so neither demo can be launched on top of the other, and the same
   * injected engine host as the fly-through so there is one implementation of the
   * save/restore contract. Constructed at boot for the same reason as the
   * fly-through — the F10 hotkey has to exist before it is pressed.
   */
  private readonly verdant: VerdantHollowSystem;



  constructor(cfg: MainMenuConfig = {}) {
    this.flythrough = createFlythroughCameraSystem();
    // Leaving the demo returns to this menu. Registered before `show()` so a
    // fly-through that ends during the constructor's own `show()` still lands
    // somewhere coherent.
    this.flythrough.setExitHandler(() => this.show());
    // Entering it from the F9 hotkey has to hide this menu too, or the overlay
    // just covers the demo. The system invokes this BEFORE it snapshots the
    // camera, so the pre-menu transform is the one that gets restored.
    this.flythrough.setStartHandler(() => {
      if (this._visible) this.hide({ preserveInputContext: true });
      // Claimed AFTER the hide, because the hide itself stands the menu down. The order
      // is the whole reason the demo gets a clean camera: by the time the system calls
      // `captureRestoreCamera()`, this handler has already finished, so the mode is
      // `flythrough`, nothing else in the front end holds the camera, and what the demo
      // captures is a frame nobody else is going to write over.
      setFrontEndCameraMode('flythrough');
    });
    this.verdant = createVerdantHollowSystem();
    this.verdant.setExitHandler(() => this.show());
    this.verdant.setStartHandler(() => {
      if (this._visible) this.hide({ preserveInputContext: true });
      // Its own mode, not `flythrough`: the two demos must not be able to see each
      // other's stage as "nobody is holding the camera" and launch on top of it.
      setFrontEndCameraMode('verdant');
    });
    this.renderer = new MainMenuRenderer();
    this.renderer.onHover = (i: number) => this.hoverIndex(i);
    this.renderer.onClick = (i: number) => this.clickIndex(i);
    this.renderer.onClose = () => this.hide();
    this.settingsState = loadSettingsState();
    this.settingsPanel = new SettingsPanel(this.settingsState);
    this.settingsPanel.onBack(() => { this.applySettings(); this.goRoot(); });
    this.settingsPanel.onResetAll(() => this._playUiSound?.('confirm'));
    // Live-apply. The panel persists its own state on every change; this is
    // where that change reaches the engine — the audio mixer and the render
    // pipeline — rather than waiting for a press of Apply that used to sit
    // next to a Back that did exactly the same thing.
    this.settingsPanel.onChange((state) => {
      this.settingsState = state;
      this.applySettings();
    });
    this._attachKeyboard();
    this.buildRootMenu();
    if (cfg.showOnCreate !== false) this.show();
  }

  // ─── Registration hooks ──────────────────────────────────────────

  onFreeplay(cb: () => void): void { this._onFreeplay = cb; }
  onHorde(cb: () => void): void { this._onHorde = cb; }
  onDriftBomb(cb: () => void): void { this._onDriftBomb = cb; }
  onLaunchMinecraftSlice(cb: () => void): void { this._onLaunchMinecraftSlice = cb; }
  onOpenModeInEditor(cb: (modeId: string, options: GameModeLaunchOptions) => void): void { this._onOpenModeInEditor = cb; }
  onQuickStart(cb: () => void): void { this._onQuickStart = cb; }
  onStartLevel(cb: (levelId: string) => void): void { this._onStartLevel = cb; }
  onOpenEditor(cb: () => void): void { this._onOpenEditor = cb; }
  onOpenModelBuilder(cb: () => void): void { this._onOpenModelBuilder = cb; }
  onOpenMultiplayer(cb: () => void): void { this._onOpenMultiplayer = cb; }
  onHostCharacter(cb: (profile: ICharacterProfile) => void): void { this._onHostCharacter = cb; }
  onJoinCharacter(cb: (profile: ICharacterProfile) => void): void { this._onJoinCharacter = cb; }
  triggerJoinCharacter(profile: ICharacterProfile): void {
    this._onJoinCharacter?.(profile);
  }

  triggerHostCharacter(profile: ICharacterProfile): void {
    this._onHostCharacter?.(profile);
  }
  onLaunchMode(cb: (modeId: string, options: GameModeLaunchOptions) => void): void { this._onLaunchMode = cb; }
  triggerLaunchMode(modeId: string, options: GameModeLaunchOptions): void { this._onLaunchMode?.(modeId, options); }
  onCustomize(cb: () => void): void { this._onCustomize = cb; }
  onCustomizeExit(cb: () => void): void { this._onCustomizeExit = cb; }
  onLoadMap(cb: (name: string) => void): void { this._onLoadMap = cb; }
  onSaveMap(cb: (name: string) => void): void { this._onSaveMap = cb; }
  onExit(cb: () => void): void { this._onExit = cb; }

  setLevelProvider(fn: () => LevelMenuEntry[]): void { this._levelProvider = fn; }
  setMapListProvider(fn: () => string[]): void { this._mapListProvider = fn; }
  setFeatureProvider(fn: () => { key: string; label: string; enabled: boolean }[]): void { this._featureProvider = fn; }
  setFeatureToggle(fn: (key: string) => void): void { this._featureToggle = fn; }
  setFeatureConfigure(fn: (config: Record<string, boolean>) => void): void { this._featureConfigure = fn; }
  setAudioStateProvider(fn: () => AudioMenuState): void {
    this._audioStateProvider = fn;
    this.syncSettingsAudioState();
    this.settingsPanel.setState(this.settingsState);
  }
  setAudioAdjust(fn: (channel: AudioMenuChannel, delta: number) => void): void { this._audioAdjust = fn; this.syncSettingsAudioState(); }
  setAudioToggleMute(fn: () => void): void { this._audioToggleMute = fn; }
  /**
   * Tell the backdrop which picture this screen wants.
   *
   * Injected rather than imported, because the vista is constructed by the bootstrap with the
   * scene and camera it will use, and `MainMenu` is constructed independently of both. A
   * direct import would mean the menu could reach a vista that does not exist yet. Optional:
   * with no injection the menu still claims `vista`, and the backdrop simply keeps the
   * composition it had — a missing picture is better than a boot that throws.
   */
  setBackdropComposition(fn: (composition: FrontEndBackdropComposition) => void): void {
    this._setBackdropComposition = fn;
  }
  setUiSoundPlayer(fn: (kind: MenuUiSoundKind) => void): void { this._playUiSound = fn; }
  setOpenDebug(fn: () => void): void { this._openDebug = fn; }
  setCurrentModeProvider(fn: () => string): void { this._getCurrentMode = fn; }
  setGameModeProvider(fn: () => GameModeMenuEntry[]): void { this._gameModeProvider = fn; }
  setGameModeActivate(fn: (modeId: string) => void): void { this._gameModeActivate = fn; }
  setCurrentGameModeProvider(fn: () => string | null): void { this._gameModeCurrent = fn; }
  setIdentityPanel(element: HTMLElement | null): void {
    this._identityPanel = element;
    this.renderer.setAccessoryPanel(element);
  }
  /**
   * Hand the menu the identity system for the character screen's 3D preview.
   *
   * Separate from `setIdentityPanel` (which passes the already-built panel element for
   * the customize screen): the character sheet needs the SYSTEM to borrow and return the
   * canvas, not a snapshot of the element.
   */
  setMenuIdentitySystem(identity: MenuIdentitySystem | null): void {
    this.menuIdentitySystem = identity;
  }
  /**
   * Hand the menu a server-character fetcher for the character screen.
   *
   * The screen lists the server-held sheets when they exist (the record) and the browser
   * copy when they do not (the cache). Without a provider the screen is local-only, which
   * is the pre-existing behaviour.
   */
  setCharacterServerProvider(fn: (() => Promise<ServerCharacterEntry[]>) | null): void {
    this.fetchServerCharacters = fn;
  }

  /** Hand the menu a server-character deleter for the roster's × buttons. */
  setCharacterDeleteProvider(fn: ((characterId: string) => Promise<boolean>) | null): void {
    this.deleteServerCharacter = fn;
  }

  // ─── Pause-menu plumbing (UI-002) ──────────────────────────────
  /**
   * True when this menu was opened by Escape DURING a live match rather than at
   * boot. A pause menu is a pure DOM overlay over a frozen frame: it takes no
   * camera, starts no vista (the "second landscape" bug), activates no
   * avatar-preview renderer, and tells the runtime to pause the game loop and
   * hide the first-person viewmodel. Everything else about the menu is the same.
   */
  private asPauseMenu = false;
  /** Called when a pause menu opens — the runtime pauses the loop + hides the viewmodel. */
  private onPauseActive: (() => void) | null = null;
  /** Called when a pause menu closes — the runtime resumes the loop. */
  private onPauseInactive: (() => void) | null = null;

  /**
   * Injected by the runtime wiring (UICompositionCoordinator) that actually owns
   * the game loop and the first-person viewmodel. The menu never reaches into the
   * world itself — it just says "paused" / "resumed" and the boot layer does the
   * work, which is the same injection contract every other menu capability uses.
   */
  setPauseHandlers(onPause: () => void, onResume: () => void): void {
    this.onPauseActive = onPause;
    this.onPauseInactive = onResume;
  }

  // ─── Visibility ──────────────────────────────────────────────────

  show(options?: { asPauseMenu?: boolean }): void {
    if (this._visible) return;
    this._visible = true;
    this.screen = 'root';
    this.asPauseMenu = options?.asPauseMenu === true;
    // The editor freezes the simulation; the menu is the exit path, so it is
    // restored here for the next launch.
    Engine.setEngineTimeScale(1);
    setContext('ui');
    // A pause menu must NOT activate the menu preview: that starts the identity
    // system's own WebGL preview renderer, which would be a second renderer
    // spinning up behind a pause overlay — the same class of defect as the vista.
    if (!this.asPauseMenu) {
      getModeManager()?.setMenuPreviewActive(true);
    }
    this.setCustomizeActive(false);
    this.buildRootMenu();
    this.renderer.show();
    // No camera call here. `renderCurrent()` owns the backdrop for every screen,
    // including this one, and it also re-poses the camera when the mode is unchanged —
    // which is the normal case on the way back from the fly-through demo, where the
    // demo moved the camera somewhere else entirely and the mode is already `menu`.
    this.renderCurrent();
    if (this.asPauseMenu) {
      this.onPauseActive?.();
    }
  }

  hide(options?: { preserveInputContext?: boolean }): void {
    const wasVisible = this._visible;
    // A live minigame owns the camera, a rAF loop and a scene group. Stand it
    // down before anything else runs, or hiding the menu leaves all three alive.
    this._teardownMinigame();
    this._removeMinigameBrowser();
    this._visible = false;
    if (this.screen === 'character') this.leaveCharacterScreen();
    this.renderer.hide();
    this.setCustomizeActive(false);
    getModeManager()?.setMenuPreviewActive(false);
    // State transitions may hide an already-hidden menu after play captured
    // the pointer. Only a real menu dismissal should restore input context.
    if (wasVisible && !options?.preserveInputContext) {
      setContext(Engine.getAuthoritativeInputContext());
    }
    // Stand down. `game` is the honest answer to "the front end is not showing": nobody
    // in the front end writes the camera, so the editor, the fly-through and the player
    // controller are each free to take it without checking anything.
    //
    // NO RESTORE, and that is the point. The menu restores nothing because the menu takes
    // nothing: it writes its pose and leaves the rest of the scene alone. Restoring a
    // "pre-menu" camera on the way out would mean teleporting the new owner's camera to a
    // transform captured while a different screen was up — the same class of bug as two
    // loops writing one transform, only one frame wide instead of every frame. Whoever
    // takes the camera next owns putting it back.
    setFrontEndCameraMode('game');
    // UI-002: dismissing a pause menu resumes the frozen match. Resetting the flag
    // first makes the resume idempotent if hide() runs again before a fresh show.
    if (this.asPauseMenu) {
      this.asPauseMenu = false;
      this.onPauseInactive?.();
    }
    // The sheet is cached and reusable, so it is NOT disposed here: this runs on every
    // hide, including the ones that immediately re-show the menu, and destroying a
    // character form the player is one keypress away from returning to would throw away
    // the name they typed. Real teardown is `destroy()`, below.
  }

  toggle(): void {
    this._visible ? this.hide() : this.show();
  }

  isVisible(): boolean { return this._visible; }

  // ─── Screen builders ─────────────────────────────────────────────

  private buildRootMenu(): void {
    this.screen = 'root';
    this.setCustomizeActive(false);
    this.items = [
      {
        id: 'multiplayer',
        label: 'PLAY ONLINE',
        description: 'Sign in, then join or host a multiplayer game via LAN or online server.',
        // STAYS IN THE MENU. This used to `hide()` and jump straight to the
        // multiplayer flow, which meant the sign-in step had nowhere to live: any
        // panel it mounted was torn down by the very hide it triggered. The menu
        // now goes to the sign-in screen instead, and CONTINUE leaves.
        action: () => this.openLoginScreen(),
      },
      {
        id: 'aurelia_hub',
        label: 'AURELIA HUB',
        description: 'Create or choose your character before joining the persistent shared frontier.',
        action: () => this.openHubCharacterScreen(),
      },
      {
        id: 'play',
        label: 'HOST MATCH / SOLO',
        description: 'Choose game mode (Horde, Bomb Defusal, RTS, Minecraft Slice, Sandbox) and start playing.',
        action: () => this.openPlayScreen(),
      },
      {
        id: 'settings',
        label: 'SETTINGS',
        description: 'Adjust mouse, keyboard, touch, visual style, and audio preferences.',
        action: () => this.openSettingsScreen(),
      },
      {
        id: 'cosmetic_shop',
        label: 'COSMETIC SHOP',
        description: 'Browse the daily rotation, check account-owned cosmetics, and equip a cape.',
        action: () => this.openCommerceShop(),
      },
      {
        id: 'tools',
        label: 'TOOLS & MAP EDITOR',
        description: 'Standalone room/map editor, level manager, and developer diagnostics.',
        action: () => this.openToolsScreen(),
      },
      {
        id: 'flythrough',
        label: 'TECH DEMO — CAMERA FLYTHROUGH [F9]',
        description: 'Cinematic GPU tech demo: six shots over a generated landscape, live draw-call and frame-time readout, letterbox framing. ESC or F9 exits.',
        action: () => this.startFlythrough(),
      },
      {
        id: 'aurelia_editor',
        label: 'EDIT AURELIA FRONTIER',
        description: 'Build the frontier, capture it into the editor, and open the map editor on the real world. No sign-in, no server.',
        action: () => this.openFrontierInEditor(),
      },
      {
        id: 'verdant',
        label: 'TECH DEMO — VERDANT HOLLOW [F10]',
        description: 'Graphical stress test: a full-resolution procedural old-growth forest with 90k wind-animated leaf clusters, 180k ferns, glowing mushrooms, butterflies, birds, light shafts, bloom and a live GPU frame-time readout. Walk with your Aurelia avatar (C first/third person, V free camera). ESC or F10 exits.',
        action: () => this.startVerdant(),
      },
      {
        id: 'minigames',
        label: 'MINIGAMES',
        description: 'Play 53 classic minigames from the Quadrant Model.',
        action: () => this.openMinigamesScreen(),
      },
      {
        id: 'exit',
        label: 'EXIT / RELOAD',
        description: 'Close active session state and reload the engine runtime.',
        action: () => { this._onExit?.(); },
      },
    ];
    this.selectedIndex = 0;
  }

  /**
   * Launch the cinematic fly-through.
   *
   * Hides the menu WITHOUT restoring the input context: the fly-through pushes
   * its own `ui` context and pops it on exit, and handing the context back to
   * `getAuthoritativeInputContext()` here would immediately fight that. The menu
   * re-opens through the fly-through's exit handler, which is the only thing that
   * should be deciding where the user lands.
   */
  private startFlythrough(): void {
    this.hide({ preserveInputContext: true });
    if (!this.flythrough.start()) {
      // Start refused (no camera yet, no shots) — put the user back where they
      // were instead of leaving them staring at an empty frame.
      this.show();
    }
  }

  /**
   * Build the frontier and open the editor on it.
   *
   * The editor's saved level is empty; the real frontier is
   * generated. This goes through the generated-mode editor handoff so the
   * editor opens on the actual terrain, trees, lake and set pieces.
   */
  private openFrontierInEditor(): void {
    this.hide({ preserveInputContext: true });
    // E23: hydrate the real overworld (terrain + region patch layers) into an
    // editor document BEFORE opening the mode, so the editor starts on the world
    // instead of an empty canvas. A hydration failure is non-fatal: the launch
    // continues with the mode defaults.
    try {
      const hydrated = hydrateOverworldToEditor({
        mapId: AURELIA_FRONTIER_MAP_ID,
        spec: DEFAULT_HYDRATION,
        spawnPoint: [0, 1, 0],
      });
      if (hydrated.issues.length > 0) {
        console.warn('[MainMenu] frontier editor hydration issues:', hydrated.issues);
      }
      this._onEditorDocument?.(hydrated);
    } catch (err) {
      console.error('[MainMenu] frontier editor hydration failed; launching without it:', err);
    }
    this._onOpenModeInEditor?.(AURELIA_FRONTIER_MAP_ID, {
      mapId: AURELIA_FRONTIER_MAP_ID,
      roundLengthSeconds: 0,
      botCount: 0,
    });
  }

  /**
   * Launch the forest benchmark.
   *
   * The same shape as the fly-through entry: the menu hides without restoring
   * the input context (the demo owns it now), and a refused start puts the user
   * back rather than leaving a black frame.
   */
  private startVerdant(): void {
    this.hide({ preserveInputContext: true });
    if (!this.verdant.start()) {
      this.show();
    }
  }

  private openCommerceShop(): void {
    if (!this.commerceShopPanel) {
      const httpBaseUrl = new NetworkConnectionResolver().resolveHttpUrl();
      this.commerceShopPanel = new CommerceShopPanel({
        httpBaseUrl,
        onEquip: (productId) => {
          const stateManager = Engine.getStateManagerInstance();
          if (!stateManager) {
            console.error('[MainMenu] Cannot apply the equipped cosmetic: StateManager is unavailable');
            return;
          }
          const playerId = Engine.getRuntimePlayerId();
          const currentPath = playerId ? `player.${playerId}.appearance` : 'lobby.localPlayer.appearance';
          const current = stateManager.get(currentPath);
          const appearance: Record<string, unknown> = current && typeof current === 'object'
            ? { ...(current as Record<string, unknown>) }
            : {};
          appearance.cosmeticProductId = productId;
          stateManager.set('lobby.localPlayer.appearance', appearance);
          stateManager.set('player.local.appearance', appearance);
          if (playerId) stateManager.set(`player.${playerId}.appearance`, appearance);
        },
      });
    }
    this.commerceShopPanel.open();
  }

  private openToolsScreen(): void {
    this.screen = 'tools';
    this.items = [
      {
        id: 'tools_header',
        label: 'Engine Tools & Editor',
        header: true,
        action: () => {},
      },
      {
        id: 'editor',
        label: 'Map / Room Editor',
        description: 'Open the full map drafting tool and room grouping workspace.',
        action: () => { this.hide(); this._onOpenEditor?.(); },
      },
      {
        id: 'load',
        label: 'Load Saved Level',
        description: 'Open a saved or built-in level into the current runtime.',
        action: () => this.openLoadScreen(),
      },
      {
        id: 'save',
        label: 'Save Level',
        description: 'Write the current scene state back out through the save system.',
        action: () => this.openSaveScreen(),
      },
      {
        id: 'model-builder',
        label: 'Model Builder',
        description: 'Edit procedural models live: disc base + parts, transforms, colours, save override JSON.',
        action: () => { this.hide(); this._onOpenModelBuilder?.(); },
      },
      {
        id: 'debug',
        label: 'Debug Inspector [F3]',
        description: 'Open the live debug and system inspection UI.',
        action: () => { this.hide(); this._openDebug?.(); },
      },
      { id: 'back', label: '← Back', action: () => this.goRoot() },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private openLevelsScreen(): void {
    this.screen = 'levels';
    const levels = this._levelProvider?.() ?? [];
    this.items = [];

    if (levels.length === 0) {
      this.items.push({ id: '_empty_levels', label: '  ( no scripted levels registered )', action: () => {}, header: true });
    } else {
      for (const level of levels) {
        this.items.push({
          id: `level_${level.id}`,
          label: level.label,
          description: level.description,
          action: () => { this.hide({ preserveInputContext: true }); this._onStartLevel?.(level.id); },
        });
      }
    }

    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private openLoadScreen(): void {
    this.screen = 'load';
    const maps = this._mapListProvider?.() ?? [];
    this.items = [];

    if (maps.length === 0) {
      this.items.push({ id: '_empty', label: '  ( no saved levels )', action: () => {}, header: true });
    } else {
      for (const m of maps) {
        this.items.push({
          id: `load_${m}`,
          label: m,
          action: () => { this._onLoadMap?.(m); this.hide(); },
        });
      }
    }
    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private openModesScreen(): void {
    this.screen = 'modes';
    const modes = this._gameModeProvider?.() ?? [];
    const activeMode = this._gameModeCurrent?.();
    this.items = [];

    if (modes.length === 0) {
      this.items.push({
        id: '_empty_modes',
        label: '  ( no game modes registered )',
        action: () => {},
        header: true,
      });
    } else {
      for (const mode of modes) {
        const isActive = activeMode === mode.id;
        this.items.push({
          id: `mode_${mode.id}`,
          label: isActive ? `${mode.label}  [ACTIVE]` : mode.label,
          description: mode.description,
          action: () => {
            this._gameModeActivate?.(mode.id);
            this.openModesScreen();
          },
        });
      }
    }

    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private openSaveScreen(): void {
    this.screen = 'save';
    const maps = this._mapListProvider?.() ?? [];
    this.items = [];

    for (const m of maps) {
      this.items.push({
        id: `save_${m}`,
        label: `Overwrite: ${m}`,
        action: () => { this._onSaveMap?.(m); this.hide(); },
      });
    }

    this.items.push({ id: 'save_new', label: '+ Save as new level…', action: () => this.promptSaveName() });
    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private openCustomizeScreen(): void {
    this.screen = 'customize';
    this.setCustomizeActive(true);
    this.items = [
      {
        id: 'customize_header',
        label: 'Customize Mode',
        header: true,
        action: () => {},
      },
      {
        id: 'customize_desc',
        label: 'Editor gizmo and selection tools are enabled for scene tweaks.',
        description: 'Use mouse + keyboard to inspect objects, then return to Play when ready.',
        action: () => {},
        header: true,
      },
      {
        id: 'customize_exit',
        label: 'Exit Customize',
        description: 'Return to the main menu and disable gizmo interaction.',
        action: () => this.goRoot(),
      },
      {
        id: 'customize_back',
        label: '← Back',
        action: () => this.goRoot(),
      },
    ];
    this.selectedIndex = 2;
    this.renderCurrent();
  }

  private openSettingsScreen(): void {
    this.screen = 'settings';
    this.setCustomizeActive(false);
    this.syncSettingsAudioState();
    this.settingsPanel.setState(this.settingsState);
    this.items = [
      {
        id: 'settings_header',
        label: 'Controls, Visual Style & Audio',
        header: true,
        action: () => {},
      },
      {
        id: 'settings_reset',
        label: 'Restore all defaults',
        description: 'Reset every setting and every key binding to the factory values.',
        action: () => this.settingsPanel.resetAll(),
      },
      {
        id: 'settings_back',
        label: '← Back',
        action: () => this.goRoot(),
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  /**
   * Apply the current settings OUTWARD: the render pipeline and the audio
   * mixer. Persisted already by the panel's own `updateState`, so there is no
   * save here — the duplicate stringify+setItem this used to do was half the
   * cost of dragging a slider, at ~120 events a second.
   *
   * THROTTLED, leading edge with a trailing flush: the first change applies
   * at once (so a single click is never deferred), and the rest coalesce into
   * one application per frame. `applyDebugGraphicsSettings` rebuilds the debug
   * menu's DOM when that menu exists, which is not something to do 120 times
   * between two frames.
   *
   * Deliberately NOT `settingsPanel.setState()` here: this runs on every
   * change, and a rebuild tears the slider out from under the drag that is
   * producing the changes. The panel keeps its own DOM in sync through
   * `liveControls`; this method only writes outward.
   */
  private applySettings(): void {
    const now = performance.now();
    if (now - this.lastSettingsApplyAt >= SETTINGS_APPLY_INTERVAL_MS) {
      this.lastSettingsApplyAt = now;
      this.settingsApplyScheduled = false;
      this.runSettingsApply();
      return;
    }
    if (this.settingsApplyScheduled) return;
    this.settingsApplyScheduled = true;
    requestAnimationFrame(() => {
      this.settingsApplyScheduled = false;
      this.lastSettingsApplyAt = performance.now();
      this.runSettingsApply();
    });
  }

  private runSettingsApply(): void {
    applyDebugGraphicsSettings(this.settingsState);

    const currentAudio = this._audioStateProvider?.();
    if (currentAudio && this._audioAdjust) {
      this.applyAudioVolume('master', this.settingsState.masterVolume - currentAudio.master);
      this.applyAudioVolume('music', this.settingsState.musicVolume - currentAudio.music);
      this.applyAudioVolume('sfx', this.settingsState.sfxVolume - currentAudio.sfx);
    }
  }

  private applyAudioVolume(channel: AudioMenuChannel, delta: number): void {
    if (!this._audioAdjust || Math.abs(delta) < 0.0001) return;
    this._audioAdjust(channel, delta);
  }

  private syncSettingsAudioState(): void {
    const currentAudio = this._audioStateProvider?.();
    if (!currentAudio) return;
    // Apply the SAVED volumes to the mixer rather than overwriting the saved
    // settings with whatever the mixer happens to hold (its defaults on a
    // fresh load). The previous direction clobbered persisted audio on every
    // reload, so a returning player's slider read as the factory default.
    if (this._audioAdjust) {
      this.applyAudioVolume('master', this.settingsState.masterVolume - currentAudio.master);
      this.applyAudioVolume('music', this.settingsState.musicVolume - currentAudio.music);
      this.applyAudioVolume('sfx', this.settingsState.sfxVolume - currentAudio.sfx);
    }
  }

  private openPlayScreen(): void {
    this.screen = 'play';
    this.setCustomizeActive(false);
    this.items = [
      {
        id: 'play_header',
        label: 'Select Game Mode',
        header: true,
        action: () => {},
      },
      {
        id: 'horde',
        label: 'Horde Survival',
        description: 'Fight endless waves of enemies with your selected loadout.',
        action: () => this.openModeLaunchScreen('horde'),
      },
      {
        id: 'freeplay',
        label: 'Solo Sandbox',
        description: 'Test movement, weapons, physics, and gameplay freely.',
        action: () => this.openModeLaunchScreen('freeplay'),
      },
      {
        id: 'aurelia_frontier',
        label: 'Aurelia Frontier',
        description: 'Explore a large frontier of towns, citadels, roads, ruins, and roaming enemies.',
        action: () => this.openModeLaunchScreen('aurelia_frontier'),
      },
      {
        id: 'drift_bomb',
        label: 'Drift Bomb',
        description: 'Counter-Strike inspired bomb defusal and tactical combat.',
        action: () => this.openModeLaunchScreen('drift_bomb'),
      },
      {
        id: 'rts',
        label: 'RTS Strategy',
        description: 'Command units, manage build placement, and control the battlefield.',
        action: () => this.openModeLaunchScreen('rts'),
      },
      {
        id: 'minecraft_slice',
        label: 'Minecraft Slice',
        description: 'Block world sandbox: mine and place blocks, and fight blocky mobs on voxel collision.',
        action: () => this.launchMinecraftSlice(),
      },
      {
        id: 'modes',
        label: 'Game Mode Profiles',
        description: 'Pick between FFA, Team, Survival, and custom rule configurations.',
        action: () => this.openModesScreen(),
      },
      {
        id: 'ritual_select',
        label: 'Customize Loadout',
        description: 'Select archetype class, appearance, and weapon loadout.',
        action: () => this.openCustomizeScreen(),
      },
      {
        id: 'levels',
        label: 'Scripted Levels',
        description: 'Play handcrafted scenarios and scripted objective encounters.',
        action: () => this.openLevelsScreen(),
      },
      {
        id: 'back',
        label: '← Back',
        action: () => this.goRoot(),
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  /**
   * The slice is an overlay, not a mode with a map and round settings, so it
   * skips the launch screen entirely and goes straight to a session.
   */
  private launchMinecraftSlice(): void {
    this.hide({ preserveInputContext: true });
    if (!this._onLaunchMinecraftSlice) {
      console.warn('[MainMenu] Minecraft Slice launch handler is not wired — no session started.');
      return;
    }
    this._onLaunchMinecraftSlice();
  }

  private openModeLaunchScreen(modeId: string): void {
    this.screen = 'launch';
    this.pendingLaunchMode = modeId;
    const defaults = this.getDefaultLaunchSettings(modeId);
    const options = { ...this.pendingLaunchOptions, ...defaults };
    this.pendingLaunchOptions = options;
    this.renderLaunchScreen();
  }

  private getDefaultLaunchSettings(modeId: string): GameModeLaunchOptions {
    const maps = this.getAvailableLaunchMaps();
    return {
      mapId: modeId === 'aurelia_frontier'
        ? 'aurelia_frontier'
        : modeId === 'drift_bomb'
          ? 'drift_bomb_classic'
          : maps.length > 0 ? maps[0] : 'default',
      roundLengthSeconds:
        modeId === 'rts' ? 240
          : modeId === 'horde' ? 180
          : modeId === 'drift_bomb' ? 120
          : modeId === 'aurelia_frontier' ? 0
          : 90,
      botCount:
        modeId === 'rts' ? 6
          : modeId === 'horde' ? 8
          : modeId === 'drift_bomb' ? 0
          : 0,
    };
  }

  private getAvailableLaunchMaps(): string[] {
    const mapList = this._mapListProvider?.() ?? [];
    const levels = this._levelProvider?.() ?? [];
    const merged = Array.from(new Set([
      ...mapList,
      ...levels.map((level) => level.id),
    ]));
    if (merged.length > 0) return merged;
    return ['default'];
  }

  private renderLaunchScreen(): void {
    const modeId = this.pendingLaunchMode;
    if (!modeId) {
      this.goRoot();
      return;
    }

    const maps = this.getAvailableLaunchMaps();
    const mapIndex = Math.max(0, maps.indexOf(this.pendingLaunchOptions.mapId));
    const currentMap = maps[mapIndex] ?? maps[0] ?? 'default';
    this.pendingLaunchOptions.mapId = currentMap;

    this.screen = 'launch';
    this.items = [
      { id: 'launch_header', label: `Start ${modeId.replace('_', ' ').toUpperCase()}`, header: true, action: () => {} },
      { id: 'launch_map', label: `Map: ${currentMap}`, description: 'Choose the map for this match.', action: () => this.openMapSelectionScreen() },
      { id: 'launch_round', label: modeId === 'aurelia_frontier' ? 'Duration: Open World' : `Round Length: ${this.pendingLaunchOptions.roundLengthSeconds}s`, description: modeId === 'aurelia_frontier' ? 'This frontier has no round timer.' : 'Adjust the total match time.', action: () => {
        this.pendingLaunchOptions.roundLengthSeconds = this.pendingLaunchMode === 'aurelia_frontier'
          ? 0
          : Math.min(300, this.pendingLaunchOptions.roundLengthSeconds + 30);
        this.renderLaunchScreen();
      } },
      { id: 'launch_round_down', label: modeId === 'aurelia_frontier' ? 'Duration: Open World' : 'Round Length -30s', description: modeId === 'aurelia_frontier' ? 'This frontier has no round timer.' : 'Reduce round length.', action: () => {
        this.pendingLaunchOptions.roundLengthSeconds = this.pendingLaunchMode === 'aurelia_frontier'
          ? 0
          : Math.max(30, this.pendingLaunchOptions.roundLengthSeconds - 30);
        this.renderLaunchScreen();
      } },
      { id: 'launch_bots', label: `Bots: ${this.pendingLaunchOptions.botCount}`, description: 'Adjust the number of AI opponents.', action: () => {
        this.pendingLaunchOptions.botCount = Math.min(16, this.pendingLaunchOptions.botCount + 1);
        this.renderLaunchScreen();
      } },
      { id: 'launch_bots_down', label: 'Bots -1', description: 'Reduce AI opponent count.', action: () => {
        this.pendingLaunchOptions.botCount = Math.max(0, this.pendingLaunchOptions.botCount - 1);
        this.renderLaunchScreen();
      } },
      { id: 'launch_start', label: 'START', description: 'Begin the selected game mode with these settings.', action: () => {
        this.hide({ preserveInputContext: true });
        if (this._onLaunchMode) {
          this._onLaunchMode(modeId, this.pendingLaunchOptions);
          return;
        }
        if (modeId === 'freeplay') this._onFreeplay?.();
        if (modeId === 'horde') this._onHorde?.();
        if (modeId === 'drift_bomb') this._onDriftBomb?.();
      } },
      ...(modeId === 'aurelia_frontier' ? [{
        id: 'launch_open_editor',
        label: 'OPEN IN EDITOR',
        description: 'Generate the frontier, capture it into the editor buffer, and open editor tools.',
        action: () => {
          this.hide({ preserveInputContext: true });
          this._onOpenModeInEditor?.(modeId, this.pendingLaunchOptions);
        },
      }] : []),
      { id: 'launch_back', label: '← Back', action: () => { this.pendingLaunchMode = null; this.goRoot(); } },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private openMapSelectionScreen(): void {
    const maps = this.getAvailableLaunchMaps();
    const currentMap = this.pendingLaunchOptions.mapId;
    this.screen = 'map_select';
    this.items = [
      { id: 'map_select_header', label: 'Choose Map', header: true, action: () => {} },
      ...maps.map((mapId) => ({
        id: `map_select_${mapId}`,
        label: mapId === currentMap ? `${mapId} (selected)` : mapId,
        description: mapId === currentMap ? 'Currently selected map.' : undefined,
        action: () => {
          this.pendingLaunchOptions.mapId = mapId;
          this.renderLaunchScreen();
        },
      })),
      { id: 'map_select_back', label: '← Back', action: () => this.renderLaunchScreen() },
    ];
    this.selectedIndex = this.items.length > 1 ? 1 : 0;
    this.renderCurrent();
  }

  /**
   * PLAY ONLINE → sign in.
   *
   * An explicit CONTINUE rather than "advance the moment auth succeeds", and the
   * reason is that this screen is a VIEW, not a controller: `AuthHudPanel` binds its
   * auth service lazily by polling, so the moment of success is not observable from
   * here without a second subscription to the same manager. Guessing at that moment
   * is how you end up launching a multiplayer session as an anonymous guest because
   * a snapshot arrived one frame after the click.
   *
   * So the user signs in, sees the panel say so, and presses CONTINUE. One extra key
   * press, and no coupling to when the OAuth round trip happens to land.
   */
  private openLoginScreen(): void {
    this.screen = 'login';
    this.items = [
      {
        id: 'login_header',
        label: 'Sign in to play online',
        header: true,
        action: () => {},
      },
      {
        id: 'login_continue',
        label: 'CONTINUE',
        description: 'Create your character, then host a frontier. Sign in above first — guest access works too.',
        action: () => this.openCharacterScreen(),
      },
      {
        // THE OTHER DIRECTION. A hosted frontier is only useful if other people can find
        // it, and a friend who wants to play with you needs the room list — not your
        // character sheet. So CONTINUE and BROWSE are two peers on the sign-in screen
        // rather than one replacing the other.
        //
        // This item used to be the only exit from this screen, back when CONTINUE meant
        // "open the browser". When CONTINUE became "create a character", this callback had
        // no remaining caller and the browser became unreachable — which would have left
        // a hosted frontier that nobody but its host could ever join.
        id: 'login_browse',
        label: 'BROWSE SERVERS',
        description: 'Join a frontier that somebody else is already hosting.',
        action: () => {
          this.hide();
          this._onOpenMultiplayer?.();
        },
      },
      {
        id: 'login_back',
        label: '← Back',
        action: () => this.goRoot(),
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  /**
   * THE CHARACTER SHEET, and the end of the sign-in path.
   *
   * This replaced `hide(); _onOpenMultiplayer?.()` — the lobby browser — as what CONTINUE
   * does, and the order is the whole point. The browser asks "which server?", which is the
   * wrong first question: a player who has not made a character cannot meaningfully pick
   * a server yet, because the character is what they are bringing to it. So the sheet comes
   * first and the hosting follows from it.
   *
   * The panel is built on first visit and CACHED, for the same reason the auth panel and
   * the info panel are: `setAccessoryPanel` replaces by node identity, so rebuilding per
   * visit would leave the previous node mounted and detached, and the allocator inside
   * carries a name field the player has typed.
   */
  private openCharacterScreen(): void {
    this.characterSelectionFlow = false;
    this.screen = 'character';
    const sheet = this.getCharacterSheet();
    sheet.mountPreview();
    sheet.showEditor(false);
    // Ensure the identity preview (and its rotation loop) is active while the
    // character screen is open — `Menu.show()` sets this once at boot, but the
    // character screen can be re-opened after the menu has been hidden.
    getModeManager()?.setMenuPreviewActive(true);
    void this.refreshSheetFromServer();
    const profile = sheet.getProfile();
    this.items = [
      {
        id: 'character_header',
        label: `${profile.name} — ${FRONTIER_ARCHETYPES[profile.archetypeId].label}`,
        description: 'Name, class and build. Save changes before you host or join.',
        header: true,
        action: () => {},
      },
      {
        id: 'character_join',
        label: 'PLAY ONLINE',
        description: 'Joins the shared frontier with this character — no lobby, no hosting.',
        action: () => this.joinCharacterFrontier(),
      },
      {
        id: 'character_host',
        label: 'HOST AURELIA FRONTIER',
        description: 'Saves this character and opens a hosted frontier as its host.',
        action: () => this.hostCharacterFrontier(),
      },
      {
        id: 'character_host_solo',
        label: 'PLAY SOLO ON THIS CHARACTER',
        description: 'Same character, no server. For trying a build out before hosting it.',
        action: () => this.launchCharacterSolo(),
      },
      {
        id: 'character_back',
        label: '← Back',
        action: () => {
          this.leaveCharacterScreen();
          this.openLoginScreen();
        },
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private openHubCharacterScreen(): void {
    // Ensure the identity system (and its 3D avatar preview) is available even
    // when the game runtime hasn't been loaded yet (code-split menu path).
    if (!this.menuIdentitySystem) {
      const stateManager = Engine.getStateManagerInstance();
      if (stateManager) {
        this.menuIdentitySystem = new MenuIdentitySystem(
          stateManager,
          Engine.getModeManger?.() ?? null,
        );
      }
    }
    this.characterSelectionFlow = true;
    this.screen = 'character';
    const sheet = this.getCharacterSheet();
    sheet.mountPreview();
    sheet.showSelection();
    // Ensure the identity preview (and its rotation loop) is active while the
    // character screen is open.
    getModeManager()?.setMenuPreviewActive(true);
    void this.refreshSheetFromServer();
    this.renderCharacterSelectionActions();
  }

  private getCharacterSheet(): CharacterSheetPanel {
    this.characterSheet ??= new CharacterSheetPanel({
      onCommit: (profile) => this.applyCharacterProfile(profile),
      onSave: () => {
        if (this.characterSelectionFlow) this.returnToCharacterSelection();
      },
      onSelectionChange: () => this.renderCharacterSelectionActions(),
      suggestName: () => this.suggestCharacterName(),
      menuIdentity: this.menuIdentitySystem,
      deleteServerCharacter: this.deleteServerCharacter ?? undefined,
      refreshRoster: () => this.refreshSheetFromServer(),
    });
    return this.characterSheet;
  }

  private renderCharacterSelectionActions(): void {
    const sheet = this.characterSheet;
    if (!this.characterSelectionFlow || this.screen !== 'character' || !sheet || sheet.isEditing()) return;
    const profile = sheet.getProfile();
    const archetype = FRONTIER_ARCHETYPES[profile.archetypeId]?.label ?? profile.archetypeId;
    this.items = [
      {
        id: 'character_select_header',
        label: 'CHARACTER SELECTION',
        description: sheet.hasLocalSave()
          ? `Selected: ${profile.name} · ${archetype}. Choose the highlighted action to play.`
          : 'No character selected yet. Create one before entering the hub.',
        header: true,
        action: () => {},
      },
    ];
    if (sheet.hasLocalSave()) {
      this.items.push({
        id: 'character_enter_hub',
        label: 'ENTER AURELIA HUB',
        description: 'Join the persistent shared world with the selected character.',
        action: () => this.joinCharacterFrontier(),
      });
      if (!sheet.isLocked()) {
        this.items.push({
          id: 'character_edit',
          label: 'EDIT SELECTED CHARACTER',
          description: 'Change this character’s name, class, appearance, and attributes.',
          action: () => this.openCharacterEditor(false),
        });
      }
    }
    this.items.push(
      {
        id: 'character_create',
        label: 'CREATE NEW CHARACTER',
        description: 'Open the character creator and make a new character.',
        action: () => this.openCharacterEditor(true),
      },
      {
        id: 'character_back',
        label: '← BACK TO MAIN MENU',
        action: () => {
          this.leaveCharacterScreen();
          this.goRoot();
        },
      },
    );
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private openCharacterEditor(creating: boolean): void {
    const sheet = this.characterSheet;
    if (!sheet) return;
    sheet.beginEditor(creating);
    this.items = [
      {
        id: 'character_editor_header',
        label: creating ? 'CREATE CHARACTER' : 'EDIT CHARACTER',
        description: creating
          ? 'Complete the form, then choose CREATE CHARACTER below the form to save and return.'
          : 'Save your changes below to return to character selection.',
        header: true,
        action: () => {},
      },
      {
        id: 'character_editor_back',
        label: '← BACK TO CHARACTER SELECTION',
        description: 'Return without saving these edits.',
        action: () => this.returnToCharacterSelection(),
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private returnToCharacterSelection(): void {
    this.characterSheet?.cancelEditor();
    this.characterSheet?.showSelection();
    this.renderCharacterSelectionActions();
  }

  /**
   * Pull the server-held sheets into the character screen's roster, when there are any AND
   * the browser holds nothing.
   *
   * Fire-and-forget: the screen opens immediately on the browser copy and grows the roster
   * when the server answers. A failure (offline, no characters yet, old server) leaves the
   * local sheet untouched — absence of an answer is not an answer.
   *
   * LOCAL-ONLY WHEN LOCAL EXISTS. An earlier version adopted the server copy unconditionally,
   * which clobbered unsaved edits with a stale server default: open the screen, tweak a build,
   * the fetch lands, and the tweak is gone — reading as "my character resets to ranger". The
   * server is the record of COMMITTED characters; the browser copy is the working sheet. A
   * record must never overwrite work in progress.
   */
  private async refreshSheetFromServer(): Promise<void> {
    if (!this.fetchServerCharacters || !this.characterSheet) return;
    // The sheet may have been left behind if the player navigated away mid-fetch: capture it
    // once, compare by identity after the await. A second visit builds nothing new (the panel
    // is cached), so identity comparison is exact rather than heuristic.
    const sheet = this.characterSheet;
    // Skip when the browser already holds a sheet: adopting here would discard whatever the
    // player is editing. The server copy still reaches the game through the join path, and the
    // roster still lists it — selection is explicit, background adoption is not.
    if (sheet.hasLocalSave()) {
      // Still refresh the ROSTER (the list, not the working sheet) so existing server
      // characters are selectable even with local work in progress.
      try {
        const entries = await this.fetchServerCharacters();
        if (this.characterSheet === sheet && this.screen === 'character') {
          sheet.setRoster(entries);
          this.renderCharacterSelectionActions();
        }
      } catch {
        // Offline. The roster stays local-only.
      }
      return;
    }
    try {
      const entries = await this.fetchServerCharacters();
      if (this.characterSheet === sheet && this.screen === 'character') {
        sheet.setRoster(entries);
        const first = entries[0];
        if (first && !sheet.isEditing() && !sheet.hasLocalSave()) {
          sheet.selectRosterEntry(first.characterId);
        } else {
          this.renderCharacterSelectionActions();
        }
      }
    } catch {
      // Offline or unreachable. The local sheet stands; the join path retries.
    }
  }

  /**
   * Commit, then host. The commit is not optional bookkeeping — the server reads the
   * character sheet at join time, so hosting before the write would send the PREVIOUS
   * character and leave the player in a frontier they did not pick.
   */
  /**
   * Commit, then join the one shared frontier.
   *
   * The commit is not optional bookkeeping — same contract as `hostCharacterFrontier`:
   * the server reads the sheet at join time, so joining before the write would send
   * the PREVIOUS character and leave the player in a frontier they did not pick.
   *
   * AND IT JOINS RATHER THAN HOSTS, which is the whole difference from the button
   * below: hosting creates a room owned by this player, and the next player has to
   * find it. `_onJoinCharacter` is wired to `playOnline`, which joins the shared
   * world and hosts it only when nobody has yet — so the first click creates the
   * world and every click after it walks into the same one.
   */
  private joinCharacterFrontier(): void {
    const profile = this.characterSheet?.commit();
    if (profile === undefined) return;
    this.applyCharacterProfile(profile);
    this.leaveCharacterScreen();
    this.hide();
    this._onJoinCharacter?.(profile);
  }

  private hostCharacterFrontier(): void {
    const profile = this.characterSheet?.commit();
    if (profile === undefined) return;
    this.applyCharacterProfile(profile);
    this.leaveCharacterScreen();
    this.hide();
    this._onHostCharacter?.(profile);
  }

  private launchCharacterSolo(): void {
    const profile = this.characterSheet?.commit();
    if (profile === undefined) return;
    this.applyCharacterProfile(profile);
    this.leaveCharacterScreen();
    this.hide({ preserveInputContext: true });
    // Same constant the hosted path uses, and the reason is that they must not diverge:
    // the two paths differ in transport, not in world. A character is a character whether
    // it walks into a local build or a friend's socket, and a player who builds solo and
    // then hosts would otherwise discover two different frontiers.
    this._onLaunchMode?.(AURELIA_FRONTIER_MAP_ID, {
      mapId: AURELIA_FRONTIER_MAP_ID,
      // Zero means "no round timer" on the SOLO path, and it is honoured there because the
      // launch coordinator builds a local room from these options directly rather than
      // through `LobbyManager.createRoom`'s clamps. The hosted path cannot express it that
      // way — see `HostedRoomConfig.persistent`.
      roundLengthSeconds: 0,
      botCount: 0,
    });
  }

  /**
   * Hand the borrowed preview canvas back to the identity panel.
   *
   * Called on every path off the character screen (host, solo, back): the sheet is cached,
   * so without this the canvas would stay inside a hidden node and the customize screen
   * would permanently lose its preview after one visit here.
   */
  private leaveCharacterScreen(): void {
    this.characterSheet?.cancelEditor();
    this.characterSheet?.restorePreview();
  }

  /**
   * Put the committed sheet into the state the rest of the engine already reads.
   *
   * The appearance half is what makes a gender VISIBLE: the silhouette is written onto the
   * same appearance state path the frontier gate already uses, merged rather than replaced
   * so the player's own colours and model variant survive. The archetype half is
   * deliberately NOT written here — `MenuIdentitySystem.applyArchetypeSelection()` owns the
   * appearance that class implies, and two writers of one path is the exact "last one ran
   * wins" bug this screen exists to avoid.
   */
  private applyCharacterProfile(profile: ICharacterProfile): void {
    const stateManager = Engine.getStateManagerInstance();
    if (stateManager === null) return;
    // Delegated, not inlined. The frontier gate applies the SAME silhouette on the SAME
    // paths immediately before spawn, and when both sides held their own copy of this
    // merge the gate's archetype write silently erased what this one had merged — so the
    // gender a player picked never reached their own body. One function, two callers.
    //
    // The archetype half of the profile is deliberately NOT written here:
    // `MenuIdentitySystem.applyArchetypeSelection()` owns the appearance that class
    // implies, and the gate writes it. Two writers of one path is the exact
    // "last one ran wins" bug the camera work just removed.
    applyCharacterSilhouette(stateManager, profile);
  }

  /**
   * A name to re-roll with, from the engine's own generator.
   *
   * `Engine.random` rather than `Math.random`: this codebase's determinism rule is that
   * anything a session can observe comes from the engine's seeded sources, and a name the
   * player is about to see and accept is observable.
   */
  private suggestCharacterName(): string {
    const FIRST = ['Ash', 'Bryn', 'Cael', 'Dara', 'Eir', 'Fen', 'Gale', 'Hale', 'Isen', 'Jorn'];
    const LAST = ['ward', 'fell', 'mere', 'holt', 'brook', 'wick', 'ridge', 'vale', 'thorpe', 'gate'];
    const pick = (list: readonly string[]): string => list[Math.floor(Engine.random.next() * list.length)] ?? '';
    return `${pick(FIRST)}${pick(LAST)}`;
  }

  private openAudioScreen(): void {
    this.screen = 'audio';
    const state = this._audioStateProvider?.() ?? { master: 0.8, music: 0.5, sfx: 0.7, muted: false, toneAvailable: false };
    const fmt = (value: number) => `${Math.round(value * 100)}%`;
    this.items = [
      {
        id: 'audio_header',
        label: state.toneAvailable ? '  Tone.js detected: synth music active' : '  Tone.js not detected: positional SFX still use Web Audio',
        action: () => {},
        header: true,
      },
      { id: 'master_up', label: `Master +10 (${fmt(state.master)})`, action: () => { this._audioAdjust?.('master', 0.1); this.openAudioScreen(); } },
      { id: 'master_down', label: `Master -10 (${fmt(state.master)})`, action: () => { this._audioAdjust?.('master', -0.1); this.openAudioScreen(); } },
      { id: 'music_up', label: `Music +10 (${fmt(state.music)})`, action: () => { this._audioAdjust?.('music', 0.1); this.openAudioScreen(); } },
      { id: 'music_down', label: `Music -10 (${fmt(state.music)})`, action: () => { this._audioAdjust?.('music', -0.1); this.openAudioScreen(); } },
      { id: 'sfx_up', label: `SFX +10 (${fmt(state.sfx)})`, action: () => { this._audioAdjust?.('sfx', 0.1); this.openAudioScreen(); } },
      { id: 'sfx_down', label: `SFX -10 (${fmt(state.sfx)})`, action: () => { this._audioAdjust?.('sfx', -0.1); this.openAudioScreen(); } },
      { id: 'mute', label: state.muted ? 'Unmute Audio' : 'Mute Audio', action: () => { this._audioToggleMute?.(); this.openAudioScreen(); } },
      { id: 'back', label: '← Back', action: () => this.goRoot() },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private setCustomizeActive(active: boolean): void {
    if (active) {
      this._onCustomize?.();
    } else {
      this._onCustomizeExit?.();
    }
  }

  private goRoot(): void {
    if (this.screen === 'character') this.leaveCharacterScreen();
    this.buildRootMenu();
    this.renderCurrent();
  }

  // ─── Minigames (52 action games) ─────────────────────────────────

  /**
   * Browser rows. COPIED from MINIGAME_QUADRANTS when the browser opens and never
   * authored here: the hand-written 51-entry list this replaces was a second owner
   * of the catalogue, so it disagreed with it in both directions — it omitted the
   * Cheetahmen and still advertised 52.
   */
  private _minigameBrowserRows: { entry: MinigameCatalogueEntry; group: string }[] = [];
  private _minigameBrowserPage = 0;
  private _minigamesPerPage = 100;
  private _minigameTotalPages = 0;
  /**
   * The mounted browser overlay, owned here so re-paging REPLACES it. The old
   * version appended a fresh full-screen container per page and never removed the
   * previous one, so paging left a stack of overlays and closed only the top.
   */
  private _minigameBrowserEl: HTMLDivElement | null = null;

  /* ── Live minigame session: owns a rAF loop, a key listener and a scene group ── */
  private _minigameHarness: MinigameHarness | null = null;
  /**
   * The room the game is played in. Borrows the camera pose/fov/layers and
   * `scene.fog`, so it is also the thing that puts all four back on teardown.
   */
  private _minigameStage: MinigameStage | null = null;
  private _minigameGroup: THREE.Group | null = null;
  private _minigameRafId: number | null = null;
  private _minigameKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private _minigameLastTime = 0;
  private _minigameActive = false;
  private _minigameLoopState: { wasRunning: boolean; previousTimeScale: number } | null = null;
  /**
   * The only thing on screen that says how to leave a game.
   *
   * `renderer.setFooter()` writes into the menu, and the menu is `display:none`
   * for the whole session, so the "press ESC" line was being written to a
   * surface nobody could see. A player who did not already know the key was
   * stuck. This element lives in `document.body` and is removed by
   * `_teardownMinigame()`.
   */
  private _minigameHintEl: HTMLDivElement | null = null;

  private openMinigamesScreen(): void {
    this.screen = 'root'; // stay on root, just show minigames options in the items
    this.items = [
      {
        id: 'minigames_back',
        label: '← Back',
        action: () => this.goRoot(),
      },
      {
        id: 'minigames_quickstart',
        label: 'QUICK START',
        description: 'Start the first minigame immediately.',
        action: () => {
          const first = MINIGAME_QUADRANTS[0]?.games[0];
          if (first) this._launchMinigame(first);
        },
      },
      {
        id: 'minigames_browse',
        label: 'BROWSE ALL 53 GAMES',
        description: 'Pick any of the 53 action games and play it here.',
        action: () => { this._showMinigameBrowser(); },
      },
    ];
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private _showMinigameBrowser(): void {
    this._minigameBrowserRows = MINIGAME_QUADRANTS.flatMap((quadrant) =>
      quadrant.games.map((entry) => ({ entry, group: quadrant.title })),
    );
    this._minigameBrowserPage = 0;
    this._minigameTotalPages = Math.max(
      1,
      Math.ceil(this._minigameBrowserRows.length / this._minigamesPerPage),
    );
    this._renderMinigameBrowserPage(0);
    this.renderer.show();
    this.renderer.setUpdatesPanelVisible(false);
    this.renderer.setAccessoryPanel(null);
  }

  private _renderMinigameBrowserPage(page: number): void {
    // Replace, do not stack. See `_minigameBrowserEl`.
    this._removeMinigameBrowser();
    this._minigameBrowserPage = page;

    const start = page * this._minigamesPerPage;
    const pageRows = this._minigameBrowserRows.slice(start, start + this._minigamesPerPage);

    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.top = '0';
    container.style.left = '0';
    container.style.width = '100%';
    container.style.height = '100%';
    container.style.overflowY = 'auto';
    container.style.boxSizing = 'border-box';
    container.style.background = 'rgba(6,11,22,0.93)';
    // ABOVE the menu chrome, not merely above the canvas.
    //
    // The menu root is `OGUI.zMenu` (9000) and it paints an opaque scrim across
    // the whole viewport. A literal `1000` here put every card UNDER that scrim:
    // the browser looked dimmed behind the menu, and because the scrim is the
    // thing the pointer actually landed on, no card was ever clickable. The
    // synthetic `.click()` in the test dispatches straight to the handler, so it
    // never saw the difference.
    //
    // `zDialog` is the menu's own token for "a modal above the menu", so the
    // number has one owner and the two cannot drift apart again.
    container.style.zIndex = String(OGUI.zDialog);
    container.style.padding = '20px';
    container.style.color = '#fff';
    container.style.fontFamily = 'sans-serif';
    this._minigameBrowserEl = container;

    const header = document.createElement('div');
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.marginBottom = '20px';

    const title = document.createElement('span');
    title.textContent = `Minigames Browser (${this._minigameBrowserRows.length} games)`;
    header.appendChild(title);

    const close = document.createElement('button');
    close.id = 'minibrowser-close';
    close.textContent = 'Close';
    close.style.cssText =
      'background:transparent; border:1px solid rgba(255,255,255,0.3); color:#fff; padding:2px 10px; font-size:12px; cursor:pointer;';
    close.addEventListener('click', () => this._closeMinigameBrowser());
    header.appendChild(close);
    container.appendChild(header);

    if (this._minigameTotalPages > 1) {
      const pagination = document.createElement('div');
      pagination.style.margin = '10px 0';
      pagination.style.display = 'flex';
      pagination.style.justifyContent = 'center';
      pagination.style.gap = '10px';
      for (let p = 0; p < this._minigameTotalPages; p++) {
        const btn = document.createElement('button');
        btn.textContent = `${p + 1}`;
        btn.style.cssText = `padding:4px 8px; border:none; border-radius:4px; color:#fff; cursor:pointer; background:${
          page === p ? '#7fb2ff' : 'rgba(255,255,255,0.2)'
        };`;
        btn.addEventListener('click', () => {
          this._renderMinigameBrowserPage(p);
        });
        pagination.appendChild(btn);
      }
      container.appendChild(pagination);
    }

    const grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(150px, 1fr))';
    grid.style.gridGap = '10px';
    grid.style.marginTop = '10px';

    for (const row of pageRows) {
      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.gameId = row.entry.id;
      card.style.cssText =
        'background:rgba(255,255,255,0.1); border:1px solid rgba(255,255,255,0.3); border-radius:6px; padding:10px; cursor:pointer; min-height:80px; display:flex; flex-direction:column; justify-content:center; gap:4px; color:#fff; text-align:left; font:inherit;';
      card.addEventListener('mouseenter', () => {
        card.style.background = 'rgba(255,255,255,0.2)';
      });
      card.addEventListener('mouseleave', () => {
        card.style.background = 'rgba(255,255,255,0.1)';
      });
      card.addEventListener('click', () => this._launchMinigame(row.entry));

      const label = document.createElement('span');
      label.style.fontSize = '13px';
      label.textContent = row.entry.label;
      card.appendChild(label);

      const group = document.createElement('span');
      group.style.fontSize = '10px';
      group.style.opacity = '0.7';
      group.textContent = row.group;
      card.appendChild(group);

      const id = document.createElement('span');
      id.style.fontSize = '10px';
      id.style.opacity = '0.55';
      id.textContent = row.entry.id;
      card.appendChild(id);

      grid.appendChild(card);
    }

    container.appendChild(grid);
    document.body.appendChild(container);
  }

  private _closeMinigameBrowser(): void {
    this._removeMinigameBrowser();
    this.openMinigamesScreen();
  }

  private _removeMinigameBrowser(): void {
    this._minigameBrowserEl?.remove();
    this._minigameBrowserEl = null;
  }

  /**
   * Play one catalogue game inside the menu.
   *
   * The game is a real, ticked harness session — not a menu item that says one is
   * coming. `createAction52Registry()` is the same registry the catalogue test
   * walks, so an id that resolves here is the id that was authored.
   */
  private _launchMinigame(entry: MinigameCatalogueEntry): void {
    this._removeMinigameBrowser();
    this.hide({ preserveInputContext: true });

    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    if (!scene || !camera) {
      console.warn('[MainMenu] Minigame launch failed: engine scene not ready');
      this.show();
      return;
    }

    // Anchor the game to the pose the menu was already framing, so the diorama
    // is built where the front end already had the camera.
    const group = new THREE.Group();
    group.position.copy(this.findMenuPlayerPosition());

    // The harness names the container it is handed (`minigame_harness_scene`), so
    // the menu's name for its own stage is written AFTER construction — before it,
    // the harness silently wins and the scene graph reads as if the menu never
    // owned a group. The name is also what a player-visible probe looks for.
    const harness = new MinigameHarness(createAction52Registry(), group, camera);
    group.name = 'minigame_stage';
    scene.add(group);

    try {
      harness.switchTo(entry.id);
    } catch (error) {
      console.error(`[MainMenu] Minigame "${entry.id}" failed to start:`, error);
      harness.dispose();
      scene.remove(group);
      this.show();
      return;
    }

    this._minigameGroup = group;
    this._minigameHarness = harness;

    // The stage owns the room: 3/4 camera, light, floor, sky, and the layer
    // mask that keeps the engine's world out of the frame. It borrows the
    // camera and `scene.fog`, so it is the thing that must give them back.
    const stage = new MinigameStage(scene, camera);
    try {
      stage.mount(group);
    } catch (error) {
      console.error(`[MainMenu] Minigame stage for "${entry.id}" failed:`, error);
      stage.unmount();
      harness.dispose();
      scene.remove(group);
      this._minigameGroup = null;
      this._minigameHarness = null;
      this.show();
      return;
    }
    this._minigameStage = stage;
    this._minigameActive = true;

    // The minigame's RAF advances its own game logic; the engine loop owns the
    // actual scene render. Run that loop for the session, but freeze the world
    // update channel so a paused match behind the isolated stage stays paused.
    const wasRunning = Engine.isEngineLoopRunning();
    this._minigameLoopState = {
      wasRunning,
      previousTimeScale: Engine.getEngineTimeScale(),
    };
    Engine.setEngineTimeScale(0);
    if (!wasRunning) Engine.startEngineLoop();

    this._minigameLastTime = performance.now();
    const tick = (time: number): void => {
      if (!this._minigameActive) return;
      // Clamp dt so a tab that was backgrounded does not step every mover through
      // a quarter second of simulation on its first frame back.
      const dt = Math.min((time - this._minigameLastTime) / 1000, 0.1);
      this._minigameLastTime = time;
      // Objects a game spawns inside `tick` are born on layer 0, which this
      // camera does not render. Stamped before the tick so the frame the game
      // builds is the frame that is drawn.
      this._minigameStage?.syncLayer(dt);
      this._minigameHarness?.tick(dt);
      this._minigameRafId = requestAnimationFrame(tick);
    };
    this._minigameRafId = requestAnimationFrame(tick);

    this._minigameKeyHandler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Swallowed in the capture phase: the menu's own key handler is still bound,
      // and Escape must close the minigame, not the menu behind it.
      e.preventDefault();
      e.stopPropagation();
      this.exitMinigame();
    };
    window.addEventListener('keydown', this._minigameKeyHandler, true);
    this.renderer.setFooter(`MINIGAME — ${entry.label}    [ ESC ] back to menu`);
    this._minigameHintEl = this._buildMinigameHint(entry);
  }

  /**
   * The in-game hint, mounted above the canvas.
   *
   * Top-centre rather than bottom-centre: the engine's own debug bar
   * (Menu / Control Tower / Debug / Editor / Play) already owns the bottom
   * strip, and a second bar there would overlap it — the same "two owners of
   * one band" shape as the updates panel over the menu rows.
   */
  private _buildMinigameHint(entry: MinigameCatalogueEntry): HTMLDivElement {
    const hint = document.createElement('div');
    hint.id = 'minigame-hint';
    hint.setAttribute('aria-live', 'polite');
    const title = document.createElement('div');
    title.textContent = `MINIGAME — ${entry.label}`;
    const featureLabel = document.createElement('div');
    featureLabel.textContent = 'ENGINE FEATURE';
    const feature = document.createElement('div');
    feature.id = 'minigame-feature';
    feature.textContent = requireFeature(entry.feature).summary;
    const exitHint = document.createElement('div');
    exitHint.textContent = '[ ESC ] back to menu';
    hint.append(title, featureLabel, feature, exitHint);
    Object.assign(hint.style, {
      position: 'fixed',
      top: '16px',
      left: '0',
      right: '0',
      width: 'min(560px, calc(100vw - 32px))',
      margin: '0 auto',
      boxSizing: 'border-box',
      padding: '12px 16px',
      borderRadius: '8px',
      background: 'rgba(8, 14, 26, 0.72)',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      color: '#d6e2ff',
      font: '12px Inter, system-ui, sans-serif',
      letterSpacing: '1px',
      textAlign: 'center',
      pointerEvents: 'none',
      zIndex: String(OGUI.zMenu),
    } satisfies Partial<CSSStyleDeclaration>);
    Object.assign(featureLabel.style, {
      marginTop: '10px',
      color: '#91a8d7',
      fontSize: '10px',
      fontWeight: '700',
    } satisfies Partial<CSSStyleDeclaration>);
    Object.assign(feature.style, {
      marginTop: '4px',
      color: '#ffffff',
      fontSize: '13px',
      lineHeight: '1.4',
      letterSpacing: '0.2px',
    } satisfies Partial<CSSStyleDeclaration>);
    Object.assign(exitHint.style, {
      marginTop: '8px',
      color: '#aab8d4',
      fontSize: '10px',
    } satisfies Partial<CSSStyleDeclaration>);
    document.body.appendChild(hint);
    return hint;
  }

  private exitMinigame(): void {
    this._teardownMinigame();
    this.show();
  }

  /**
   * Stand the live session down. Idempotent and safe when nothing is running:
   * `hide()` and `destroy()` both call it, and a launch calls `hide()` before it
   * has created anything.
   */
  private _teardownMinigame(): void {
    const wasActive = this._minigameActive;
    this._minigameActive = false;
    if (this._minigameRafId !== null) {
      cancelAnimationFrame(this._minigameRafId);
      this._minigameRafId = null;
    }
    if (this._minigameKeyHandler) {
      window.removeEventListener('keydown', this._minigameKeyHandler, true);
      this._minigameKeyHandler = null;
    }
    // The stage first: it gives back the camera pose/fov/layers and scene.fog
    // while the group it hands back to is still in the graph.
    this._minigameStage?.unmount();
    this._minigameStage = null;
    if (this._minigameLoopState) {
      const { wasRunning, previousTimeScale } = this._minigameLoopState;
      this._minigameLoopState = null;
      if (!wasRunning) Engine.stopEngineLoop();
      Engine.setEngineTimeScale(previousTimeScale);
    }
    this._minigameHarness?.dispose();
    this._minigameHarness = null;
    if (this._minigameHintEl) {
      this._minigameHintEl.remove();
      this._minigameHintEl = null;
    }
    if (this._minigameGroup) {
      Engine.getEngineScene()?.remove(this._minigameGroup);
      this._minigameGroup = null;
    }
    if (wasActive) this.renderer.setFooter('');
  }

  private enableIdentityPanel(compact: boolean): void {
    if (!this._identityPanel) return;
    const anyPanel = this._identityPanel as unknown as { setCompactMode?: (compact: boolean) => void };
    if (typeof anyPanel.setCompactMode === 'function') {
      anyPanel.setCompactMode(compact);
    }
    this._identityPanel.style.display = 'flex';
  }

  private promptSaveName(): void {
    const name = prompt('Level name:');
    if (typeof name === 'string' && name && name.trim().length > 0) {
      this._onSaveMap?.((name || '').trim());
      this.hide();
    }
  }

  // ─── Rendering delegation ────────────────────────────────────────

  /**
   * WHICH BACKDROP DOES THIS SCREEN WANT?
   * ======================================
   *
* `vista` — the root menu, sign in, and host match: a landscape behind the front end, with
 *   the composition chosen per screen (see `backdropCompositionFor`). The vista builds
 *   itself on the way in and puts itself away on the way out, as a consequence of this
 *   answer.
 *
 *   The root menu joined this list on 2026-10-04. It used to take `menu`, which framed the
 *   character 3.8 m away — and at boot there is no character yet, so
 *   `findMenuPlayerPosition` fell back to the world origin and the menu framed whatever the
 *   showcase scene had standing there. It was reported as "the benchmark shows through the
 *   menu", which is exactly what it was: not a render fault but a camera pointed at the
 *   wrong subject, and there was nothing at the origin to point at.
 *
 * `menu` — the character screen and the panels behind it: a held shot of the character
   *   against the clear colour. No 3D backdrop, no fog to put back, nothing to leak.
   *
   * ONE PLACE, and that is the point. This decision used to be spread across `show()`,
   * `goRoot()` and `openLoginScreen()`, each of which had to remember, and a fourth
   * screen that wanted the vista would have silently got a character shot instead — which
   * is not a crash, so nothing would have said so. A screen that exists is a screen that
   * has been asked this question.
   */
  private wantsVistaBackdrop(): boolean {
    return this.screen === 'root' || this.screen === 'login' || this.screen === 'play';
  }

  /**
   * Which picture the backdrop shows for THIS screen.
   *
   * The menu wants a landscape, the sign-in and host-match want the monolith, and they are
   * deliberately two pictures rather than one: the menu is "the game you are about to open"
   * and the sign-in is "the game you are about to enter". Sharing the monolith made the menu
   * read as a sub-screen of multiplayer; leaving the sign-in with nothing to reveal would
   * have cost it the other half.
   *
   * Called only on screens that already want the vista, so the character screen never
   * reaches the vista at all.
   */
  private backdropCompositionFor(): FrontEndBackdropComposition {
    return this.screen === 'root' ? 'mainMenu' : 'login';
  }

  /**
   * Point the camera at this screen's picture.
   *
   * ORDER IS LOAD-BEARING, and it is the reason this is a method rather than an assignment
   * scattered through the screens. `setFrontEndCameraMode` notifies listeners before it
   * returns, so a vista that is losing the camera has already torn itself down and put
   * back the transform it took by the time `applyMenuCamera()` runs. Written the other way
   * round, the teardown would land on top of the new shot one frame later — a single-frame
   * jump on every Back press, which is exactly the sort of thing that gets reported as
   * "the camera fights the menu" and never traced.
   */
  private applyScreenBackdrop(): void {
    // UI-002: a pause menu is a pure DOM overlay and must NOT take the camera.
    // Leaving the front-end mode at `game` keeps the frozen match exactly where
    // the player left it — no re-pose, no new scene/camera — and crucially never
    // sets `vista`, which is the assignment that starts LoginVista and paints the
    // "second landscape" behind the menu on every in-game Escape.
    if (this.asPauseMenu) {
      return;
    }
    // Composition BEFORE the mode, and that order is the whole point. `setFrontEndCameraMode`
    // notifies its listeners synchronously, and the vista's listener calls `start()` on the
    // frame it hears `'vista'`. So a composition set after this line would arrive one rebuild
    // too late: the menu would come up on the sign-in's monolith and swap to its own
    // landscape a navigation later, which is the single-frame jump this method's shape
    // exists to prevent. `setComposition` on a not-yet-running vista is just a field write.
    if (this.wantsVistaBackdrop()) {
      this._setBackdropComposition?.(this.backdropCompositionFor());
    }
    setFrontEndCameraMode(this.wantsVistaBackdrop() ? 'vista' : 'menu');
    // Written unconditionally on the menu path, not only when the mode changed: coming
    // back from the fly-through demo leaves the mode already at `menu` and the camera
    // somewhere else entirely, and re-posing is the whole job here.
    //
    // Asked of the stage rather than re-derived from `wantsVistaBackdrop()` on purpose.
    // Both would answer the same thing today; the stage is the thing that knows, so a
    // future owner that claims `menu` without going through this method is respected
    // instead of being overwritten. The polarity is also the opposite of the guards this
    // replaced: those asked "is anybody ELSE driving?" and stood aside, which is how a
    // camera ends up owned by nobody; this asks "am I the owner?" and writes if so.
    if (ownsFrontEndCamera('menu')) this.applyMenuCamera();
  }

  private renderCurrent(): void {
    // Backdrop first, and unconditionally. This is the same shape as the two calls below
    // and for the same reason: a screen that forgets leaves the previous screen's picture
    // behind it, and a character shot showing through the settings panel reads as a bug
    // rather than as a missed line.
    this.applyScreenBackdrop();

    // Dropped FIRST on every screen, and re-set only by the screen that owns it.
    //
    // The alternative is clearing it in each branch, which is four more places to
    // forget — and the failure is silent and sticky: a login panel left mounted under
    // a settings screen or the launch menu, floating over the vista with nobody
    // owning it. Clearing unconditionally costs one call and cannot drift.
    this.renderer.clearBottomPanel();
    // The scrim matches the backdrop. A screen with the monolith behind it wants a scrim
    // thin enough to see it; every other screen has nothing behind it to protect.
    // A pause menu has nothing behind it but the frozen match, so it takes the flat
    // menu scrim (UI-002) rather than the vista scrim.
    this.renderer.setVistaBackdrop(this.asPauseMenu ? false : this.wantsVistaBackdrop());

    const screenTitle: Record<MenuScreen, string> = {
      root: 'NEXUS ENGINE',
      play: 'Play',
      launch: 'Launch Settings',
      map_select: 'Choose Map',
      customize: 'Customize',
      levels: 'Scripted Levels',
      modes: 'Game Modes',
      tools: 'Tools & Settings',
      load: 'Load Level',
      save: 'Save Level',
      audio: 'Audio Mixer',
      options: 'Feature Toggles',
      presets: 'Feature Presets',
      login: 'Sign In',
      character: 'Your Character',
      settings: 'Settings',
    };

    const sub: SubMenuDef = {
      title: screenTitle[this.screen],
      subtitle: this.screen === 'root'
        ? undefined
        : 'Use ESC to go back',
      items: this.items.map((item, i) => ({
        label: item.label,
        selected: i === this.selectedIndex,
        header: item.header,
        toggleState: item.getToggle?.(),
        description: item.description,
      })),
    };
    this.renderer.render(sub);
    if (this.screen === 'customize' && this._identityPanel instanceof HTMLElement) {
      this.enableIdentityPanel(false);
      this.renderer.setAccessoryPanel(this._identityPanel);
      this.renderer.setUpdatesPanelVisible(false);
    } else if (this.screen === 'settings') {
      this.renderer.setAccessoryPanel(this.settingsPanel.element);
      this.renderer.setUpdatesPanelVisible(false);
    } else if (this.screen === 'character') {
      // The accessory column, because this is the one screen whose content is a FORM and
      // not a list of actions — same treatment as the settings panel. Built on first
      // visit and cached on the instance; see `characterSheet`.
      const sheet = this.characterSheet;
      if (sheet !== null) this.renderer.setAccessoryPanel(sheet.getElement());
      this.renderer.setUpdatesPanelVisible(false);
    } else if (this.screen === 'login') {
      // Bottom-centre, not the accessory column. Mounted HERE because
      // `renderCurrent` is the only place that decides which panel belongs to which
      // screen — a screen that mounts its own panel survives until something else
      // overwrites it.
      if (this.authPanel === null) this.authPanel = new AuthHudPanel();
      this.authPanel.setWideLayout(true);
      this.renderer.setBottomPanel(this.authPanel.getElement());
      this.renderer.setAccessoryPanel(null);
      this.renderer.setUpdatesPanelVisible(false);
    } else if (this.screen === 'root') {
      this.renderer.setAccessoryPanel(null);
      this.renderer.setUpdatesPanelVisible(true);
      if (this._identityPanel instanceof HTMLElement) {
        this._identityPanel.style.display = 'none';
      }
    } else {
      this.renderer.setAccessoryPanel(null);
      this.renderer.setUpdatesPanelVisible(false);
      if (this._identityPanel instanceof HTMLElement) {
        this._identityPanel.style.display = 'none';
      }
    }

    if (this.screen === 'root') {
      this.renderer.setFooter('F1: Toggle Menu • F3: Debug • F6: Debug Panel • F9: Camera Flythrough Demo');
    } else {
      this.renderer.setFooter('ESC to go back • deterministic multiplayer • editor-ready');
    }
  }

  // ─── Navigation ──────────────────────────────────────────────────

  private selectableIndices(): number[] {
    return this.items.map((it, i) => (it.header ? -1 : i)).filter((i) => i >= 0);
  }

  private moveSelection(dir: -1 | 1): void {
    const selectable = this.selectableIndices();
    if (selectable.length === 0) return;
    const curPos = selectable.indexOf(this.selectedIndex);
    let next = curPos + dir;
    if (next < 0) next = selectable.length - 1;
    if (next >= selectable.length) next = 0;
    this.selectedIndex = selectable[next];
    this._playUiSound?.('navigate');
    this.renderCurrent();
  }

  private activateSelection(): void {
    const item = this.items[this.selectedIndex];
    if (item && !item.header) {
      this._playUiSound?.('confirm');
      item.action();
    }
  }

  // ─── Keyboard ────────────────────────────────────────────────────

  private _attachKeyboard(): void {
    this._keyHandler = (e: KeyboardEvent) => {
      if (!this._visible) return;

      if (document.activeElement instanceof HTMLInputElement ||
          document.activeElement instanceof HTMLTextAreaElement) return;

      // The minigame browser is a DOM modal sitting ABOVE this menu. Its cards
      // are the live controls, so the menu must not answer too: an ArrowDown
      // would move a selection nobody can see and Enter would fire whatever was
      // highlighted underneath the overlay. Escape is the one key it shares,
      // and there it closes the browser rather than the menu behind it.
      if (this._minigameBrowserEl) {
        if (e.key === 'Escape') {
          e.preventDefault();
          this._closeMinigameBrowser();
        }
        return;
      }

      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          this.moveSelection(-1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          this.moveSelection(1);
          break;
        case 'Enter':
          e.preventDefault();
          this.activateSelection();
          break;
        case 'Escape':
          e.preventDefault();
          if (this.screen !== 'root') {
            this.goRoot();
          } else {
            this.hide();
          }
          break;
      }
    };
    window.addEventListener('keydown', this._keyHandler);
  }

  // ─── Mouse support ───────────────────────────────────────────────

  hoverIndex(index: number): void {
    if (index >= 0 && index < this.items.length && !this.items[index].header) {
      if (this.selectedIndex !== index) {
        this._playUiSound?.('navigate');
      }
      this.selectedIndex = index;
      this.renderer.updateSelection(index);
    }
  }

  clickIndex(index: number): void {
    if (index >= 0 && index < this.items.length && !this.items[index].header) {
      this.selectedIndex = index;
      this.activateSelection();
    }
  }

  private findMenuPlayerPosition(): THREE.Vector3 {
    const entityManager = Engine.getEntityManager();
    const localPlayers = entityManager?.getEntitiesWithComponent('localPlayer');
    if (!localPlayers || localPlayers.length === 0) {
      return _STATIC_PLAYER_POS.set(0, 1.35, 0);
    }
    const transform = localPlayers[0].getTransform();
    return _STATIC_PLAYER_POS.set(transform.position.x, transform.position.y, transform.position.z);
  }

  /**
   * Put the camera on the menu's held frame. One write, once, per time the menu takes
   * the camera.
   *
   * NOT IN A LOOP. That is the whole change. The previous implementation ran a
   * requestAnimationFrame orbit and re-wrote the transform every frame, which meant
   * (a) the main menu never sat still, (b) it was driven by a wall clock while
   * everything else in the session was driven by the game clock, and (c) it had to
   * re-check whether it was still allowed to exist, every frame, forever.
   *
   * None of that is a concern now. FrontEndCameraStage guarantees a single owner, so
   * there is nothing to check and nothing to fight, and a static menu needs no clock at
   * all. updateMatrixWorld() is called because lookAt only writes the quaternion's
   * backing fields - without it the first frame can be rendered from a stale matrix.
   */
  private applyMenuCamera(): void {
    const engineCamera = Engine.getEngineCamera();
    if (!engineCamera) return;

    const playerPos = this.findMenuPlayerPosition();
    engineCamera.position.set(
      playerPos.x,
      playerPos.y + MENU_CAMERA_HEIGHT_METRES,
      playerPos.z + MENU_CAMERA_DISTANCE_METRES,
    );
    engineCamera.up.set(0, 1, 0);
    _STATIC_LOOKAT.set(
      playerPos.x,
      playerPos.y + MENU_CAMERA_LOOK_AT_HEIGHT_METRES,
      playerPos.z,
    );
    engineCamera.lookAt(_STATIC_LOOKAT);
    engineCamera.updateMatrixWorld();
  }

  // ─── Cleanup ─────────────────────────────────────────────────────

  destroy(): void {
    // A destroyed menu must not leave a minigame ticking into a scene it no
    // longer owns, nor a browser overlay on the document body.
    this._teardownMinigame();
    this._removeMinigameBrowser();
    this.commerceShopPanel?.destroy();
    this.commerceShopPanel = null;
    // Stand down rather than restore. There is no loop to cancel and nothing this menu
    // captured to put back, so the only thing left is to make sure a destroyed menu is
    // not still holding the camera — otherwise the next menu's first frame is written
    // over by an object that is supposed to be gone.
    setFrontEndCameraMode('game');
    // Stops a running fly-through and restores the camera, lighting, fog and
    // input context before the key listener goes away — otherwise the system
    // would be torn down still holding the camera it is supposed to give back.
    this.flythrough.setExitHandler(null);
    this.flythrough.setStartHandler(null);
    disposeFlythroughCameraSystem();
    // Same for the forest benchmark: a running walk would keep writing the
    // camera, the fog and the simulation time scale after the menu is gone.
    this.verdant.setExitHandler(null);
    this.verdant.setStartHandler(null);
    disposeVerdantHollowSystem();
    if (this._keyHandler) window.removeEventListener('keydown', this._keyHandler);
    // Also stops `AuthHudPanel`'s binding poll — a panel left alive keeps a 1 s
    // `setInterval` running against a torn-down runtime.
    this.authPanel?.destroy();
    this.authPanel = null;
    // The settings panel's rebind capture listens on `window` in the capture
    // phase; a capture armed when the menu is destroyed would keep swallowing
    // the player's keys and could still write a binding afterwards.
    this.settingsPanel?.destroy();
    this.renderer.destroy();
  }
}
