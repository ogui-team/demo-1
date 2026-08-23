/**
 * menu/MenuActionRegistry.ts
 *
 * Builders for every MenuAction[] used across all screens.
 * Pure functions — no state, no side effects beyond reading providers.
 *
 * Each builder receives the services + navigation helpers it needs.
 */

import type {
  MenuAction,
  MenuScreen,
  GameModeLaunchOptions,
  HordeTeam,
  FeaturePreset,
  LevelMenuEntry,
  GameModeMenuEntry,
  AudioMenuState,
  AudioMenuChannel,
} from './types';
import type { MenuServices } from './MenuServices';
import { MapModeManager } from '../../../2-systems/gameplay/game/MapModeManager';

// ─── Built-in presets ─────────────────────────────────────────────────

export const BUILT_IN_PRESETS: FeaturePreset[] = [
  {
    name: 'Horror',
    description: 'Full PS1 horror experience — fog, effects, AI, audio',
    config: {
      fog: true, visualEffects: true, enemyAI: true, audio: true,
      weapons: true, multiplayer: false, proceduralLevels: false, debugTools: false,
    },
  },
  {
    name: 'Gritty',
    description: 'Stripped-down grit — fog + weapons, no AI or audio',
    config: {
      fog: true, visualEffects: true, enemyAI: true, audio: false,
      weapons: true, multiplayer: false, proceduralLevels: false, debugTools: false,
    },
  },
  {
    name: 'PS1 Classic',
    description: 'Visual effects only — pure PS1 rendering showcase',
    config: {
      fog: true, visualEffects: true, enemyAI: true, audio: false,
      weapons: false, multiplayer: false, proceduralLevels: false, debugTools: false,
    },
  },
  {
    name: 'Full Sandbox',
    description: 'Everything enabled — all features active',
    config: {
      fog: true, visualEffects: true, enemyAI: true, audio: true,
      weapons: true, multiplayer: true, proceduralLevels: true, debugTools: true,
    },
  },
  {
    name: 'Minimal',
    description: 'All features off — clean empty scene',
    config: {
      fog: false, visualEffects: false, enemyAI: true, audio: false,
      weapons: false, multiplayer: false, proceduralLevels: false, debugTools: false,
    },
  },
];

// ─── Navigation contract ──────────────────────────────────────────────

export interface MenuNavigation {
  goRoot: () => void;
  openPlayScreen: () => void;
  openSettingsScreen: () => void;
  openCustomizeScreen: () => void;
  openHordeScreen: () => void;
  openModeLaunchScreen: (modeId: string) => void;
  openAudioScreen: () => void;
  openOptionsScreen: () => void;
  openPresetsScreen: () => void;
  openLoadScreen: () => void;
  openSaveScreen: () => void;
  openUpdatesScreen: () => void;
  openMapSelectionScreen: () => void;
  openLevelsScreen: () => void;
  openModesScreen: () => void;
  openToolsScreen: () => void;
  openHordeDebugScreen: () => void;
  renderLaunchScreen: () => void;
  renderCurrent: () => void;
  hide: (opts?: { preserveInputContext?: boolean }) => void;
  
  exit?: () => void;
  openEditor?: () => void;
  openDebug?: () => void;
  openMultiplayer?: () => void;
  promptSaveName?: () => void;
  applySettings?: () => void;
  clearPendingLaunch?: () => void;
}

// ─── Screen builders ──────────────────────────────────────────────────

export function buildRootMenu(nav: MenuNavigation): MenuAction[] {
  return [
    {
      id: 'play', label: 'PLAY',
      description: 'Jump into multiplayer or solo freeplay.',
      action: () => nav.openPlayScreen(),
    },
    {
      id: 'settings', label: 'SETTINGS',
      description: 'Adjust touch, graphics, and audio preferences.',
      action: () => nav.openSettingsScreen(),
    },
    {
      id: 'editor', label: 'EDITOR',
      description: 'Open the full editor workspace with live preview.',
      action: () => { nav.hide(); nav.openEditor?.(); },
    },
    {
      id: 'updates', label: 'UPDATES',
      description: 'See what changed recently and what is coming next.',
      action: () => nav.openUpdatesScreen(),
    },
    {
      id: 'exit', label: 'EXIT',
      description: 'Close active session state and reload the engine runtime.',
      action: () => { nav.exit?.(); },
    },
  ];
}

