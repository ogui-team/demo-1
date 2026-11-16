/**
 * SettingsPanel
 *
 * The settings submenu: mouse & camera, keyboard rebinding, touch controls,
 * visual style and audio. Rendered inside MainMenuRenderer's accessory panel
 * and persisted locally.
 *
 * WHAT CHANGED IN THE REVAMP
 * --------------------------
 * 1. A Controls tab that actually has keyboard and mouse settings. The panel
 *    used to be "touch, graphics, audio" for a game whose primary input is a
 *    mouse and keyboard — the mouse had no sensitivity, no invert, and the
 *    keyboard had no rebindable bindings at all. Bindings live in
 *    `KeybindingStore` (the single source of truth); this panel is its editor.
 * 2. Every change applies the moment it is made. The old panel needed a press
 *    of Apply, and Back silently applied too — two paths, one of which the
 *    player could not tell apart from the other.
 * 3. Controls that never did anything were removed rather than relabelled.
 *    `graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom` and `vSync`
 *    were written to localStorage and read by NOTHING — a switch that changed
 *    nothing reads as a working preference, which is worse than no switch.
 *    What remains in the video tab is what the render pipeline really reads:
 *    the visual style and its pixel/colour/dither tuning.
 */

import { OGUI, UI_SCALE_MAX, UI_SCALE_MIN, type ColorVisionMode } from '@engine/2-systems/render/ui/OGUITheme';
import {
  getAccessibilityState,
  getColorVisionMode,
  getUiScale,
  onAccessibilityChange,
  resetAccessibilityState,
  setCaptionsEnabled,
  setColorVisionMode,
  setMotionPreference,
  setUiScale,
  type MotionPreference,
} from '@engine/2-systems/render/ui/AccessibilityPreferences';
import { QualityTier, QUALITY_TIER_PROFILES, getQualityTier, qualityTierController } from '@engine/2-systems/render/QualityTier';
import {
  getActiveAdaptiveQualityState,
  setActiveAdaptiveQualityEnabled,
  setActiveManualResolutionScale,
} from '@engine/2-systems/render/PS1RenderingPipeline';
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets';
import { setGraphicsLook } from '@engine/2-systems/render/PS1RenderingPipeline';
import {
  KEYBINDING_ACTIONS,
  describeBinding,
  resetAllBindings,
  resetBinding,
  setBinding,
  swapBindings,
  type KeybindingAction,
} from '@engine/0-foundation/foundation/KeybindingStore';

export type JoystickStyle = 'Fixed' | 'Dynamic';
export type RenderPipelineMode = 'Raw' | 'Passthrough' | 'Pixelated' | 'Crunchy';

export interface SettingsState {
  // ── Mouse & camera ──
  /** Mouse-look multiplier, 0.1–3. Consumed by PlayController's look math. */
  mouseSensitivity: number;
  invertMouseY: boolean;
  invertMouseX: boolean;
  /** 'firstperson' | 'thirdperson' | 'hybrid'. Consumed by
   *  ClientWorldRuntimeCoordinator.resolveLocalCameraMode. */
  cameraMode: 'firstperson' | 'thirdperson' | 'hybrid';
  /**
   * Third-person boom distance in metres, 1–12. Consumed by
   * `UnifiedCameraSystem`; adjusted continuously with the zoom bindings.
   */
  cameraBoomDistance: number;
  // ── Touch ──
  invertTouchYAxis: boolean;
  touchSensitivity: number;
  joystickStyle: JoystickStyle;
  // ── Visual style ──
  renderPipelineMode: RenderPipelineMode;
  pixelSize: number;
  colorBits: number;
  ditherEnabled: boolean;
  qualityTier: QualityTier;
  /** Active composite look: `ps1`, `crunchy`, `modern` or `ps2`. */
  graphicsLook: 'ps1' | 'crunchy' | 'modern' | 'ps2';
  // ── Audio ──
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
}

const STORAGE_KEY = 'nexus-settings-v1';

const DEFAULT_RENDER_PIPELINE_MODE: RenderPipelineMode = 'Crunchy';

export const DEFAULT_SETTINGS: SettingsState = {
  mouseSensitivity: 1,
  invertMouseY: false,
  invertMouseX: false,
  cameraMode: 'firstperson',
  cameraBoomDistance: 4,
  invertTouchYAxis: false,
  touchSensitivity: 1.0,
  joystickStyle: 'Fixed',
  renderPipelineMode: DEFAULT_RENDER_PIPELINE_MODE,
  pixelSize: 4.0,
  colorBits: 5.0,
  ditherEnabled: true,
  qualityTier: 'medium' as QualityTier,
  graphicsLook: 'ps2' as const,
  masterVolume: 0.85,
  sfxVolume: 0.75,
  musicVolume: 0.65,
};

/**
 * The parsed settings, cached.
 *
 * Cached because the mouse look path reads this file's state on every pointer
 * move and the movement path reads it every frame; parsing localStorage JSON
 * at that rate is waste for a value that changes once a session. The cache is
 * written by `saveSettingsState` and dropped by `invalidateSettingsCache`, so
 * the only stale read left is one that bypasses every mutator here.
 */
let cachedSettings: SettingsState | null = null;

/** Drop the cache. The next `loadSettingsState` re-reads localStorage. */
export function invalidateSettingsCache(): void {
  cachedSettings = null;
}

export function loadSettingsState(): SettingsState {
  if (cachedSettings) return { ...cachedSettings };

  let state = { ...DEFAULT_SETTINGS };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        // KEY-FILTERED merge. A plain `{ ...DEFAULT, ...parsed }` carries every
        // unrecognised key in the stored blob into the live state, and
        // `saveSettingsState` writes the whole object back — so a field the
        // engine deleted (the five dead video fields) would round-trip forever
        // instead of dying on first load. A returning player's blob should
        // MIGRATE, not be preserved along with its own rot.
        for (const [key, value] of Object.entries(parsed)) {
          if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
            (state as Record<string, unknown>)[key] = value;
          }
        }
      }
    } catch {
      state = { ...DEFAULT_SETTINGS };
    }
  }

  // Clamp on the way IN, not only at the point of use. A hand-edited or
  // truncated store is data the look math will otherwise read as truth.
  state.mouseSensitivity = clampNumber(state.mouseSensitivity, 0.1, 3, 1);
  state.touchSensitivity = clampNumber(state.touchSensitivity, 0.1, 3, 1);
  state.pixelSize = clampNumber(state.pixelSize, 1, 10, 4);
  state.colorBits = clampNumber(state.colorBits, 1, 8, 5);
  state.masterVolume = clampNumber(state.masterVolume, 0, 1, 0.85);
  state.sfxVolume = clampNumber(state.sfxVolume, 0, 1, 0.75);
  state.musicVolume = clampNumber(state.musicVolume, 0, 1, 0.65);
  state.joystickStyle = state.joystickStyle === 'Dynamic' ? 'Dynamic' : 'Fixed';
  if (!isRenderPipelineMode(state.renderPipelineMode)) {
    state.renderPipelineMode = DEFAULT_RENDER_PIPELINE_MODE;
  }
  if (!isQualityTier(state.qualityTier)) {
    state.qualityTier = 'medium' as QualityTier;
  }
  if (state.graphicsLook !== 'ps1' && state.graphicsLook !== 'crunchy' && state.graphicsLook !== 'modern' && state.graphicsLook !== 'ps2') {
    state.graphicsLook = 'ps2';
  }
  if (state.cameraMode !== 'firstperson' && state.cameraMode !== 'thirdperson' && state.cameraMode !== 'hybrid') {
    state.cameraMode = 'firstperson';
  }
  state.cameraBoomDistance = clampNumber(state.cameraBoomDistance, 1, 12, 4);

  cachedSettings = state;
  return { ...state };
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function isRenderPipelineMode(value: unknown): value is RenderPipelineMode {
  return value === 'Raw' || value === 'Passthrough' || value === 'Pixelated' || value === 'Crunchy';
}

