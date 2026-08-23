/**
 * MainMenu (REFACTORED)
 *
 * Thin re-export shim — delegates to menu/MainMenu.ts.
 * All logic lives in modular files under menu/.
 */

export { MainMenu } from './menu/MainMenu';
export type {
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
  MenuScreen,
} from './menu/types';
export { BUILT_IN_PRESETS } from './menu/MenuActionRegistry';