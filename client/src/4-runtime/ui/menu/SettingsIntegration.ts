/**
 * menu/SettingsIntegration.ts
 *
 * Bridges the SettingsPanel with the menu system.
 * Handles apply, save, load, and audio sync.
 */

import { SettingsPanel, loadSettingsState, saveSettingsState, applyDebugGraphicsSettings, SettingsState, DEFAULT_SETTINGS } from '../SettingsPanel';
import type { MenuServices } from './MenuServices';

export class SettingsIntegration {
  private panel: SettingsPanel | null = null;
  private settingsState: SettingsState;

  constructor() {
    this.settingsState = loadSettingsState();
  }

  getSettingsState(): SettingsState {
    return { ...this.settingsState };
  }

  setSettingsState(state: SettingsState): void {
    this.settingsState = { ...state };
  }

  getOrCreatePanel(): SettingsPanel {
    if (!this.panel) {
      this.panel = new SettingsPanel(this.settingsState);
      this.panel.onChange((state) => {
        this.settingsState = state;
      });
      this.panel.onApply(() => {
        this.applySettings();
      });
      this.panel.onBack(() => {
        this.applySettings();
      });
    }
    return this.panel;
  }

  getPanel(): SettingsPanel | null {
    return this.panel;
  }

  applySettings(): void {
    saveSettingsState(this.settingsState);
    applyDebugGraphicsSettings(this.settingsState);
  }

  applyAudioVolume(services: MenuServices): void {
    const state = services.audioStateProvider?.() ?? {
      master: 0.8, music: 0.5, sfx: 0.7, muted: false, toneAvailable: false,
    };
    this.settingsState.masterVolume = state.master;
    this.settingsState.sfxVolume = state.sfx;
    this.settingsState.musicVolume = state.music;
  }

  syncSettingsAudioState(services: MenuServices): void {
    const state = services.audioStateProvider?.() ?? {
      master: 0.8, music: 0.5, sfx: 0.7, muted: false, toneAvailable: false,
    };
    this.settingsState.masterVolume = state.master;
    this.settingsState.sfxVolume = state.sfx;
    this.settingsState.musicVolume = state.music;
    saveSettingsState(this.settingsState);
  }
}