function isQualityTier(value: unknown): value is QualityTier {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function saveSettingsState(state: SettingsState): void {
  cachedSettings = state;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Best effort only.
  }
}

export function calculateTouchInputDelta(deltaY: number, invertYAxis: boolean): number {
  return invertYAxis ? -deltaY : deltaY;
}

export function getGraphicsDebugLevel(mode: RenderPipelineMode): number {
  if (mode === 'Raw') return 1;
  if (mode === 'Passthrough') return 2;
  if (mode === 'Pixelated') return 3;
  return 4;
}

export function applyDebugGraphicsSettings(state: SettingsState): void {
  if (typeof window === 'undefined') return;

  const debugLevel = getGraphicsDebugLevel(state.renderPipelineMode);
  const settings = (window as any).__graphicsSettings;
  if (settings && typeof settings === 'object') {
    settings.debugLevel = debugLevel;
    settings.pixelSize = state.pixelSize;
    settings.colorBits = state.colorBits;
    settings.ditherEnabled = state.ditherEnabled;
    settings.qualityTier = state.qualityTier;
    settings.shadowQuality = QUALITY_TIER_PROFILES[state.qualityTier].shadowQuality;
    settings.graphicsLook = state.graphicsLook;
  } else {
    (window as any).__graphicsSettings = {
      debugLevel,
      pixelSize: state.pixelSize,
      colorBits: state.colorBits,
      ditherEnabled: state.ditherEnabled,
    };
  }

  const debugConfig = (window as any).__debugGraphicsConfig;
  if (debugConfig && typeof debugConfig.setDebugLevel === 'function') {
    debugConfig.setDebugLevel(debugLevel);
  }

  const debugMenuUpdate = (window as any).__debugMenuUpdateContent;
  if (typeof debugMenuUpdate === 'function') {
    debugMenuUpdate();
  }
}

/** A control currently on screen, able to re-read its own value from state. */
interface LiveControl {
  sync: (state: SettingsState) => void;
}

export type SettingsTab = 'controls' | 'video' | 'audio' | 'accessibility';

/**
 * The adaptive-resolution modes the panel offers.
 *
 * `Auto` is the feedback loop: the pipeline moves the internal resolution
 * inside the tier's band to hold the frame rate. `Off` holds the resolution
 * where it is. A MANUAL OVERRIDE is not a third mode here — it is the scale
 * slider, and it can only be in force while the loop is on, because the
 * pipeline refuses the Auto/Off call while a pin is held. The panel releases
 * the pin before it changes the mode, so the two controls cannot end up
 * contradicting each other.
 */
export type AdaptiveQualityMode = 'Auto' | 'Off';

export class SettingsPanel {
  public readonly element: HTMLDivElement;
  private activeTab: SettingsTab = 'controls';
  private state: SettingsState;
  private onBackCb: (() => void) | null = null;
  private onChangeCb: ((state: SettingsState) => void) | null = null;
  private onResetAllCb: (() => void) | null = null;

  /**
   * The controls currently on screen, each able to re-read its own value.
   *
   * Cleared and rebuilt by `render()`, which is what makes a tab switch the
   * only path that can leave a stale control behind: a control that is no
   * longer in the tree is not in this list either.
   */
  private readonly liveControls: LiveControl[] = [];

  /**
   * The action id currently waiting for a key press, or null.
   *
   * One capture at a time, panel-wide: two rows listening for the same
   * keydown would bind whichever ran first and leave the other row claiming
   * to be listening.
   */
  private capturingActionId: string | null = null;
  private captureHandler: ((event: KeyboardEvent) => void) | null = null;
  private captureBlurHandler: (() => void) | null = null;
  /** The code of the press being resolved, kept so the swap button can rebind it. */
  private lastCapturedCode: string | null = null;

  /**
   * Cancels the accessibility subscription.
   *
   * The accessibility values live in their own module, so the rows that edit
   * them call that module rather than `updateState`. Without this
   * subscription the button that was just clicked would keep showing the
   * OLD value until the panel happened to be rebuilt — a control that lies
   * about what it just did.
   */
  private unsubscribeAccessibility: (() => void) | null = null;

  constructor(initialState?: SettingsState) {
    this.state = initialState ? { ...initialState } : loadSettingsState();
    // Apply the saved tier to render consumers immediately so a returning
    // player gets the same foliage/particle/shadow cost they chose.
    qualityTierController.setTier(this.state.qualityTier);
    setGraphicsLook(this.state.graphicsLook);
    applyDebugGraphicsSettings(this.state);
    this.element = document.createElement('div');
    this.applyRootStyle();
    this.unsubscribeAccessibility = onAccessibilityChange(() => this.refreshVisibleControls());
    this.render();
  }

  setState(state: SettingsState): void {
    this.state = { ...state };
    this.render();
  }

  getState(): SettingsState {
    return { ...this.state };
  }

  onBack(callback: () => void): void {
    this.onBackCb = callback;
  }

  onChange(callback: (state: SettingsState) => void): void {
    this.onChangeCb = callback;
  }

  /** Fired when the player restores every setting and binding to factory. */
  onResetAll(callback: () => void): void {
    this.onResetAllCb = callback;
  }

  private setTab(tab: SettingsTab): void {
    if (this.activeTab === tab) return;
    // Leaving a tab with a capture in flight must end the capture, or the
    // listener stays mounted against rows that no longer exist.
    this.cancelCapture();
    this.activeTab = tab;
    this.render();
  }

  /**
   * Applies a value change WITHOUT rebuilding the panel.
   *
   * `updateState` used to end in `render()`, and `render()` starts with
   * `this.element.innerHTML = ''`. A range input fires `input` continuously
   * while it is being dragged — so every pixel of drag destroyed the entire
   * panel and rebuilt it, focus and all. The slider element under the pointer
   * was replaced mid-gesture, so the drag died, and the row under the cursor
   * became a different control than the one that was grabbed.
   *
   * So: a value change updates the affected control in place, persists, and
   * leaves the DOM alone. Only a tab switch, which genuinely changes which
   * controls exist, still rebuilds.
   */
  private updateState(patch: Partial<SettingsState>): void {
    this.state = { ...this.state, ...patch };
    saveSettingsState(this.state);
    this.onChangeCb?.(this.getState());
    this.refreshVisibleControls();
  }

