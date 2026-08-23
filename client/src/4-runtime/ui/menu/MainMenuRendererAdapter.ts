/**
 * menu/MainMenuRendererAdapter.ts
 *
 * Bridges MainMenuRenderer with the menu state machine.
 * Handles renderCurrent, identity panel, and save-name prompt.
 */

import { MainMenuRenderer, SubMenuDef, SubMenuItemDef } from '../MainMenuRenderer';
import type { MenuAction, MenuScreen } from './types';
import type { MenuServices } from './MenuServices';
import type { SettingsIntegration } from './SettingsIntegration';

const SCREEN_TITLES: Record<MenuScreen, string> = {
  root: 'NEXUS ENGINE',
  play: 'PLAY',
  horde_debug: 'HORDE DEBUG',
  launch: 'LAUNCH',
  map_select: 'SELECT MAP',
  customize: 'CUSTOMIZE',
  levels: 'LEVELS',
  modes: 'GAME MODES',
  tools: 'TOOLS',
  load: 'LOAD LEVEL',
  save: 'SAVE LEVEL',
  audio: 'AUDIO MIXER',
  options: 'FEATURE TOGGLES',
  presets: 'FEATURE PRESETS',
  multiplayer: 'MULTIPLAYER',
  settings: 'SETTINGS',
  updates: 'UPDATES',
};

export class MainMenuRendererAdapter {
  private renderer: MainMenuRenderer;
  private currentScreen: MenuScreen = 'root';
  private currentActions: MenuAction[] = [];
  private selectedIndex = 0;

  constructor(renderer: MainMenuRenderer) {
    this.renderer = renderer;
  }

  getRenderer(): MainMenuRenderer {
    return this.renderer;
  }

  getCurrentScreen(): MenuScreen {
    return this.currentScreen;
  }

  setCurrentScreen(screen: MenuScreen): void {
    this.currentScreen = screen;
  }

  getCurrentActions(): MenuAction[] {
    return this.currentActions;
  }

  setCurrentActions(actions: MenuAction[]): void {
    this.currentActions = actions;
  }

  getSelectedIndex(): number {
    return this.selectedIndex;
  }

  setSelectedIndex(index: number): void {
    this.selectedIndex = index;
  }

  renderCurrent(services: MenuServices, settingsIntegration: SettingsIntegration): void {
    const title = SCREEN_TITLES[this.currentScreen] ?? 'NEXUS ENGINE';
    const items: SubMenuItemDef[] = this.currentActions.map((action, i) => ({
      label: action.label,
      selected: i === this.selectedIndex,
      header: action.header,
      toggleState: action.getToggle?.() ?? undefined,
      description: action.description,
    }));

    const def: SubMenuDef = {
      title,
      items,
      subtitle: this.currentScreen === 'root' ? undefined : '← ESC to go back',
    };

    this.renderer.render(def);

    // Accessory panel: settings panel for settings screen
    if (this.currentScreen === 'settings') {
      const panel = settingsIntegration.getOrCreatePanel();
      this.renderer.setAccessoryPanel(panel.element);
    } else {
      this.renderer.setAccessoryPanel(null);
    }

    // Updates panel
    this.renderer.setUpdatesPanelVisible(this.currentScreen === 'updates');

    // Footer hints
    const footerText = this.buildFooterHint();
    this.renderer.setFooter(footerText);
  }

  private buildFooterHint(): string {
    if (this.currentScreen === 'root') {
      return '↑↓ Navigate  |  ENTER Select  |  ESC Close';
    }
    return '↑↓ Navigate  |  ENTER Select  |  ESC Back';
  }

  enableIdentityPanel(services: MenuServices): void {
    const actions = this.buildIdentityActionPanel(services);
    if (actions.length === 0) return;
    const items: SubMenuItemDef[] = actions.map((a, i) => ({
      label: a.label,
      selected: i === 0,
      header: a.header,
    }));
    const def: SubMenuDef = {
      title: 'IDENTITY',
      items,
    };
    this.renderer.render(def);
  }

  private buildIdentityActionPanel(services: MenuServices): MenuAction[] {
  const mode = services.getCurrentMode?.() ?? 'unknown';
  return [
    { id: 'identity_mode', label: `Mode: ${mode}`, action: () => {}, header: true },
    // Change this line to execute the exit callback:
    { id: 'identity_back', label: '← Back to Menu', action: () => { services.onExit?.(); } },
  ];
}

  promptSaveName(services: MenuServices): void {
    const name = window.prompt('Enter a name for the new save:');
    if (name && name.trim().length > 0) {
      services.onSaveMap?.(name.trim());
    }
  }
}