export function buildToolsScreen(nav: MenuNavigation): MenuAction[] {
  return [
    { id: 'audio', label: 'Audio Mixer', description: 'Master, music, and SFX levels for quick test balancing.', action: () => nav.openAudioScreen() },
    { id: 'options', label: 'Feature Toggles', description: 'Enable or disable major runtime systems immediately.', action: () => nav.openOptionsScreen() },
    { id: 'presets', label: 'Feature Presets', description: 'Apply curated engine presets such as Full Sandbox or PS1 Classic.', action: () => nav.openPresetsScreen() },
    { id: 'load', label: 'Load Level', description: 'Open a saved or built-in level into the current runtime.', action: () => nav.openLoadScreen() },
    { id: 'save', label: 'Save Level', description: 'Write the current scene state back out through the save system.', action: () => nav.openSaveScreen() },
    { id: 'debug', label: 'Debug Tools [F3]', description: 'Open the live debug and system inspection UI.', action: () => { nav.hide(); nav.openDebug?.(); } },
    { id: 'back', label: '← Back', action: () => nav.goRoot() },
  ];
}

export function buildLevelsScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const levels = services.levelProvider?.() ?? [];
  const items: MenuAction[] = [];
  if (levels.length === 0) {
    items.push({ id: '_empty_levels', label: '  ( no scripted levels registered )', action: () => {}, header: true });
  } else {
    for (const level of levels) {
      items.push({
        id: `level_${level.id}`, label: level.label, description: level.description,
        action: () => { nav.hide({ preserveInputContext: true }); services.onStartLevel?.(level.id); },
      });
    }
  }
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

export function buildLoadScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const maps = services.mapListProvider?.() ?? [];
  const items: MenuAction[] = [];
  if (maps.length === 0) {
    items.push({ id: '_empty', label: '  ( no saved levels )', action: () => {}, header: true });
  } else {
    for (const m of maps) {
      items.push({
        id: `load_${m}`, label: MapModeManager.getLabelForMapId(m),
        description: m !== MapModeManager.getLabelForMapId(m) ? m : undefined,
        action: () => { services.onLoadMap?.(m); nav.hide(); },
      });
    }
  }
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

export function buildModesScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const modes = services.gameModeProvider?.() ?? [];
  const activeMode = services.gameModeCurrent?.();
  const items: MenuAction[] = [];
  if (modes.length === 0) {
    items.push({ id: '_empty_modes', label: '  ( no game modes registered )', action: () => {}, header: true });
  } else {
    for (const mode of modes) {
      const isActive = activeMode === mode.id;
      items.push({
        id: `mode_${mode.id}`, label: isActive ? `${mode.label}  [ACTIVE]` : mode.label,
        description: mode.description,
        action: () => { services.gameModeActivate?.(mode.id); nav.openModesScreen(); },
      });
    }
  }
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

export function buildSaveScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const maps = services.mapListProvider?.() ?? [];
  const items: MenuAction[] = [];
  for (const m of maps) {
    const label = MapModeManager.getLabelForMapId(m);
    items.push({
      id: `save_${m}`, label: `Overwrite: ${label}`,
      description: m !== label ? m : undefined,
      action: () => { services.onSaveMap?.(m); nav.hide(); },
    });
  }
  items.push({ id: 'save_new', label: '+ Save as new level…', action: () => nav.promptSaveName?.() });
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

export function buildCustomizeScreen(nav: MenuNavigation): MenuAction[] {
  return [
    { id: 'customize_header', label: 'Customize Mode', header: true, action: () => {} },
    { id: 'customize_desc', label: 'Editor gizmo and selection tools are enabled for scene tweaks.',
      description: 'Use mouse + keyboard to inspect objects, then return to Play when ready.', header: true, action: () => {} },
    { id: 'customize_exit', label: 'Exit Customize', description: 'Return to the main menu and disable gizmo interaction.', action: () => nav.goRoot() },
    { id: 'customize_back', label: '← Back', action: () => nav.goRoot() },
  ];
}

export function buildSettingsScreen(nav: MenuNavigation): MenuAction[] {
  return [
    { id: 'settings_header', label: 'Touch, Graphics & Audio', header: true, action: () => {} },
    { id: 'settings_apply', label: 'Apply & Save', description: 'Save your profile and apply settings immediately.', action: () => nav.applySettings?.() },
    { id: 'settings_back', label: '← Back', action: () => { nav.applySettings?.(); nav.goRoot(); } },
  ];
}

