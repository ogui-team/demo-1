/**
 * menu/MenuServices.ts
 *
 * Dependency-injection layer that holds all external callbacks.
 * Modules receive this object instead of reaching into MainMenu directly.
 */

import type {
  MenuHostCallbacks,
  LevelMenuEntry,
  GameModeMenuEntry,
  AudioMenuState,
  AudioMenuChannel,
  MenuUiSoundKind,
  HordeTeam,
  GameModeLaunchOptions,
} from './types';

export class MenuServices implements MenuHostCallbacks {
  onFreeplay: (() => void) | null = null;
  onHorde: (() => void) | null = null;
  onDriftBomb: (() => void) | null = null;
  onQuickStart: (() => void) | null = null;
  onStartLevel: ((levelId: string) => void) | null = null;
  onOpenEditor: (() => void) | null = null;
  onOpenMultiplayer: (() => void) | null = null;
  onLaunchMode: ((modeId: string, options: GameModeLaunchOptions) => void) | null = null;
  onCustomize: (() => void) | null = null;
  onCustomizeExit: (() => void) | null = null;
  onLoadMap: ((name: string) => void) | null = null;
  onSaveMap: ((name: string) => void) | null = null;
  onExit: (() => void) | null = null;

  levelProvider: (() => LevelMenuEntry[]) | null = null;
  mapListProvider: (() => string[]) | null = null;
  featureProvider: (() => { key: string; label: string; enabled: boolean }[]) | null = null;
  featureToggle: ((key: string) => void) | null = null;
  featureConfigure: ((config: Record<string, boolean>) => void) | null = null;
  audioStateProvider: (() => AudioMenuState) | null = null;
  audioAdjust: ((channel: AudioMenuChannel, delta: number) => void) | null = null;
  audioToggleMute: (() => void) | null = null;
  playUiSound: ((kind: MenuUiSoundKind) => void) | null = null;
  openDebug: (() => void) | null = null;
  getHordeTeam: (() => HordeTeam) | null = null;
  setHordeTeam: ((team: HordeTeam) => void) | null = null;
  spawnDebugWall: (() => void) | null = null;
  spawnDebugGoldNode: (() => void) | null = null;
  getCurrentMode: (() => string) | null = null;
  gameModeProvider: (() => GameModeMenuEntry[]) | null = null;
  gameModeActivate: ((modeId: string) => void) | null = null;
  gameModeCurrent: (() => string | null) | null = null;
}