/**
 * menu/MainMenuController.ts
 *
 * State machine for the main menu.
 * Orchestrates all modules: services, action registry, camera, settings, renderer.
 * Handles show/hide, navigation, keyboard, and mouse input.
 */

import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { Entity } from '../../../1-kernel/core/Entity';
import { setContext } from '../../../1-kernel/core/InputContext';
import { MainMenuRenderer } from '../MainMenuRenderer';
import type { MenuScreen, MenuAction, GameModeLaunchOptions } from './types';
import { MenuServices } from './MenuServices';
import { MenuCameraSystem } from './MenuCameraSystem';
import { SettingsIntegration } from './SettingsIntegration';
import { MainMenuRendererAdapter } from './MainMenuRendererAdapter';
import {
  buildRootMenu,
  buildToolsScreen,
  buildLevelsScreen,
  buildLoadScreen,
  buildModesScreen,
  buildSaveScreen,
  buildCustomizeScreen,
  buildSettingsScreen,
  buildPlayScreen,
  buildHordeDebugScreen,
  buildLaunchScreen,
  buildMapSelectionScreen,
  buildUpdatesScreen,
  buildAudioScreen,
  buildOptionsScreen,
  buildPresetsScreen,
  getDefaultLaunchSettings,
  shouldUseHordeDebugScreen,
} from './MenuActionRegistry';
import type { MenuNavigation } from './MenuActionRegistry';

export class MainMenuController {
  // ─── Modules ────────────────────────────────────────────────────────
  readonly services = new MenuServices();
  readonly cameraSystem = new MenuCameraSystem();
  readonly settingsIntegration = new SettingsIntegration();
  readonly rendererAdapter: MainMenuRendererAdapter;

  // ─── State ──────────────────────────────────────────────────────────
  private visible = false;
  private currentScreen: MenuScreen = 'root';
  private currentActions: MenuAction[] = [];
  private selectedIndex = 0;
  private pendingLaunchOptions: GameModeLaunchOptions | null = null;
  private pendingLaunchModeId: string | null = null;

  // ─── Input ──────────────────────────────────────────────────────────
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private mouseHandler: ((e: MouseEvent) => void) | null = null;

  // ─── Scene ──────────────────────────────────────────────────────────
  private menuStageInScene = false;
  private menuPlayerEntity: Entity | null = null;

  constructor(renderer: MainMenuRenderer) {
    this.rendererAdapter = new MainMenuRendererAdapter(renderer);
    this.setupInputBridge();
  }

  // ─── Public API ─────────────────────────────────────────────────────