export function buildPlayScreen(nav: MenuNavigation): MenuAction[] {
  return [
    { id: 'play_header', label: 'Play', header: true, action: () => {} },
    { id: 'ritual_select', label: 'Choose Ritual', description: 'Pick your class loadout and appearance before entering solo play.', action: () => nav.openCustomizeScreen() },
    { id: 'horde', label: 'Horde Mode', description: 'Fight endless waves of enemies with your selected ritual loadout.', action: () => nav.openHordeScreen() },
    { id: 'freeplay', label: 'Solo Sandbox', description: 'Test movement, physics, prefabs, and gameplay without network overhead.', action: () => nav.openModeLaunchScreen('freeplay') },
    { id: 'rts', label: 'RTS Strategy', description: 'Command units, manage build placement, and control the battlefield.', action: () => nav.openModeLaunchScreen('rts') },
    { id: 'drift_defusal', label: 'Drift Defusal', description: 'Counter-Strike inspired bomb defusal mode.', action: () => nav.openModeLaunchScreen('drift_defusal') },
    { id: 'multiplayer', label: 'Multiplayer Lobby', description: 'Join or host a networked match with deterministic sync and validation.', action: () => { nav.hide(); nav.openMultiplayer?.(); } },
    { id: 'close_session', label: 'Close Session + Reload', description: 'Clear active entities and fully reload the engine runtime.', action: () => { nav.exit?.(); } },
    { id: 'back', label: '← Back', action: () => nav.goRoot() },
  ];
}

export function buildHordeDebugScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const selectedTeam = services.getHordeTeam?.() ?? 'human';
  const nextTeam: HordeTeam = selectedTeam === 'human' ? 'vampire' : 'human';
  return [
    { id: 'horde_debug_header', label: 'Horde Debug Setup', header: true, action: () => {} },
    {
      id: 'horde_debug_team', label: `Team: ${selectedTeam.toUpperCase()}`,
      description: `Switch to ${nextTeam.toUpperCase()} and recolor local avatar.`,
      action: () => { services.setHordeTeam?.(nextTeam); nav.openHordeDebugScreen(); },
    },
    { id: 'horde_debug_wall', label: 'Spawn Debug Wall', description: 'Spawn a wall object near the local player in the current session.', action: () => { services.spawnDebugWall?.(); } },
    { id: 'horde_debug_gold', label: 'Spawn Gold Generator', description: 'Spawn a debug object that can be used for economy testing.', action: () => { services.spawnDebugGoldNode?.(); } },
    { id: 'horde_debug_start', label: 'Start Horde', description: 'Launch Horde with the selected team/debug setup.', action: () => { nav.hide({ preserveInputContext: true }); services.onHorde?.(); } },
    { id: 'horde_debug_back', label: '← Back', action: () => nav.openPlayScreen() },
  ];
}

export function buildLaunchScreen(
  modeId: string,
  options: GameModeLaunchOptions,
  services: MenuServices,
  nav: MenuNavigation,
): MenuAction[] {
  const maps = getAvailableLaunchMaps(services);
  const mapIndex = Math.max(0, maps.indexOf(options.mapId));
  const currentMap = maps[mapIndex] ?? maps[0] ?? 'default';

  const items: MenuAction[] = [
    { id: 'launch_header', label: `Start ${modeId.replace('_', ' ').toUpperCase()}`, header: true, action: () => {} },
    { id: 'launch_map', label: `Map: ${currentMap}`, description: 'Choose the map for this match.', action: () => nav.openMapSelectionScreen() },
  ];

  if (modeId !== 'horde') {
    items.push(
      { id: 'launch_round', label: `Round Length: ${options.roundLengthSeconds}s`, description: 'Adjust the total match time.',
        action: () => { options.roundLengthSeconds = Math.min(300, options.roundLengthSeconds + 30); nav.renderLaunchScreen(); } },
      { id: 'launch_round_down', label: 'Round Length -30s', description: 'Reduce round length.',
        action: () => { options.roundLengthSeconds = Math.max(30, options.roundLengthSeconds - 30); nav.renderLaunchScreen(); } },
      { id: 'launch_bots', label: `Bots: ${options.botCount}`, description: 'Adjust the number of AI opponents.',
        action: () => { options.botCount = Math.min(16, options.botCount + 1); nav.renderLaunchScreen(); } },
      { id: 'launch_bots_down', label: 'Bots -1', description: 'Reduce AI opponent count.',
        action: () => { options.botCount = Math.max(0, options.botCount - 1); nav.renderLaunchScreen(); } },
    );
  }

  items.push({
    id: 'launch_start', label: 'START', description: 'Begin the selected game mode with these settings.',
    action: () => {
      nav.hide({ preserveInputContext: true });
      if (services.onLaunchMode) {
        services.onLaunchMode(modeId, options);
        return;
      }
      if (modeId === 'horde') { services.onHorde?.(); return; }
      if (modeId === 'freeplay') services.onFreeplay?.();
      if (modeId === 'drift_defusal') services.onDriftBomb?.();
    },
  });
  items.push({ id: 'launch_back', label: '← Back', action: () => { nav.clearPendingLaunch?.(); nav.goRoot(); } });
  return items;
}

