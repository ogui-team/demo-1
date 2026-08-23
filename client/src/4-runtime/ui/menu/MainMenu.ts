/**
 * menu/MainMenu.ts (REFACTORED)
 *
 * Thin orchestrator that delegates to MainMenuController.
 * Preserves the full public API of the original MainMenu class.
 *
 * All screen-building logic, camera/scene management, settings integration,
 * and input handling live in dedicated modules under menu/.
 */

import { MainMenuRenderer } from '../MainMenuRenderer';
import { MainMenuController } from './MainMenuController';
import type {
  MenuScreen,
  MenuAction,
  FeaturePreset,
  LevelMenuEntry,
  AudioMenuState,
  MenuUiSoundKind,
  GameModeMenuEntry,
  GameModeLaunchOptions,
  HordeTeam,
  AudioMenuChannel,
  MainMenuConfig,
} from './types';

export type {
  MenuScreen,
  MenuAction,
  FeaturePreset,
  LevelMenuEntry,
  AudioMenuState,
  MenuUiSoundKind,
  GameModeMenuEntry,
  GameModeLaunchOptions,
  HordeTeam,
  AudioMenuChannel,
  MainMenuConfig,
};

export { BUILT_IN_PRESETS } from './MenuActionRegistry';

export class MainMenu {
  private controller: MainMenuController;

  constructor(cfg: MainMenuConfig = {}) {
    const renderer = new MainMenuRenderer();
    this.controller = new MainMenuController(renderer);
    if (cfg.showOnCreate !== false) this.show();
  }

  // ─── Registration hooks ──────────────────────────────────────────

  onFreeplay(cb: () => void): void { this.controller.services.onFreeplay = cb; }
  onHorde(cb: () => void): void { this.controller.services.onHorde = cb; }
  onDriftBomb(cb: () => void): void { this.controller.services.onDriftBomb = cb; }
  onQuickStart(cb: () => void): void { this.controller.services.onQuickStart = cb; }
  onStartLevel(cb: (levelId: string) => void): void { this.controller.services.onStartLevel = cb; }
  onOpenEditor(cb: () => void): void { this.controller.services.onOpenEditor = cb; }
  onOpenMultiplayer(cb: () => void): void { this.controller.services.onOpenMultiplayer = cb; }
  onLaunchMode(cb: (modeId: string, options: GameModeLaunchOptions) => void): void { this.controller.services.onLaunchMode = cb; }
  onCustomize(cb: () => void): void { this.controller.services.onCustomize = cb; }
  onCustomizeExit(cb: () => void): void { this.controller.services.onCustomizeExit = cb; }
  onLoadMap(cb: (name: string) => void): void { this.controller.services.onLoadMap = cb; }
  onSaveMap(cb: (name: string) => void): void { this.controller.services.onSaveMap = cb; }
  onExit(cb: () => void): void { this.controller.services.onExit = cb; }

  setLevelProvider(fn: () => LevelMenuEntry[]): void { this.controller.services.levelProvider = fn; }
  setMapListProvider(fn: () => string[]): void { this.controller.services.mapListProvider = fn; }
  setFeatureProvider(fn: () => { key: string; label: string; enabled: boolean }[]): void { this.controller.services.featureProvider = fn; }
  setFeatureToggle(fn: (key: string) => void): void { this.controller.services.featureToggle = fn; }
  setFeatureConfigure(fn: (config: Record<string, boolean>) => void): void { this.controller.services.featureConfigure = fn; }
  setAudioStateProvider(fn: () => AudioMenuState): void {
    this.controller.services.audioStateProvider = fn;
    this.controller.settingsIntegration.syncSettingsAudioState(this.controller.services);
    this.controller.settingsIntegration.getOrCreatePanel().setState(this.controller.settingsIntegration.getSettingsState());
  }
  setAudioAdjust(fn: (channel: AudioMenuChannel, delta: number) => void): void { this.controller.services.audioAdjust = fn; }
  setAudioToggleMute(fn: () => void): void { this.controller.services.audioToggleMute = fn; }
  setUiSoundPlayer(fn: (kind: MenuUiSoundKind) => void): void { this.controller.services.playUiSound = fn; }
  setOpenDebug(fn: () => void): void { this.controller.services.openDebug = fn; }
  setHordeTeamProvider(fn: () => HordeTeam): void { this.controller.services.getHordeTeam = fn; }
  setHordeTeamApply(fn: (team: HordeTeam) => void): void { this.controller.services.setHordeTeam = fn; }
  setSpawnDebugWall(fn: () => void): void { this.controller.services.spawnDebugWall = fn; }
  setSpawnDebugGoldNode(fn: () => void): void { this.controller.services.spawnDebugGoldNode = fn; }
  setCurrentModeProvider(fn: () => string): void { this.controller.services.getCurrentMode = fn; }
  setGameModeProvider(fn: () => GameModeMenuEntry[]): void { this.controller.services.gameModeProvider = fn; }
  setGameModeActivate(fn: (modeId: string) => void): void { this.controller.services.gameModeActivate = fn; }
  setCurrentGameModeProvider(fn: () => string | null): void { this.controller.services.gameModeCurrent = fn; }
  setIdentityPanel(element: HTMLElement | null): void {
    this.controller.rendererAdapter.getRenderer().setAccessoryPanel(element);
  }

  // ─── Visibility ──────────────────────────────────────────────────

  show(): void { this.controller.show(); }
  hide(options?: { preserveInputContext?: boolean }): void { this.controller.hide(options); }
  toggle(): void { this.controller.toggle(); }
  isVisible(): boolean { return this.controller.isVisible(); }

  // ─── Cleanup ─────────────────────────────────────────────────────

  destroy(): void { this.controller.destroy(); }
}