/**
 * menu/index.ts
 *
 * Barrel exports for the modular MainMenu architecture.
 */

export { MenuServices } from './MenuServices';
export { MenuCameraSystem } from './MenuCameraSystem';
export { SettingsIntegration } from './SettingsIntegration';
export { MainMenuRendererAdapter } from './MainMenuRendererAdapter';
export { MainMenuController } from './MainMenuController';

export {
  buildRootMenu,
  buildPlayScreen,
  buildSettingsScreen,
  buildCustomizeScreen,
  buildHordeDebugScreen,
  buildLaunchScreen,
  buildMapSelectionScreen,
  buildUpdatesScreen,
  buildAudioScreen,
  buildOptionsScreen,
  buildPresetsScreen,
  buildLoadScreen,
  buildSaveScreen,
  buildLevelsScreen,
  buildModesScreen,
  buildToolsScreen,
  getDefaultLaunchSettings,
  shouldUseHordeDebugScreen,
} from './MenuActionRegistry';

export type { MenuNavigation } from './MenuActionRegistry';

export {
  BUILT_IN_PRESETS,
} from './MenuActionRegistry';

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
  MenuHostCallbacks,
} from './types';