  show(): void {
    if (this.visible) return;
    this.visible = true;
    this.rendererAdapter.getRenderer().show();
    this.currentScreen = 'root';
    this.selectedIndex = 0;
    this.currentActions = buildRootMenu(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('root');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
    this.cameraSystem.startMenuCameraMotion();
    this.addMenuStageToScene();
    this.attachInput();
  }

  hide(opts?: { preserveInputContext?: boolean }): void {
    if (!this.visible) return;
    this.visible = false;
    this.rendererAdapter.getRenderer().hide();
    this.cameraSystem.stopMenuCameraMotion();
    this.removeMenuStageFromScene();
    if (!opts?.preserveInputContext) {
      this.detachInput();
    }
  }

  toggle(): void {
    if (this.visible) this.hide();
    else this.show();
  }

  isVisible(): boolean {
    return this.visible;
  }

  getCurrentScreen(): MenuScreen {
    return this.currentScreen;
  }

  // ─── Navigation ─────────────────────────────────────────────────────

  private buildNavigation(): MenuNavigation {
    const nav: MenuNavigation = {
      goRoot: () => this.goRoot(),
      openPlayScreen: () => this.openPlayScreen(),
      openSettingsScreen: () => this.openSettingsScreen(),
      openCustomizeScreen: () => this.openCustomizeScreen(),
      openHordeScreen: () => this.openHordeScreen(),
      openModeLaunchScreen: (modeId: string) => this.openModeLaunchScreen(modeId),
      openAudioScreen: () => this.openAudioScreen(),
      openOptionsScreen: () => this.openOptionsScreen(),
      openPresetsScreen: () => this.openPresetsScreen(),
      openLoadScreen: () => this.openLoadScreen(),
      openSaveScreen: () => this.openSaveScreen(),
      openUpdatesScreen: () => this.openUpdatesScreen(),
      openMapSelectionScreen: () => this.openMapSelectionScreen(),
      openLevelsScreen: () => this.openLevelsScreen(),
      openModesScreen: () => this.openModesScreen(),
      openToolsScreen: () => this.openToolsScreen(),
      openHordeDebugScreen: () => this.openHordeDebugScreen(),
      renderLaunchScreen: () => this.renderLaunchScreen(),
      renderCurrent: () => this.renderCurrent(),
      hide: (opts) => this.hide(opts),
      
      // ─── Missing navigation handlers ─────────────────────────────────
      exit: () => {
        this.services.onExit?.();
      },
      openEditor: () => {
        this.services.onOpenEditor?.();
      },
      openDebug: () => {
        this.services.openDebug?.();
      },
      openMultiplayer: () => {
        this.services.onOpenMultiplayer?.();
      },
      promptSaveName: () => {
        this.rendererAdapter.promptSaveName(this.services);
      },
      clearPendingLaunch: () => {
        this.pendingLaunchOptions = null;
        this.pendingLaunchModeId = null;
      },
      applySettings: () => {
        // Safely check if SettingsIntegration has an apply or save method.
        // Adjust these method names depending on your SettingsIntegration API.
        const settings = this.settingsIntegration as any;
        if (typeof settings.applySettings === 'function') {
          settings.applySettings();
        } else if (typeof settings.saveSettings === 'function') {
          settings.saveSettings();
        }
      }
    };
    return nav;
  }

  private goRoot(): void {
    this.currentScreen = 'root';
    this.selectedIndex = 0;
    this.currentActions = buildRootMenu(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('root');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openPlayScreen(): void {
    this.currentScreen = 'play';
    this.selectedIndex = 0;
    this.currentActions = buildPlayScreen(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('play');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openSettingsScreen(): void {
    this.currentScreen = 'settings';
    this.selectedIndex = 0;
    this.currentActions = buildSettingsScreen(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('settings');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openCustomizeScreen(): void {
    this.currentScreen = 'customize';
    this.selectedIndex = 0;
    this.currentActions = buildCustomizeScreen(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('customize');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openHordeScreen(): void {
    if (shouldUseHordeDebugScreen()) {
      this.openHordeDebugScreen();
      return;
    }
    this.openModeLaunchScreen('horde');
  }

  private openModeLaunchScreen(modeId: string): void {
    this.pendingLaunchModeId = modeId;
    const maps = this.getAvailableLaunchMaps();
    this.pendingLaunchOptions = getDefaultLaunchSettings(modeId, maps);
    this.currentScreen = 'launch';
    this.selectedIndex = 0;
    this.currentActions = buildLaunchScreen(modeId, this.pendingLaunchOptions, this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('launch');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private renderLaunchScreen(): void {
    if (!this.pendingLaunchModeId || !this.pendingLaunchOptions) return;
    this.currentActions = buildLaunchScreen(this.pendingLaunchModeId, this.pendingLaunchOptions, this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.renderCurrent();
  }

  private openAudioScreen(): void {
    this.currentScreen = 'audio';
    this.selectedIndex = 0;
    this.currentActions = buildAudioScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('audio');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openOptionsScreen(): void {
    this.currentScreen = 'options';
    this.selectedIndex = 0;
    this.currentActions = buildOptionsScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('options');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openPresetsScreen(): void {
    this.currentScreen = 'presets';
    this.selectedIndex = 0;
    this.currentActions = buildPresetsScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('presets');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openLoadScreen(): void {
    this.currentScreen = 'load';
    this.selectedIndex = 0;
    this.currentActions = buildLoadScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('load');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openSaveScreen(): void {
    this.currentScreen = 'save';
    this.selectedIndex = 0;
    this.currentActions = buildSaveScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('save');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openUpdatesScreen(): void {
    this.currentScreen = 'updates';
    this.selectedIndex = 0;
    this.currentActions = buildUpdatesScreen(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('updates');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openMapSelectionScreen(): void {
    if (!this.pendingLaunchOptions) return;
    this.currentScreen = 'map_select';
    this.selectedIndex = 0;
    this.currentActions = buildMapSelectionScreen(this.pendingLaunchOptions, this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('map_select');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openLevelsScreen(): void {
    this.currentScreen = 'levels';
    this.selectedIndex = 0;
    this.currentActions = buildLevelsScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('levels');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openModesScreen(): void {
    this.currentScreen = 'modes';
    this.selectedIndex = 0;
    this.currentActions = buildModesScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('modes');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openToolsScreen(): void {
    this.currentScreen = 'tools';
    this.selectedIndex = 0;
    this.currentActions = buildToolsScreen(this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('tools');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private openHordeDebugScreen(): void {
    this.currentScreen = 'horde_debug';
    this.selectedIndex = 0;
    this.currentActions = buildHordeDebugScreen(this.services, this.buildNavigation());
    this.rendererAdapter.setCurrentScreen('horde_debug');
    this.rendererAdapter.setCurrentActions(this.currentActions);
    this.rendererAdapter.setSelectedIndex(0);
    this.renderCurrent();
  }

  private renderCurrent(): void {
    this.rendererAdapter.renderCurrent(this.services, this.settingsIntegration);
  }

  private getAvailableLaunchMaps(): string[] {
    const mapList = this.services.mapListProvider?.() ?? [];
    const levels = this.services.levelProvider?.() ?? [];
    const merged = Array.from(new Set([...mapList, ...levels.map((l) => l.id)]));
    return merged.length > 0 ? merged : ['default'];
  }

  // ─── Input ──────────────────────────────────────────────────────────

  private setupInputBridge(): void {
    this.rendererAdapter.getRenderer().onHover = (index: number) => {
      this.selectedIndex = index;
      this.rendererAdapter.getRenderer().updateSelection(this.selectedIndex);
    };
    this.rendererAdapter.getRenderer().onClick = (index: number) => {
      this.selectedIndex = index;
      this.activateSelection();
    };
  }

  private attachInput(): void {
    this.detachInput();

    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.visible) return;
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
        case ' ':
          e.preventDefault();
          this.activateSelection();
          break;
        case 'Escape':
          e.preventDefault();
          if (this.currentScreen === 'root') {
            this.hide();
          } else {
            this.goRoot();
          }
          break;
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  private detachInput(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  private selectableIndices(): number[] {
    return this.currentActions
      .map((a, i) => (a.header ? -1 : i))
      .filter((i) => i >= 0);
  }

  private moveSelection(direction: -1 | 1): void {
    const indices = this.selectableIndices();
    if (indices.length === 0) return;
    const currentPos = indices.indexOf(this.selectedIndex);
    const nextPos = (currentPos + direction + indices.length) % indices.length;
    this.selectedIndex = indices[nextPos];
    this.rendererAdapter.getRenderer().updateSelection(this.selectedIndex);
  }

  private activateSelection(): void {
    const action = this.currentActions[this.selectedIndex];
    if (action && !action.header) {
      action.action();
    }
  }

  // ─── Scene management ───────────────────────────────────────────────

  private addMenuStageToScene(): void {
    if (this.menuStageInScene) return;
    const scene = Engine.getEngineScene();
    if (!scene) return;
    const stage = this.cameraSystem.createMenuStage();
    scene.add(stage);
    this.menuStageInScene = true;

    // Force offscreen shader compilation so the first render doesn't
    // suffer from lazy WebGL shader compilation (fixes initial frame drop).
    this.cameraSystem.warmupShaderPipeline();
  }

  private removeMenuStageFromScene(): void {
    if (!this.menuStageInScene) return;
    const scene = Engine.getEngineScene();
    if (!scene) return;
    const stage = this.cameraSystem.getMenuStage();
    if (stage) scene.remove(stage);
    this.menuStageInScene = false;
  }

  // ─── Cleanup ────────────────────────────────────────────────────────

  destroy(): void {
    this.detachInput();
    this.removeMenuStageFromScene();
    this.cameraSystem.disposeTrackedResources();
    this.rendererAdapter.getRenderer().destroy();
  }
}