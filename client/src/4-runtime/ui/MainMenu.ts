/**
 * MainMenu (NEXUS ENGINE v0.1.4 - Optimized)
 *
 * Central hub for the game engine — high performance, zero GC allocations.
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import * as THREE from 'three';
import { MainMenuRenderer, SubMenuDef } from './MainMenuRenderer';
import { setContext } from '@engine/1-kernel/core/public-api';
import {
  createFlythroughCameraSystem,
  disposeFlythroughCameraSystem,
  isFlythroughCameraActive,
} from '@engine/4-runtime/runtime/flythrough/FlythroughCameraRuntime';
import type { FlythroughCameraSystem } from '@engine/2-systems/render/cinematic';
import { buildInfoPanel } from './MainMenuInfoPanel';
import { AuthHudPanel } from './AuthHudPanel';
import { isLoginVistaDriving } from '@engine/4-runtime/runtime/login/LoginVista';
import { SettingsPanel, loadSettingsState, saveSettingsState, applyDebugGraphicsSettings, type SettingsState } from './SettingsPanel';
import { getModeManager } from '../../2-systems/gameplay/modes/ModeManager';

// Pre-allocated static vectors to prevent GC allocations during menu display
const _STATIC_LOOKAT = new THREE.Vector3();
const _STATIC_TARGET = new THREE.Vector3();
const _STATIC_PLAYER_POS = new THREE.Vector3(0, 1.35, 0);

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
  | 'multiplayer'
  | 'login'
  | 'settings'
  | 'info';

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
  private _menuCameraFrame: number | null = null;
  private _menuCameraAngle = 0;
  private _menuCameraCurrent = new THREE.Vector3();
  private _menuCameraOriginalPosition: { x: number; y: number; z: number } | null = null;
  private _menuCameraOriginalRotation: { x: number; y: number; z: number } | null = null;
  private _menuOriginalBackground: THREE.Color | null = null;
  private _menuOriginalFog: THREE.FogBase | null = null;

  /* ── External callbacks ────────────────────────────────────────── */
  private _onFreeplay: (() => void) | null = null;
  private _onQuickStart: (() => void) | null = null;
  private _onStartLevel: ((levelId: string) => void) | null = null;
  private _onOpenEditor: (() => void) | null = null;
  private _onOpenMultiplayer: (() => void) | null = null;
  private _onLaunchMode: ((modeId: string, options: GameModeLaunchOptions) => void) | null = null;
  private _onHorde: (() => void) | null = null;
  private _onDriftBomb: (() => void) | null = null;
  private _onLaunchMinecraftSlice: (() => void) | null = null;
  private _onOpenModeInEditor: ((modeId: string, options: GameModeLaunchOptions) => void) | null = null;
  private _onLoadMap: ((name: string) => void) | null = null;
  private _onSaveMap: ((name: string) => void) | null = null;
  private _onExit: (() => void) | null = null;
  private _onCustomize: (() => void) | null = null;
  private _onCustomizeExit: (() => void) | null = null;
  private _levelProvider: (() => LevelMenuEntry[]) | null = null;
  private _mapListProvider: (() => string[]) | null = null;
  private _featureProvider: (() => { key: string; label: string; enabled: boolean }[]) | null = null;
  private _featureToggle: ((key: string) => void) | null = null;
  private _featureConfigure: ((config: Record<string, boolean>) => void) | null = null;
  private _audioStateProvider: (() => AudioMenuState) | null = null;
  private _audioAdjust: ((channel: AudioMenuChannel, delta: number) => void) | null = null;
  private _audioToggleMute: (() => void) | null = null;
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
  /**
   * The controls reference panel, built once on first use.
   *
   * Cached because it is rendered from `FlythroughKeymap`, and rebuilding it per
   * visit would hand `renderCurrent` a fresh node each time — the accessory
   * panel swaps by node identity, so a rebuild mid-render leaves the previous
   * one mounted and detached rather than replacing it.
   */
  private infoPanel: HTMLElement | null = null;
  /**
   * The sign-in panel, built on first visit to the login screen.
   *
   * Cached for the same reason `infoPanel` is: `setAccessoryPanel` replaces by node
   * identity, so rebuilding per visit would leave the previous node mounted and
   * detached. `AuthHudPanel` additionally starts a 1 s binding poll in its
   * constructor, so a rebuild per visit would leak a timer per visit.
   */
  private authPanel: AuthHudPanel | null = null;
  /**
   * The cinematic fly-through.
   *
   * Constructed here rather than lazily on the menu entry so the F9 hotkey
   * exists from boot — a hotkey that only works after you have found the entry
   * that creates it is not a hotkey. It is a singleton, so a second MainMenu
   * gets the same instance instead of a second camera owner.
   */
  private readonly flythrough: FlythroughCameraSystem;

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
    });
    this.renderer = new MainMenuRenderer();
    this.renderer.onHover = (i: number) => this.hoverIndex(i);
    this.renderer.onClick = (i: number) => this.clickIndex(i);
    this.settingsState = loadSettingsState();
    this.settingsPanel = new SettingsPanel(this.settingsState);
    this.settingsPanel.onApply(() => this.applySettings());
    this.settingsPanel.onBack(() => { this.applySettings(); this.goRoot(); });
    this.settingsPanel.onChange((state) => { this.settingsState = state; });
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
  onOpenMultiplayer(cb: () => void): void { this._onOpenMultiplayer = cb; }
  onLaunchMode(cb: (modeId: string, options: GameModeLaunchOptions) => void): void { this._onLaunchMode = cb; }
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
  setAudioAdjust(fn: (channel: AudioMenuChannel, delta: number) => void): void { this._audioAdjust = fn; }
  setAudioToggleMute(fn: () => void): void { this._audioToggleMute = fn; }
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

  // ─── Visibility ──────────────────────────────────────────────────

  show(): void {
    if (this._visible) return;
    this._visible = true;
    this.screen = 'root';
    setContext('ui');
    getModeManager()?.setMenuPreviewActive(true);
    this.setCustomizeActive(false);
    this.buildRootMenu();
    this.renderer.show();
    this._menuCameraAngle = 0;
    // Camera ownership is exclusive. The fly-through drives the same camera from
    // the engine update phase, and two writers on one transform is not a blend —
    // it is whichever one ran last, which flickers between the menu orbit and the
    // cinematic path once per frame.
    //
    // The login vista is a THIRD writer and needed the same guard, so it announces
    // itself the same way. It matters more here than it does for the fly-through:
    // the orbit below is a 3.8 m close orbit around the PLAYER, framed on their
    // chest, which is right for a character showcase and wrong for a login vista.
    // Before this check the two fought every frame from opposite ends of the scale —
    // the vista at 300 m and 62° FOV, the menu at 3.8 m and whatever the last set.
    if (!isFlythroughCameraActive() && !isLoginVistaDriving()) {
      this.startMenuCameraMotion();
    }
    this.renderCurrent();
  }

  hide(options?: { preserveInputContext?: boolean }): void {
    const wasVisible = this._visible;
    this._visible = false;
    this.renderer.hide();
    this.setCustomizeActive(false);
    getModeManager()?.setMenuPreviewActive(false);
    // State transitions may hide an already-hidden menu after play captured
    // the pointer. Only a real menu dismissal should restore input context.
    if (wasVisible && !options?.preserveInputContext) {
      setContext(Engine.getAuthoritativeInputContext());
    }
    this.stopMenuCameraMotion();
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
        id: 'play',
        label: 'HOST MATCH / SOLO',
        description: 'Choose game mode (Horde, Bomb Defusal, RTS, Minecraft Slice, Sandbox) and start playing.',
        action: () => this.openPlayScreen(),
      },
      {
        id: 'settings',
        label: 'SETTINGS',
        description: 'Adjust touch, graphics presets, and audio preferences.',
        action: () => this.openSettingsScreen(),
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
        id: 'flythroughControls',
        label: 'TECH DEMO — CONTROLS',
        description: 'Every fly-through hotkey, the URL parameters that shape a run, and the keys the engine has already claimed.',
        action: () => this.openInfoScreen(),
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
   * The fly-through controls reference.
   *
   * An ordinary screen rather than a direct panel mount, so it clears itself on
   * ESC and gets a title and a footer like every other one. The reference itself
   * lives in the accessory panel; the item list carries only the way back, so the
   * list is not empty and the selection index stays valid.
   */
  private openInfoScreen(): void {
    this.infoPanel ??= buildInfoPanel();
    this.screen = 'info';
    this.items = [
      { id: 'back', label: '← Back', action: () => this.goRoot() },
    ];
    this.selectedIndex = 0;
    this.renderCurrent();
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
        id: 'presets',
        label: 'Feature Presets',
        description: 'Apply curated engine presets such as Full Sandbox or PS1 Classic.',
        action: () => this.openPresetsScreen(),
      },
      {
        id: 'options',
        label: 'Feature Toggles',
        description: 'Enable or disable major runtime systems immediately.',
        action: () => this.openOptionsScreen(),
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
        label: 'Touch, Graphics & Audio',
        header: true,
        action: () => {},
      },
      {
        id: 'settings_apply',
        label: 'Apply & Save',
        description: 'Save your profile and apply settings immediately.',
        action: () => this.applySettings(),
      },
      {
        id: 'settings_back',
        label: '← Back',
        action: () => { this.applySettings(); this.goRoot(); },
      },
    ];
    this.selectedIndex = 1;
    this.renderCurrent();
  }

  private applySettings(): void {
    saveSettingsState(this.settingsState);
    applyDebugGraphicsSettings(this.settingsState);
    this.settingsPanel.setState(this.settingsState);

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
    this.settingsState = {
      ...this.settingsState,
      masterVolume: currentAudio.master,
      musicVolume: currentAudio.music,
      sfxVolume: currentAudio.sfx,
    };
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
        description: 'Generate Aurelia Frontier, capture it into the editor buffer, and open editor tools.',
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
        description: 'Open the multiplayer browser. Sign in above first — guest access works too.',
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

  private openOptionsScreen(): void {
    this.screen = 'options';
    this.items = [];

    const features = this._featureProvider?.() ?? [];
    for (const f of features) {
      this.items.push({
        id: `feat_${f.key}`,
        label: f.label,
        getToggle: () => {
          const all = this._featureProvider?.() ?? [];
          return all.find((x) => x.key === f.key)?.enabled ?? false;
        },
        action: () => {
          this._featureToggle?.(f.key);
          this.renderCurrent();
        },
      });
    }
    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
    this.renderCurrent();
  }

  private openPresetsScreen(): void {
    this.screen = 'presets';
    this.items = [];

    for (const preset of BUILT_IN_PRESETS) {
      this.items.push({
        id: `preset_${preset.name}`,
        label: preset.name,
        description: preset.description,
        action: () => {
          this._featureConfigure?.(preset.config);
          this.renderCurrent();
        },
      });
    }
    this.items.push({ id: 'back', label: '← Back', action: () => this.goRoot() });
    this.selectedIndex = 0;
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
    this.buildRootMenu();
    this.renderCurrent();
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

  private renderCurrent(): void {
    // Dropped FIRST, on every screen, and re-set only by the screen that owns it.
    //
    // The alternative is clearing it in each branch, which is four more places to
    // forget — and the failure is silent and sticky: a login panel left mounted under
    // a settings screen or the launch menu, floating over the vista with nobody
    // owning it. Clearing unconditionally costs one call and cannot drift.
    this.renderer.clearBottomPanel();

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
      multiplayer: 'Multiplayer',
      login: 'Sign In',
      settings: 'Settings',
      info: 'Controls',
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
    } else if (this.screen === 'info') {
      // Mounted HERE rather than at the call site. `renderCurrent` is the only
      // place that decides which panel belongs to which screen, so a screen that
      // mounts its own panel bypasses that decision: the panel survives until
      // something else overwrites it, and every other screen's teardown path
      // (`root`, the `else` branch) is what finally clears it.
      this.renderer.setAccessoryPanel(this.infoPanel);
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

  private startMenuCameraMotion(): void {
    const engineCamera = Engine.getEngineCamera();
    const scene = Engine.getEngineScene();
    if (!engineCamera || !scene || this._menuCameraFrame !== null) return;
    // Checked HERE as well as in `show()`. The guard in `show()` is a snapshot taken
    // once, and the world does not stand still for it: `MainMenu` is constructed and
    // shown during the boot, while the login vista is constructed further down the
    // same file. So the menu took the camera first, the vista started second, and
    // from then on two loops wrote the same transform — which is what the "the
    // camera is still fighting in the main menu" report was.
    if (isFlythroughCameraActive() || isLoginVistaDriving()) return;

    this._menuCameraOriginalPosition = {
      x: engineCamera.position.x,
      y: engineCamera.position.y,
      z: engineCamera.position.z,
    };
    this._menuCameraOriginalRotation = {
      x: engineCamera.rotation.x,
      y: engineCamera.rotation.y,
      z: engineCamera.rotation.z,
    };
    this._menuCameraCurrent.copy(engineCamera.position);

    if (scene.background instanceof THREE.Color) {
      this._menuOriginalBackground = scene.background.clone();
    } else {
      this._menuOriginalBackground = null;
    }
    this._menuOriginalFog = scene.fog ?? null;

    let lastFrameTime = performance.now();
    const tick = () => {
      this._menuCameraFrame = null;

      if (!engineCamera || !this._visible) {
        return;
      }

      // RE-CHECKED EVERY FRAME, not once at `show()`.
      //
      // This is the fix for two loops writing one transform. A guard evaluated only
      // when the menu opens cannot see a camera owner that appeared afterwards, and
      // in this boot the login vista is created *after* the menu is already visible.
      //
      // It gives the camera up entirely — frame handle cleared, loop gone — rather
      // than idling. An idle loop would have to keep re-deciding whether to resume,
      // and its saved transform would be stale by the time ownership came back.
      // `show()` restarts it if the menu is ever shown again, which is the only
      // reachable path back: the vista stops on `PLAY_ACTIVE`, and entering play
      // hides the menu.
      if (isFlythroughCameraActive() || isLoginVistaDriving()) {
        this.releaseMenuCameraOwnership();
        return;
      }

      const now = performance.now();
      const dt = Math.min(0.05, (now - lastFrameTime) * 0.001);
      lastFrameTime = now;
      this._menuCameraAngle += dt * 0.2;

      const playerPos = this.findMenuPlayerPosition();
      const radius = 3.8;
      const height = 1.8;

      _STATIC_TARGET.set(
        playerPos.x + Math.sin(this._menuCameraAngle) * radius,
        playerPos.y + height,
        playerPos.z + Math.cos(this._menuCameraAngle) * radius,
      );

      this._menuCameraCurrent.lerp(_STATIC_TARGET, 0.08);
      engineCamera.position.copy(this._menuCameraCurrent);

      _STATIC_LOOKAT.set(playerPos.x, playerPos.y + 1.2, playerPos.z);
      engineCamera.lookAt(_STATIC_LOOKAT);

      this._menuCameraFrame = requestAnimationFrame(tick);
    };

    this._menuCameraFrame = requestAnimationFrame(tick);
  }

  /**
   * Give the camera up completely: loop, saved transform, saved atmosphere.
   *
   * WHO OWNS THE CAMERA OWNS RESTORING IT. Dropping the saved position here is what
   * makes that true — the menu captured it when the menu started driving, and by the
   * time another owner takes over the camera has moved somewhere that has nothing to
   * do with what the menu captured. Restoring it on `hide()` would teleport the new
   * owner's camera to a pre-menu position on the frame the menu closes, which is the
   * same class of bug as two loops writing one transform, just one frame wide instead
   * of every frame.
   */
  private releaseMenuCameraOwnership(): void {
    this._menuCameraOriginalPosition = null;
    this._menuCameraOriginalRotation = null;
    this._menuOriginalBackground = null;
    this._menuOriginalFog = null;
  }

  private stopMenuCameraMotion(): void {
    if (this._menuCameraFrame !== null) {
      cancelAnimationFrame(this._menuCameraFrame);
      this._menuCameraFrame = null;
    }
    const engineCamera = Engine.getEngineCamera();
    const scene = Engine.getEngineScene();
    if (engineCamera && this._menuCameraOriginalPosition && this._menuCameraOriginalRotation) {
      engineCamera.position.set(
        this._menuCameraOriginalPosition.x,
        this._menuCameraOriginalPosition.y,
        this._menuCameraOriginalPosition.z,
      );
      engineCamera.rotation.set(
        this._menuCameraOriginalRotation.x,
        this._menuCameraOriginalRotation.y,
        this._menuCameraOriginalRotation.z,
      );
    }

    if (scene) {
      // Only restore what the menu actually took over. Writing the captured
      // values back unconditionally clobbered world-owned atmosphere: a menu
      // that opened while the background was already null (which happens on
      // the editor <-> play cycle) recorded null and then wrote null back on
      // hide, leaving the resumed world with a black sky and no fog.
      if (this._menuOriginalBackground) scene.background = this._menuOriginalBackground;
      if (this._menuOriginalFog) scene.fog = this._menuOriginalFog;
    }

    this._menuCameraOriginalPosition = null;
    this._menuCameraOriginalRotation = null;
    this._menuOriginalBackground = null;
    this._menuOriginalFog = null;
  }

  // ─── Cleanup ─────────────────────────────────────────────────────

  destroy(): void {
    this.stopMenuCameraMotion();
    // Stops a running fly-through and restores the camera, lighting, fog and
    // input context before the key listener goes away — otherwise the system
    // would be torn down still holding the camera it is supposed to give back.
    this.flythrough.setExitHandler(null);
    this.flythrough.setStartHandler(null);
    disposeFlythroughCameraSystem();
    if (this._keyHandler) window.removeEventListener('keydown', this._keyHandler);
    // Also stops `AuthHudPanel`'s binding poll — a panel left alive keeps a 1 s
    // `setInterval` running against a torn-down runtime.
    this.authPanel?.destroy();
    this.authPanel = null;
    this.renderer.destroy();
  }
}