export function buildMapSelectionScreen(
  options: GameModeLaunchOptions,
  services: MenuServices,
  nav: MenuNavigation,
): MenuAction[] {
  const maps = getAvailableLaunchMaps(services);
  const currentMap = options.mapId;
  const items: MenuAction[] = [
    { id: 'map_select_header', label: 'Choose Map', header: true, action: () => {} },
    ...maps.map((mapId) => ({
      id: `map_select_${mapId}`,
      label: mapId === currentMap ? `${mapId} (selected)` : mapId,
      description: mapId === currentMap ? 'Currently selected map.' : undefined,
      action: () => { options.mapId = mapId; nav.renderLaunchScreen(); },
    })),
    { id: 'map_select_back', label: '← Back', action: () => nav.renderLaunchScreen() },
  ];
  return items;
}

export function buildUpdatesScreen(nav: MenuNavigation): MenuAction[] {
  return [
    { id: 'updates_header', label: 'Upcoming Updates', header: true, action: () => {} },
    { id: 'updates_changelog', label: 'Editor initialization and spawn library fixes are live.',
      description: 'Recent GitHub changes are now surfaced in the main menu and editor UI.', action: () => {} },
    { id: 'updates_future', label: 'Planned improvements coming soon.',
      description: 'More explicit map and spawn UI, better save/load workflows, and GitHub change log integration.', action: () => {} },
    { id: 'back', label: '← Back', action: () => nav.goRoot() },
  ];
}

export function buildAudioScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const state = services.audioStateProvider?.() ?? { master: 0.8, music: 0.5, sfx: 0.7, muted: false, toneAvailable: false };
  const fmt = (value: number) => `${Math.round(value * 100)}%`;
  return [
    { id: 'audio_header', label: state.toneAvailable ? '  Tone.js detected: synth music active' : '  Tone.js not detected: positional SFX still use Web Audio', header: true, action: () => {} },
    { id: 'master_up', label: `Master +10 (${fmt(state.master)})`, action: () => { services.audioAdjust?.('master', 0.1); nav.openAudioScreen(); } },
    { id: 'master_down', label: `Master -10 (${fmt(state.master)})`, action: () => { services.audioAdjust?.('master', -0.1); nav.openAudioScreen(); } },
    { id: 'music_up', label: `Music +10 (${fmt(state.music)})`, action: () => { services.audioAdjust?.('music', 0.1); nav.openAudioScreen(); } },
    { id: 'music_down', label: `Music -10 (${fmt(state.music)})`, action: () => { services.audioAdjust?.('music', -0.1); nav.openAudioScreen(); } },
    { id: 'sfx_up', label: `SFX +10 (${fmt(state.sfx)})`, action: () => { services.audioAdjust?.('sfx', 0.1); nav.openAudioScreen(); } },
    { id: 'sfx_down', label: `SFX -10 (${fmt(state.sfx)})`, action: () => { services.audioAdjust?.('sfx', -0.1); nav.openAudioScreen(); } },
    { id: 'mute', label: state.muted ? 'Unmute Audio' : 'Mute Audio', action: () => { services.audioToggleMute?.(); nav.openAudioScreen(); } },
    { id: 'back', label: '← Back', action: () => nav.goRoot() },
  ];
}

export function buildOptionsScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const features = services.featureProvider?.() ?? [];
  const items: MenuAction[] = features.map((f) => ({
    id: `feat_${f.key}`, label: f.label,
    getToggle: () => services.featureProvider?.()?.find((x) => x.key === f.key)?.enabled ?? false,
    action: () => { services.featureToggle?.(f.key); nav.renderCurrent(); },
  }));
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

export function buildPresetsScreen(services: MenuServices, nav: MenuNavigation): MenuAction[] {
  const items: MenuAction[] = BUILT_IN_PRESETS.map((preset) => ({
    id: `preset_${preset.name}`, label: preset.name, description: preset.description,
    action: () => { services.featureConfigure?.(preset.config); nav.renderCurrent(); },
  }));
  items.push({ id: 'back', label: '← Back', action: () => nav.goRoot() });
  return items;
}

// ─── Helpers ──────────────────────────────────────────────────────────

export function getDefaultLaunchSettings(modeId: string, maps: string[]): GameModeLaunchOptions {
  return {
    mapId: maps.length > 0 ? maps[0] : 'default',
    roundLengthSeconds: modeId === 'rts' ? 240 : modeId === 'horde' ? 180 : modeId === 'drift_defusal' ? 120 : 90,
    botCount: modeId === 'rts' ? 6 : modeId === 'horde' ? 8 : modeId === 'drift_defusal' ? 0 : 0,
  };
}

export function getAvailableLaunchMaps(services: MenuServices): string[] {
  const mapList = services.mapListProvider?.() ?? [];
  const levels = services.levelProvider?.() ?? [];
  const merged = Array.from(new Set([...mapList, ...levels.map((l) => l.id)]));
  return merged.length > 0 ? merged : ['default'];
}

export function shouldUseHordeDebugScreen(): boolean {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('debugHordeMenu') === '1';
}