  /** Writes current state into the controls that are already on screen. */
  private refreshVisibleControls(): void {
    for (const control of this.liveControls) control.sync(this.state);
  }

  /** Tear the panel down: cancel any capture and drop its window listeners. */
  destroy(): void {
    this.cancelCapture();
    // A panel that is still subscribed would repaint controls that are no
    // longer in the document, every time the player changed an accessibility
    // preference anywhere else.
    if (this.unsubscribeAccessibility) {
      this.unsubscribeAccessibility();
      this.unsubscribeAccessibility = null;
    }
    this.onBackCb = null;
    this.onChangeCb = null;
    this.onResetAllCb = null;
    this.liveControls.length = 0;
    this.element.innerHTML = '';
  }

  private render(): void {
    // Stand down any capture BEFORE the rows it listens for are rebuilt.
    // Without this, every path that ends in a rebuild — `setState` from
    // `MainMenu.openSettingsScreen()`, a tab switch (which cancels earlier),
    // `resetAll` — left the window-capture listener mounted against rows that
    // no longer exist, so the next keypress was swallowed and bound into the
    // store after the player had already left the screen.
    this.cancelCapture();
    this.element.innerHTML = '';
    // Drop the previous set before building the next. A control left in this
    // list after its element was removed from the DOM would keep writing into
    // a detached subtree, which is how a "the panel shows last session's
    // value" bug happens.
    this.liveControls.length = 0;

    const titleBar = document.createElement('div');
    titleBar.textContent = 'Settings';
    titleBar.style.fontSize = '20px';
    titleBar.style.fontWeight = '700';
    titleBar.style.color = '#f4f8ff';
    titleBar.style.marginBottom = '12px';
    this.element.appendChild(titleBar);

    const subtitle = document.createElement('div');
    subtitle.textContent = 'Everything applies the moment you change it.';
    subtitle.style.fontSize = '12.5px';
    subtitle.style.color = '#a9bad1';
    subtitle.style.marginBottom = '18px';
    subtitle.style.maxWidth = '100%';
    this.element.appendChild(subtitle);

    const tabs = document.createElement('div');
    this.applyTabRowStyle(tabs);
    tabs.appendChild(this.createTabButton('Controls', 'controls'));
    tabs.appendChild(this.createTabButton('Visual style', 'video'));
    tabs.appendChild(this.createTabButton('Audio', 'audio'));
    tabs.appendChild(this.createTabButton('Accessibility', 'accessibility'));
    this.element.appendChild(tabs);

    const panel = document.createElement('div');
    this.applyPanelStyle(panel);
    this.element.appendChild(panel);

    if (this.activeTab === 'controls') {
      panel.appendChild(this.createSectionHeader('Mouse & camera', 'Applies to keyboard-and-mouse play.'));
      panel.appendChild(this.createSliderRow(
        'Mouse sensitivity',
        this.state.mouseSensitivity,
        0.1,
        3,
        0.05,
        'How fast the camera turns with mouse movement. 1 is the default; higher is faster.',
        (value) => this.updateState({ mouseSensitivity: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'Invert vertical look',
        (s) => s.invertMouseY,
        'Moving the mouse up looks down, and the other way round.',
        (value) => this.updateState({ invertMouseY: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'Invert horizontal look',
        (s) => s.invertMouseX,
        'Moving the mouse right looks left, and the other way round.',
        (value) => this.updateState({ invertMouseX: value }),
      ));
      panel.appendChild(this.createCycleRow(
        'Camera mode',
        (s) => s.cameraMode,
        ['firstperson', 'thirdperson', 'hybrid'] as const,
        'First person rides inside the capsule head. Third person puts a boom behind you along your aim. Hybrid is third-person placement with first-person FOV.',
        (value) => this.updateState({ cameraMode: value }),
        (value) => value.charAt(0).toUpperCase() + value.slice(1) + ' camera.',
      ));

      panel.appendChild(this.createSectionHeader('Keyboard', 'Click a binding, then press the key you want. Escape cancels.'));
      this.renderKeyboardSection(panel);

      panel.appendChild(this.createSectionHeader('Touch controls', 'Shown automatically on touch devices; also available on desktop with ?touch=1.'));
      panel.appendChild(this.createToggleRow(
        'Invert touchscreen Y-axis',
        (s) => s.invertTouchYAxis,
        'Reverse vertical motion for the touchscreen look stick.',
        (value) => this.updateState({ invertTouchYAxis: value }),
      ));
      panel.appendChild(this.createSliderRow(
        'Touch sensitivity',
        this.state.touchSensitivity,
        0.1,
        3,
        0.05,
        'How fast the camera turns with the look stick. 1 is the default.',
        (value) => this.updateState({ touchSensitivity: value }),
      ));
      panel.appendChild(this.createCycleRow(
        'Virtual joystick style',
        (s) => s.joystickStyle,
        ['Fixed', 'Dynamic'] as JoystickStyle[],
        'Fixed keeps the sticks in place; Dynamic places them wherever your thumb lands.',
        (value) => this.updateState({ joystickStyle: value }),
      ));
    } else if (this.activeTab === 'video') {
      panel.appendChild(this.createSectionHeader('Visual style', 'How the finished frame is processed before it reaches the screen.'));
      panel.appendChild(this.createCycleRow(
        'Render style',
        (s) => s.renderPipelineMode,
        ['Raw', 'Passthrough', 'Pixelated', 'Crunchy'] as RenderPipelineMode[],
        this.describeRenderStyle(this.state.renderPipelineMode),
        (value) => this.updateState({ renderPipelineMode: value }),
        (value) => this.describeRenderStyle(value),
      ));
      panel.appendChild(this.createCycleRow(
        'Graphics look',
        (s) => s.graphicsLook,
        ['ps1', 'crunchy', 'modern', 'ps2'] as const,
        'PS1 is the shipped look; Crunchy adds pixelation; Modern is a warm, graded look; PS2 is higher-res with subtle bloom and no dithering.',
        (value) => {
          this.updateState({ graphicsLook: value });
          setGraphicsLook(value);
        },
        (value) => value.charAt(0).toUpperCase() + value.slice(1),
      ));
      panel.appendChild(this.createCycleRow(
        'Quality tier',
        (s) => s.qualityTier,
        ['low', 'medium', 'high'] as QualityTier[],
        'Low cuts foliage, particles and shadows; High keeps everything.',
        (value) => {
          this.updateState({ qualityTier: value });
          qualityTierController.setTier(value);
        },
        (value) => qualityTierController.getProfile().label,
      ));
      panel.appendChild(this.createSectionHeader('Resolution', 'How the frame is scaled to hold the frame rate.'));
      panel.appendChild(this.createCycleRow(
        'Adaptive resolution',
        () => this.adaptiveQualityMode(),
        ['Auto', 'Off'] as AdaptiveQualityMode[],
        this.describeAdaptiveQuality(),
        (value) => this.setAdaptiveQualityMode(value),
        () => this.describeAdaptiveQuality(),
        () => this.adaptiveQualityAvailable(),
      ));
      panel.appendChild(this.createSliderRow(
        'Resolution scale',
        this.adaptiveQualityScale(),
        RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale,
        RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale,
        0.05,
        'Pins the internal resolution. The loop stops moving it while the pin is held, and Adaptive resolution releases the pin again.',
        (value) => this.setManualResolutionScale(value),
        true,
        () => this.adaptiveQualityAvailable(),
      ));
      panel.appendChild(this.createSliderRow(
        'Pixel size',
        this.state.pixelSize,
        1,
        10,
        0.5,
        'Size of the chunky pixels. Used by the Crunchy style.',
        (value) => this.updateState({ pixelSize: value }),
        false,
        (s) => this.styleUsesPixels(s.renderPipelineMode),
      ));
      panel.appendChild(this.createSliderRow(
        'Colour bits',
        this.state.colorBits,
        1,
        8,
        0.5,
        'How many bits per colour channel — lower is more banded. Used by the Crunchy style.',
        (value) => this.updateState({ colorBits: value }),
        false,
        (s) => this.styleUsesPixels(s.renderPipelineMode),
      ));
      panel.appendChild(this.createToggleRow(
        'Dithering',
        (s) => s.ditherEnabled,
        'Softens the banding that colour quantisation creates. Only used by the Crunchy style.',
        (value) => this.updateState({ ditherEnabled: value }),
        (s) => this.styleUsesPixels(s.renderPipelineMode),
      ));
    } else if (this.activeTab === 'audio') {
      panel.appendChild(this.createSectionHeader('Volume', 'Independent mixer channels.'));
      panel.appendChild(this.createSliderRow(
        'Master volume',
        this.state.masterVolume,
        0,
        1,
        0.01,
        'The overall game audio output.',
        (value) => this.updateState({ masterVolume: value }),
        true,
      ));
      panel.appendChild(this.createSliderRow(
        'Effects volume',
        this.state.sfxVolume,
        0,
        1,
        0.01,
        'Weapons, pickups, impacts and interface sounds.',
        (value) => this.updateState({ sfxVolume: value }),
        true,
      ));
      panel.appendChild(this.createSliderRow(
        'Music volume',
        this.state.musicVolume,
        0,
        1,
        0.01,
        'The music mixer output level.',
        (value) => this.updateState({ musicVolume: value }),
        true,
      ));
    } else {
      // ── Accessibility ──────────────────────────────────────────────
      //
      // EVERY ROW HERE HAS A READER, and the reader is the point:
      //
      //   Reduced motion  → the feel layer (the camera shake and the FOV
      //                      impulse) and the stylesheet (every animation
      //                      and transition).
      //   Colour palette  → the OGUI token map, which every panel in the
      //                      client reads.
      //   UI scale        → the whole-HUD scale, and this panel with it.
      //   Captions        → the NPC conversation caption strip.
      //
      // The four values are NOT part of `SettingsState`. They live in
      // `AccessibilityPreferences`, which owns them, persists them and
      // applies them; this panel is that module's editor — the same
      // relationship the keyboard rows have with `KeybindingStore`. The
      // reason is not tidiness: the feel layer lives at 2-systems and
      // cannot import a 4-runtime module, and the OS's reduced-motion
      // preference has to be in force from the first frame of a match,
      // long before anybody opens this menu.
      panel.appendChild(this.createSectionHeader('Motion', 'How much the camera and the interface move.'));
      panel.appendChild(this.createCycleRow(
        'Reduced motion',
        () => getAccessibilityState().motion,
        ['System', 'Reduced', 'Full'] as MotionPreference[],
        describeMotionPreference(getAccessibilityState().motion),
        (value) => setMotionPreference(value),
        (value) => describeMotionPreference(value),
      ));
      panel.appendChild(this.createSectionHeader('Colour vision', 'Remaps the interface colours so they stay apart.'));
      panel.appendChild(this.createCycleRow(
        'Colour palette',
        () => getColorVisionMode(),
        ['Default', 'Deuteranopia', 'Protanopia', 'Tritanopia'] as ColorVisionMode[],
        describeColorVisionMode(getColorVisionMode()),
        (value) => setColorVisionMode(value),
        (value) => describeColorVisionMode(value),
      ));
      panel.appendChild(this.createSectionHeader('Text size', 'Scales the whole interface, including the HUD in play.'));
      panel.appendChild(this.createSliderRow(
        'UI scale',
        getUiScale(),
        UI_SCALE_MIN,
        UI_SCALE_MAX,
        0.05,
        'Makes everything larger or smaller. 1.00 is the default.',
        (value) => setUiScale(value),
      ));
      panel.appendChild(this.createSectionHeader('Speech', 'Text for anything that is spoken.'));
      panel.appendChild(this.createToggleRow(
        'Speech captions',
        () => getAccessibilityState().captions,
        'Shows every NPC line as a caption at the bottom of the screen.',
        (value) => setCaptionsEnabled(value),
      ));
    }

    // ── The action row: EVERY tab, and STICKY ───────────────────────────────
    //
    // This used to be built inside the audio branch, which meant it appeared
    // on the audio tab and nowhere else — on Controls and Visual style the
    // player had no Done button at all. It is also `sticky`, not a plain row
    // after the content: the keyboard list is long enough that a static row
    // sits below the fold, and a settings screen you have to scroll to leave
    // reads as broken. The backdrop is opaque enough to stay legible over the
    // rows that scroll under it.
    const buttonRow = document.createElement('div');
    this.applyButtonRowStyle(buttonRow);
    buttonRow.style.position = 'sticky';
    buttonRow.style.bottom = '0';
    buttonRow.style.zIndex = '2';
    buttonRow.style.padding = '12px 10px 4px';
    buttonRow.style.marginTop = '16px';
    buttonRow.style.background = 'linear-gradient(to bottom, rgba(13,20,34,0) 0%, rgba(13,20,34,0.92) 38%)';
    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.textContent = 'Restore all defaults';
    this.applyActionButtonStyle(resetButton, false);
    resetButton.addEventListener('click', () => this.resetEverything());
    buttonRow.appendChild(resetButton);

    const backButton = document.createElement('button');
    backButton.type = 'button';
    backButton.textContent = 'Done';
    this.applyActionButtonStyle(backButton, true);
    backButton.addEventListener('click', () => this.onBackCb?.());
    buttonRow.appendChild(backButton);
    this.element.appendChild(buttonRow);
  }

  // ── Keyboard section ──────────────────────────────────────────────

  /**
   * One row per rebindable action, grouped.
   *
   * The row is a BUTTON, not a div with a click handler, because the whole
   * point of the panel is that a keyboard user can drive it — and a keydown
   * on a focused button must reach the capture listener rather than
   * re-trigger the button.
   */
  private renderKeyboardSection(panel: HTMLDivElement): void {
    const groups: Array<{ title: string; ids: string[] }> = [
      { title: 'Movement', ids: [] },
      { title: 'Actions & items', ids: [] },
      { title: 'Interface', ids: [] },
    ];
    const groupByKind: Record<string, number> = { movement: 0, actions: 1, interface: 2 };
    for (const action of KEYBINDING_ACTIONS) {
      groups[groupByKind[action.group]].ids.push(action.id);
    }

    for (const group of groups) {
      if (group.ids.length === 0) continue;
      panel.appendChild(this.createSubHeader(group.title));
      for (const id of group.ids) {
        const action = KEYBINDING_ACTIONS.find((entry) => entry.id === id);
        if (action) panel.appendChild(this.createKeybindRow(action));
      }
    }

    const resetRow = document.createElement('div');
    resetRow.style.display = 'flex';
    resetRow.style.justifyContent = 'flex-end';
    const resetKeysButton = document.createElement('button');
    resetKeysButton.type = 'button';
    resetKeysButton.textContent = 'Restore default keys';
    resetKeysButton.style.padding = '10px 16px';
    resetKeysButton.style.borderRadius = '14px';
    resetKeysButton.style.border = `1px solid ${OGUI.border}`;
    resetKeysButton.style.background = 'rgba(255,255,255,0.04)';
    resetKeysButton.style.color = '#c7d4eb';
    resetKeysButton.style.fontSize = '12px';
    resetKeysButton.style.fontWeight = '700';
    resetKeysButton.style.cursor = 'pointer';
    resetKeysButton.addEventListener('click', () => {
      resetAllBindings();
      this.refreshVisibleControls();
    });
    resetRow.appendChild(resetKeysButton);
    panel.appendChild(resetRow);
  }

  private createKeybindRow(action: KeybindingAction): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);
    row.dataset.keybindRow = action.id;

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';
    labelWrapper.style.gap = '12px';

    const labelText = document.createElement('div');
    labelText.textContent = action.label + (action.hold ? ' (hold)' : '');
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const controls = document.createElement('div');
    controls.style.display = 'flex';
    controls.style.alignItems = 'center';
    controls.style.gap = '8px';

    const bindingButton = document.createElement('button');
    bindingButton.type = 'button';
    bindingButton.style.minWidth = '120px';
    bindingButton.style.padding = '10px 14px';
    bindingButton.style.borderRadius = '14px';
    bindingButton.style.border = `1px solid ${OGUI.border}`;
    bindingButton.style.background = 'rgba(255,255,255,0.04)';
    bindingButton.style.color = '#c7d4eb';
    bindingButton.style.cursor = 'pointer';
    bindingButton.style.fontWeight = '700';
    // The chip's whole visual state is these two strings, so they are also its
    // change-detection key: `refreshVisibleControls` runs every control's sync
    // on EVERY change, and a slider drag therefore repainted all ~33 rows per
    // input event — describeBinding allocating a fresh array and string per row
    // to write the text it had already written. Comparing against the last
    // painted pair turns that into 33 string reads and zero DOM writes.
    let lastPaintedText = '';
    let lastCapturing = false;
    const paintBinding = (): void => {
      const capturing = this.capturingActionId === action.id;
      const text = capturing ? 'Press a key…' : describeBinding(action.id);
      if (capturing === lastCapturing && text === lastPaintedText) return;
      lastCapturing = capturing;
      lastPaintedText = text;

      bindingButton.textContent = text;
      if (capturing) {
        bindingButton.style.borderColor = '#7fb2ff';
        bindingButton.style.background = 'rgba(108, 164, 255, 0.16)';
        bindingButton.style.color = '#ecf3ff';
        return;
      }
      bindingButton.style.borderColor = OGUI.border;
      bindingButton.style.background = 'rgba(255,255,255,0.04)';
      bindingButton.style.color = '#c7d4eb';
    };
    bindingButton.addEventListener('click', () => this.startCapture(action.id));
    controls.appendChild(bindingButton);

    const resetButton = document.createElement('button');
    resetButton.type = 'button';
    resetButton.textContent = '↺';
    resetButton.title = `Restore the default key for ${action.label}`;
    resetButton.setAttribute('aria-label', `Restore the default key for ${action.label}`);
    resetButton.style.width = '38px';
    resetButton.style.height = '38px';
    resetButton.style.borderRadius = '12px';
    resetButton.style.border = `1px solid ${OGUI.border}`;
    resetButton.style.background = 'rgba(255,255,255,0.04)';
    resetButton.style.color = '#c7d4eb';
    resetButton.style.cursor = 'pointer';
    resetButton.style.fontSize = '15px';
    resetButton.addEventListener('click', () => {
      resetBinding(action.id);
      this.refreshVisibleControls();
    });
    controls.appendChild(resetButton);

    labelWrapper.appendChild(controls);
    row.appendChild(labelWrapper);

    const desc = document.createElement('div');
    desc.textContent = action.description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '8px';
    row.appendChild(desc);

    const message = document.createElement('div');
    message.style.marginTop = '8px';
    message.style.fontSize = '12px';
    message.style.color = '#ffd9a0';
    message.style.display = 'none';
    // The hook the capture path finds this row's message area by. A field on
    // the row object cannot work: the rows are rebuilt on every render, and a
    // stale field would paint into a detached subtree.
    message.dataset.keybindMessage = '';
    row.appendChild(message);

    this.liveControls.push({ sync: () => paintBinding() });
    paintBinding();
    return row;
  }

  /**
   * Arm the one-at-a-time key capture.
   *
   * The listener is mounted on `window` in the CAPTURE phase and stops
   * propagation, which is what makes the captured key inert for everyone
   * else: without it, pressing Escape here would ALSO close the menu,
   * pressing Space would re-trigger the focused button, and the key the
   * player is trying to bind would fire the game behind the panel.
   */
  private startCapture(actionId: string): void {
    this.cancelCapture();
    this.capturingActionId = actionId;
    this.refreshVisibleControls();

    this.captureHandler = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.type === 'keyup') return;

      // Escape cancels; it is deliberately NOT bindable, because every menu
      // in the engine treats it as "go back".
      if (event.code === 'Escape' || event.key === 'Escape') {
        this.cancelCapture();
        return;
      }

      this.lastCapturedCode = event.code;
      const modifiers = { shift: event.shiftKey, ctrl: event.ctrlKey, meta: event.metaKey };
      const outcome = setBinding(actionId, event.code, modifiers);
      if (outcome.status === 'conflict') {
        this.showCaptureMessage(
          `That key is already bound to ${actionLabel(outcome.conflictActionId)}.`,
          outcome.conflictActionId,
          modifiers,
        );
        return;
      }
      if (outcome.status === 'invalid') {
        this.showCaptureMessage(outcome.reason, null, modifiers);
        return;
      }
      // bound or noop: either way the capture is over and the chip repaints.
      this.cancelCapture();
      this.refreshVisibleControls();
    };

    this.captureBlurHandler = () => this.cancelCapture();

    window.addEventListener('keydown', this.captureHandler, true);
    window.addEventListener('keyup', this.captureHandler, true);
    window.addEventListener('blur', this.captureBlurHandler);
  }

