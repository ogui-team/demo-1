/**
 * menu/types.ts
 *
 * Shared types for the modular MainMenu architecture.
 * Extracted from the original MainMenu.ts to eliminate circular dependencies.
 */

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

export type HordeTeam = 'human' | 'vampire';

export type AudioMenuChannel = 'master' | 'music' | 'sfx';

export interface MainMenuConfig {
  showOnCreate?: boolean;
}

export type MenuScreen =
  | 'root'
  | 'play'
  | 'horde_debug'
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
  | 'settings'
  | 'updates';

/** All external callbacks that the menu needs from the host application. */
export interface MenuHostCallbacks {
  onFreeplay: (() => void) | null;
  onHorde: (() => void) | null;
  onDriftBomb: (() => void) | null;
  onQuickStart: (() => void) | null;
  onStartLevel: ((levelId: string) => void) | null;
  onOpenEditor: (() => void) | null;
  onOpenMultiplayer: (() => void) | null;
  onLaunchMode: ((modeId: string, options: GameModeLaunchOptions) => void) | null;
  onCustomize: (() => void) | null;
  onCustomizeExit: (() => void) | null;
  onLoadMap: ((name: string) => void) | null;
  onSaveMap: ((name: string) => void) | null;
  onExit: (() => void) | null;

  levelProvider: (() => LevelMenuEntry[]) | null;
  mapListProvider: (() => string[]) | null;
  featureProvider: (() => { key: string; label: string; enabled: boolean }[]) | null;
  featureToggle: ((key: string) => void) | null;
  featureConfigure: ((config: Record<string, boolean>) => void) | null;
  audioStateProvider: (() => AudioMenuState) | null;
  audioAdjust: ((channel: AudioMenuChannel, delta: number) => void) | null;
  audioToggleMute: (() => void) | null;
  playUiSound: ((kind: MenuUiSoundKind) => void) | null;
  openDebug: (() => void) | null;
  getHordeTeam: (() => HordeTeam) | null;
  setHordeTeam: ((team: HordeTeam) => void) | null;
  spawnDebugWall: (() => void) | null;
  spawnDebugGoldNode: (() => void) | null;
  getCurrentMode: (() => string) | null;
  gameModeProvider: (() => GameModeMenuEntry[]) | null;
  gameModeActivate: ((modeId: string) => void) | null;
  gameModeCurrent: (() => string | null) | null;
}