  private showCaptureMessage(
    text: string,
    conflictActionId: string | null,
    modifiers: { shift?: boolean; ctrl?: boolean; meta?: boolean },
  ): void {
    const actionId = this.capturingActionId;
    const message = actionId
      ? this.element.querySelector<HTMLDivElement>(`[data-keybind-row="${actionId}"] [data-keybind-message]`)
      : null;
    if (!message) return;
    message.textContent = text;
    message.style.display = 'block';

    // Replace any previous offer buttons before adding the new pair.
    for (const child of Array.from(message.children)) message.removeChild(child);
    message.textContent = text;

    if (conflictActionId) {
      const swap = document.createElement('button');
      swap.type = 'button';
      swap.textContent = 'Swap';
      swap.style.marginLeft = '8px';
      swap.style.padding = '4px 12px';
      swap.style.borderRadius = '10px';
      swap.style.border = `1px solid ${OGUI.border}`;
      swap.style.background = 'rgba(255,255,255,0.06)';
      swap.style.color = '#e6efff';
      swap.style.cursor = 'pointer';
      swap.style.fontWeight = '700';
      swap.addEventListener('click', () => {
        if (actionId) swapBindings(actionId, conflictActionId, this.lastCapturedCode ?? '', modifiers);
        this.cancelCapture();
        this.refreshVisibleControls();
      });
      message.appendChild(swap);

      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'Keep both';
      cancel.style.marginLeft = '6px';
      cancel.style.padding = '4px 12px';
      cancel.style.borderRadius = '10px';
      cancel.style.border = `1px solid ${OGUI.border}`;
      cancel.style.background = 'transparent';
      cancel.style.color = '#c7d4eb';
      cancel.style.cursor = 'pointer';
      cancel.addEventListener('click', () => this.cancelCapture());
      message.appendChild(cancel);
    }
  }

  private cancelCapture(): void {
    if (this.captureHandler) {
      window.removeEventListener('keydown', this.captureHandler, true);
      window.removeEventListener('keyup', this.captureHandler, true);
    }
    if (this.captureBlurHandler) {
      window.removeEventListener('blur', this.captureBlurHandler);
    }
    this.captureHandler = null;
    this.captureBlurHandler = null;
    this.capturingActionId = null;
    this.refreshVisibleControls();
  }

  /** Restore every setting AND every key binding to the factory values. */
  resetAll(): void {
    this.resetEverything();
  }

  private resetEverything(): void {
    // A capture in flight holds a window listener; rebuilding the rows under
    // it without standing it down is how the next keypress lands in a row
    // that no longer exists.
    this.cancelCapture();
    resetAllBindings();
    // The accessibility preferences are owned by their own module, so they
    // are restored through it. Leaving them behind would mean "Restore all
    // defaults" restores everything EXCEPT the four things the player is
    // most likely to have changed on purpose.
    resetAccessibilityState();
    this.state = { ...DEFAULT_SETTINGS };
    saveSettingsState(this.state);
    this.onChangeCb?.(this.getState());
    this.onResetAllCb?.();
    this.render();
  }

  // ── Style descriptions ────────────────────────────────────────────

  /**
   * Is there a live render pipeline to talk to?
   *
   * The adaptive-resolution controls reach the pipeline through a MODULE-level
   * API, and that API answers `null` when no pipeline is registered. That is
   * the honest signal that the control cannot do anything here, and the rows
   * are dimmed and disabled rather than left looking live.
   */
  private adaptiveQualityAvailable(): boolean {
    return getActiveAdaptiveQualityState() !== null;
  }

  /**
   * The mode the panel shows, read from the LIVE pipeline.
   *
   * The pipeline owns the adaptive state, and the panel is its editor — the
   * same relationship the tier row has with the quality-tier controller. The
   * panel keeps no copy of the value, because a second copy of a number that
   * changes every frame is a second owner of it.
   */
  private adaptiveQualityMode(): AdaptiveQualityMode {
    const state = getActiveAdaptiveQualityState();
    if (!state) return 'Off';
    return state.enabled ? 'Auto' : 'Off';
  }

  /** The internal resolution currently in force, for the slider. */
  private adaptiveQualityScale(): number {
    const state = getActiveAdaptiveQualityState();
    if (!state) return RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale;
    return state.scale;
  }

  /**
   * What the adaptive-resolution row is doing right now, in one sentence.
   *
   * The AUTHORITY is in the sentence on purpose. The pipeline keeps the loop
   * ON while it yields to a pinned scale, so a row that only said "Auto"
   * would be telling the player their resolution is being chosen when it is
   * actually being held.
   *
   * It is a SNAPSHOT of the last repaint, not a live readout: the panel is
   * not in the frame loop, and a sentence that quoted a frame time would be
   * quoting a number from the last time the player touched something. The
   * per-frame numbers live in the diagnostic, which is where a number that
   * moves belongs.
   */
  private describeAdaptiveQuality(): string {
    const state = getActiveAdaptiveQualityState();
    if (!state) {
      return 'The render pipeline is not running, so there is nothing to adapt. This applies in a match.';
    }
    const percent = Math.round(state.scale * 100);
    if (!state.enabled) {
      return `Off — the internal resolution is held at ${percent}%.`;
    }
    if (state.authority === 'manual') {
      return `Auto — the loop is on, but a manual override is holding the internal resolution at ${percent}%.`;
    }
    return `Auto — the loop moves the internal resolution between ${Math.round(state.minScale * 100)}% and ${Math.round(state.maxScale * 100)}% to hold ${state.targetFrameMs.toFixed(2)} ms.`;
  }

  /**
   * Set the adaptive-resolution mode.
   *
   * ORDER MATTERS, and this is the whole point of the method.
   *
   * The pipeline REFUSES the Auto/Off call while a manual pin is held
   * (`setAdaptiveQualityEnabled` answers false when the authority is
   * 'manual'), because a pin is an explicit instruction and the loop must not
   * quietly take the scale back. So the pin is RELEASED first.
   *
   * Without that, a player who had dragged the scale slider and then chose
   * "Off" would watch the control do nothing at all — a switch that changes
   * nothing, which is the exact defect this panel was rebuilt to remove.
   */
  private setAdaptiveQualityMode(mode: AdaptiveQualityMode): void {
    setActiveManualResolutionScale(null);
    setActiveAdaptiveQualityEnabled(mode === 'Auto');
    this.refreshVisibleControls();
  }

  /**
   * Pin the internal resolution.
   *
   * The pipeline clamps the pin into the same bounds this slider's range is
   * built from, so the slider can never show a value the pipeline would
   * refuse.
   */
  private setManualResolutionScale(scale: number): void {
    setActiveManualResolutionScale(scale);
    this.refreshVisibleControls();
  }

  /**
   * True when the selected style actually READS the pixel/colour/dither
   * tuning.
   *
   * Only `Crunchy`. The `Pixelated` stage of the render pipeline
   * (`CrunchyModernPipeline.level3_Pixelation`) hardcodes its own pixel size
   * and has no colour-bits or dither uniforms — only `level4_CrunchyModern`
   * reads any of them. Enabling the rows under `Pixelated` was the exact
   * "control that reads nothing" defect this panel was rebuilt to remove,
   * wearing a different style name.
   */
  private styleUsesPixels(mode: RenderPipelineMode): boolean {
    return mode === 'Crunchy';
  }

  /**
   * What the current render style does, in one sentence.
   *
   * The old panel described the four styles as "legacy, pixelation, and
   * crunchy shader modes" — a sentence that names the code paths, not the
   * picture. Each option here says what the player will SEE.
   */
  private describeRenderStyle(mode: RenderPipelineMode): string {
    if (mode === 'Raw') return 'Raw — the unprocessed engine frame. No post-processing at all; the reference for everything else.';
    if (mode === 'Passthrough') return 'Passthrough — full-resolution clean image, exactly as the renderer draws it.';
    if (mode === 'Pixelated') return 'Pixelated — chunky low-resolution pixels upscaled, for a retro-arcade look.';
    return 'Crunchy — pixelated plus colour quantisation and dithering, for a grainy PS1-era look. Tune with the options below.';
  }

  // ─── Row factories ────────────────────────────────────────────────

  private createSectionHeader(label: string, description: string): HTMLDivElement {
    const header = document.createElement('div');
    header.style.marginTop = '6px';
    const title = document.createElement('div');
    title.textContent = label;
    title.style.fontSize = '13px';
    title.style.fontWeight = '700';
    title.style.color = '#8fb6ff';
    title.style.textTransform = 'uppercase';
    title.style.letterSpacing = '0.08em';
    header.appendChild(title);
    if (description) {
      const sub = document.createElement('div');
      sub.textContent = description;
      sub.style.fontSize = '11.5px';
      sub.style.color = '#7f93b3';
      sub.style.marginTop = '2px';
      header.appendChild(sub);
    }
    return header;
  }

  private createSubHeader(label: string): HTMLDivElement {
    const header = document.createElement('div');
    header.textContent = label;
    header.style.fontSize = '11.5px';
    header.style.fontWeight = '700';
    header.style.color = '#7f93b3';
    header.style.textTransform = 'uppercase';
    header.style.letterSpacing = '0.06em';
    header.style.marginTop = '4px';
    return header;
  }

  private createTabButton(label: string, tab: SettingsTab): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = label;
    this.applyTabButtonStyle(button, this.activeTab === tab);
    button.addEventListener('click', () => this.setTab(tab));
    button.type = 'button';
    return button;
  }

  private createToggleRow(
    label: string,
    get: (state: SettingsState) => boolean,
    description: string,
    set: (value: boolean) => void,
    enabled?: (state: SettingsState) => boolean,
  ): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';
    labelWrapper.style.gap = '12px';

    const labelText = document.createElement('div');
    labelText.textContent = label;
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.style.minWidth = '80px';
    toggle.style.padding = '10px 14px';
    toggle.style.borderRadius = '999px';
    toggle.style.cursor = 'pointer';
    // Without this the state is a word on a button and nothing else: the
    // pressed/unpressed distinction is invisible to a screen reader, and this
    // is a control whose entire purpose is to be in one of two states.
    toggle.setAttribute('aria-pressed', 'false');

    // The paint is factored out so the click path and the external state sync
    // go through the same code. Two copies of this is how a toggle ends up
    // green with `aria-pressed="false"`.
    const paint = (enabledState: boolean, active: boolean): void => {
      toggle.textContent = enabledState ? 'ON' : 'OFF';
      toggle.style.border = `1px solid ${enabledState ? OGUI.toggleOn : OGUI.border}`;
      toggle.style.background = enabledState ? 'rgba(112,168,112,0.18)' : 'rgba(255,255,255,0.04)';
      toggle.style.color = enabledState ? OGUI.toggleOn : '#c8d2e1';
      toggle.setAttribute('aria-pressed', enabledState ? 'true' : 'false');
      toggle.disabled = !active;
      toggle.style.opacity = active ? '1' : '0.45';
      toggle.style.cursor = active ? 'pointer' : 'not-allowed';
    };

    toggle.addEventListener('click', () => {
      if (toggle.disabled) return;
      set(!get(this.state));
    });
    labelWrapper.appendChild(toggle);
    row.appendChild(labelWrapper);

    const desc = document.createElement('div');
    desc.textContent = description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '8px';
    row.appendChild(desc);

    this.liveControls.push({
      sync: (state) => paint(get(state), enabled ? enabled(state) : true),
    });
    paint(get(this.state), enabled ? enabled(this.state) : true);
    return row;
  }

  private createCycleRow<T extends string>(
    label: string,
    get: (state: SettingsState) => T,
    options: T[],
    description: string,
    set: (value: T) => void,
    describe?: (value: T) => string,
    enabled?: (state: SettingsState) => boolean,
  ): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';
    labelWrapper.style.gap = '12px';

    const labelText = document.createElement('div');
    labelText.textContent = label;
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const valueButton = document.createElement('button');
    valueButton.type = 'button';
    valueButton.style.minWidth = '130px';
    valueButton.style.padding = '10px 14px';
    valueButton.style.borderRadius = '18px';
    valueButton.style.border = `1px solid ${OGUI.border}`;
    valueButton.style.background = 'rgba(255,255,255,0.04)';
    valueButton.style.color = '#c7d4eb';
    valueButton.style.cursor = 'pointer';

    // The index comes from CURRENT state, not from the value captured when the
    // row was built. It used to be `options.indexOf(current)` with `current`
    // read once at construction, so after the first click the button's label
    // moved to the next option while the next click still advanced from the
    // original one — the value visibly snapped back and the control had to be
    // clicked twice to move two steps.
    valueButton.addEventListener('click', () => {
      // A disabled control must not answer the click either: a control that
      // is visibly inert and still changes something is worse than one that
      // is visibly inert and does not.
      if (valueButton.disabled) return;
      const index = options.indexOf(get(this.state));
      const nextIndex = index < 0 ? 0 : (index + 1) % options.length;
      set(options[nextIndex]);
    });

    const desc = document.createElement('div');
    desc.textContent = description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '8px';

    const paint = (current: T): void => {
      valueButton.textContent = current;
      // The option list is not visible anywhere in this panel — four graphics
      // presets are only discoverable by clicking and seeing what changes.
      // Announcing them here is what makes the button usable without a pointer.
      valueButton.setAttribute('aria-label', `${label}: ${current}. Options: ${options.join(', ')}`);
      // A cycle button that also SAYS what the current option does is the
      // difference between "Pixelated" and knowing what you just picked.
      if (describe) desc.textContent = describe(current);
    };

    labelWrapper.appendChild(valueButton);
    row.appendChild(labelWrapper);
    row.appendChild(desc);

    this.liveControls.push({
      sync: (state) => {
        // A control that only applies in some modes is DIMMED and DISABLED,
        // so a player can see that it does not apply here instead of
        // pressing it and watching nothing happen.
        const active = enabled ? enabled(state) : true;
        valueButton.disabled = !active;
        valueButton.style.opacity = active ? '1' : '0.45';
        valueButton.style.cursor = active ? 'pointer' : 'not-allowed';
        paint(get(state));
      },
    });
    const initiallyActive = enabled ? enabled(this.state) : true;
    valueButton.disabled = !initiallyActive;
    valueButton.style.opacity = initiallyActive ? '1' : '0.45';
    valueButton.style.cursor = initiallyActive ? 'pointer' : 'not-allowed';
    paint(get(this.state));
    return row;
  }

  private createSliderRow(
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    description: string,
    onChange: (value: number) => void,
    showPercent = false,
    enabled?: (state: SettingsState) => boolean,
  ): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';
    labelWrapper.style.gap = '12px';

    const labelText = document.createElement('div');
    labelText.textContent = label;
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const valueLabel = document.createElement('div');
    valueLabel.textContent = showPercent ? `${Math.round(value * 100)}%` : value.toFixed(2);
    valueLabel.style.fontSize = '13px';
    valueLabel.style.color = '#b8c8e0';
    labelWrapper.appendChild(valueLabel);
    row.appendChild(labelWrapper);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(value);
    slider.className = 'ogui-range';
    slider.style.width = '100%';
    slider.style.marginTop = '10px';
    slider.addEventListener('input', () => {
      const numericValue = parseFloat(slider.value);
      valueLabel.textContent = showPercent ? `${Math.round(numericValue * 100)}%` : numericValue.toFixed(2);
      onChange(numericValue);
    });
    row.appendChild(slider);

    const desc = document.createElement('div');
    desc.textContent = description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '10px';
    row.appendChild(desc);

    this.liveControls.push({
      sync: (state) => {
        slider.disabled = enabled ? !enabled(state) : false;
        slider.style.opacity = slider.disabled ? '0.45' : '1';
      },
    });
    slider.disabled = enabled ? !enabled(this.state) : false;
    slider.style.opacity = slider.disabled ? '0.45' : '1';
    return row;
  }

  // ─── Styles ───────────────────────────────────────────────────────

  private applyRootStyle(): void {
    const s = this.element.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.width = '100%';
    s.maxWidth = '100%';
    s.minHeight = '100%';
    s.padding = '18px';
    s.boxSizing = 'border-box';
    s.background = 'rgba(7, 15, 28, 0.90)';
    s.borderRadius = '24px';
    s.border = `1px solid rgba(255,255,255,0.08)`;
    s.boxShadow = 'inset 0 0 0 1px rgba(255,255,255,0.03), 0 34px 78px rgba(0, 0, 0, 0.25)';
    s.overflowY = 'auto';
    s.maxHeight = '100%';
    // The UI scale is applied to this panel by the OGUI stylesheet
    // (`#ogui-settings-panel { zoom: var(--ogui-ui-scale) }`), so the player
    // can see the effect of the slider on the screen they are using to drag
    // it. A preference that only changes something in a different screen
    // reads as a control that does nothing.
    this.element.id = 'ogui-settings-panel';
  }

  private applyTabRowStyle(el: HTMLDivElement): void {
    const s = el.style;
    s.display = 'grid';
    s.gridTemplateColumns = 'repeat(4, minmax(0, 1fr))';
    s.gap = '10px';
    s.marginBottom = '18px';
  }

  private applyTabButtonStyle(button: HTMLButtonElement, active: boolean): void {
    const s = button.style;
    s.width = '100%';
    s.padding = '14px 16px';
    s.borderRadius = '16px';
    s.border = `1px solid ${active ? '#7fb2ff' : 'rgba(255,255,255,0.08)'}`;
    s.background = active ? 'rgba(108, 164, 255, 0.14)' : 'rgba(255,255,255,0.04)';
    s.color = active ? '#ecf3ff' : '#c5d5eb';
    s.fontSize = '12.75px';
    s.fontWeight = active ? '700' : '500';
    s.cursor = 'pointer';
    s.transition = 'background 0.18s ease, border-color 0.18s ease, color 0.18s ease';
  }

  private applyPanelStyle(el: HTMLDivElement): void {
    const s = el.style;
    s.display = 'grid';
    s.gridTemplateColumns = '1fr';
    s.gap = '16px';
    s.padding = '10px';
    s.background = 'rgba(13, 20, 34, 0.78)';
    s.border = `1px solid rgba(255,255,255,0.08)`;
    s.borderRadius = '20px';
    s.minHeight = '360px';
  }

  private applyControlRowStyle(el: HTMLDivElement): void {
    const s = el.style;
    s.display = 'flex';
    s.flexDirection = 'column';
    s.gap = '10px';
    s.padding = '16px';
    s.borderRadius = '18px';
    s.background = 'rgba(255,255,255,0.03)';
    s.border = `1px solid rgba(255,255,255,0.06)`;
  }

  private applyButtonRowStyle(el: HTMLDivElement): void {
    const s = el.style;
    s.display = 'flex';
    s.justifyContent = 'space-between';
    s.alignItems = 'center';
    s.gap = '12px';
    s.marginTop = '16px';
  }

  private applyActionButtonStyle(button: HTMLButtonElement, primary: boolean): void {
    const s = button.style;
    s.padding = '14px 22px';
    s.borderRadius = '18px';
    s.border = 'none';
    s.cursor = 'pointer';
    s.fontSize = '13px';
    s.fontWeight = '700';
    s.transition = 'transform 0.16s ease, background 0.18s ease';
    s.background = primary ? 'linear-gradient(135deg, #5d8dff, #7fc7ff)' : 'rgba(255,255,255,0.08)';
    s.color = primary ? '#061426' : '#d0e2ff';
    button.addEventListener('mouseenter', () => { s.transform = 'translateY(-1px)'; });
    button.addEventListener('mouseleave', () => { s.transform = 'translateY(0)'; });
  }
}

/** The registry label for an action id, or the id when unknown. */
function actionLabel(actionId: string): string {
  const action = KEYBINDING_ACTIONS.find((entry) => entry.id === actionId);
  return action ? action.label : actionId;
}

/**
 * What the motion preference actually DOES, in one sentence.
 *
 * The words matter here: "Reduced" is a claim about the whole game, and the
 * player needs to know that it removes the CAMERA's movement and leaves the
 * colour feedback (the hit flash, the damage vignette) in place. A
 * preference described as "reduced motion" that silently also removed the
 * hit feedback would be a different feature wearing the same name.
 */
function describeMotionPreference(motion: MotionPreference): string {
  switch (motion) {
    case 'Reduced':
      return 'Reduced — the camera does not shake, zoom or lurch on a hit. The hit is still shown in colour, and the interface stops animating.';
    case 'Full':
      return 'Full — the camera shakes, zooms and the interface animates, whatever your operating system asks for.';
    default:
      return 'System — follow whatever your operating system asks for. Choose Reduced or Full to override it either way.';
  }
}

/** What the colour palette does, in one sentence. */
function describeColorVisionMode(mode: ColorVisionMode): string {
  switch (mode) {
    case 'Deuteranopia':
      return 'Deuteranopia — for green-blind colour vision. Moves the interface greens and reds apart, so a health bar still reads as full, hurt or empty.';
    case 'Protanopia':
      return 'Protanopia — for red-blind colour vision. The same separation, with the "good" end of every bar moved off green as well.';
    case 'Tritanopia':
      return 'Tritanopia — for blue-blind colour vision. Uses a warm palette that separates on brightness instead, because blue and green are the pair that collapse here.';
    default:
      return 'Default — the engine\'s own colours. The 3D world keeps its own colours either way; the mobs are told apart by shape, not by hue.';
  }
}
