/**
 * SettingsPanel
 *
 * A modern settings submenu for touch, graphics, and audio preferences.
 * Designed to render inside MainMenuRenderer accessory panel and persist locally.
 */
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';

export type JoystickStyle = 'Fixed' | 'Dynamic';
export type GraphicsQuality = 'Low' | 'Medium' | 'High' | 'Ultra';
export type FrameRateLimit = '30 FPS' | '60 FPS' | '120 FPS' | 'Uncapped';
export type RenderPipelineMode = 'Raw' | 'Passthrough' | 'Pixelated' | 'Crunchy';

export interface SettingsState {
  invertTouchYAxis: boolean;
  touchSensitivity: number;
  joystickStyle: JoystickStyle;
  graphicsQuality: GraphicsQuality;
  frameRateLimit: FrameRateLimit;
  motionBlur: boolean;
  bloom: boolean;
  vSync: boolean;
  renderPipelineMode: RenderPipelineMode;
  pixelSize: number;
  colorBits: number;
  ditherEnabled: boolean;
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
}

const STORAGE_KEY = 'nexus-settings-v1';

const DEFAULT_RENDER_PIPELINE_MODE: RenderPipelineMode = 'Crunchy';

export const DEFAULT_SETTINGS: SettingsState = {
  invertTouchYAxis: false,
  touchSensitivity: 1.0,
  joystickStyle: 'Fixed',
  graphicsQuality: 'High',
  frameRateLimit: '60 FPS',
  motionBlur: true,
  bloom: true,
  vSync: true,
  renderPipelineMode: DEFAULT_RENDER_PIPELINE_MODE,
  pixelSize: 4.0,
  colorBits: 5.0,
  ditherEnabled: true,
  masterVolume: 0.85,
  sfxVolume: 0.75,
  musicVolume: 0.65,
};

export function loadSettingsState(): SettingsState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_SETTINGS };
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<SettingsState>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettingsState(state: SettingsState): void {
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
  switch (mode) {
    case 'Raw': return 1;
    case 'Passthrough': return 2;
    case 'Pixelated': return 3;
    case 'Crunchy': return 4;
  }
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

export class SettingsPanel {
  public readonly element: HTMLDivElement;
  private activeTab: 'touch' | 'video' | 'audio' = 'touch';
  private state: SettingsState;
  private onApplyCb: (() => void) | null = null;
  private onBackCb: (() => void) | null = null;
  private onChangeCb: ((state: SettingsState) => void) | null = null;

  constructor(initialState?: SettingsState) {
    this.state = initialState ? { ...initialState } : loadSettingsState();
    this.element = document.createElement('div');
    this.applyRootStyle();
    this.render();
  }

  setState(state: SettingsState): void {
    this.state = { ...state };
    this.render();
  }

  getState(): SettingsState {
    return { ...this.state };
  }

  onApply(callback: () => void): void {
    this.onApplyCb = callback;
  }

  onBack(callback: () => void): void {
    this.onBackCb = callback;
  }

  onChange(callback: (state: SettingsState) => void): void {
    this.onChangeCb = callback;
  }

  private setTab(tab: 'touch' | 'video' | 'audio'): void {
    this.activeTab = tab;
    this.render();
  }

  private updateState(patch: Partial<SettingsState>): void {
    this.state = { ...this.state, ...patch };
    this.onChangeCb?.(this.getState());
    this.render();
  }

  private render(): void {
    this.element.innerHTML = '';

    const titleBar = document.createElement('div');
    titleBar.textContent = 'Settings';
    titleBar.style.fontSize = '20px';
    titleBar.style.fontWeight = '700';
    titleBar.style.color = '#f4f8ff';
    titleBar.style.marginBottom = '12px';
    this.element.appendChild(titleBar);

    const subtitle = document.createElement('div');
    subtitle.textContent = 'Responsive settings for touch, graphics, and audio.';
    subtitle.style.fontSize = '12.5px';
    subtitle.style.color = '#a9bad1';
    subtitle.style.marginBottom = '18px';
    subtitle.style.maxWidth = '100%';
    this.element.appendChild(subtitle);

    const tabs = document.createElement('div');
    this.applyTabRowStyle(tabs);
    tabs.appendChild(this.createTabButton('Touch & Controls', 'touch'));
    tabs.appendChild(this.createTabButton('Video & Graphics', 'video'));
    tabs.appendChild(this.createTabButton('Audio', 'audio'));
    this.element.appendChild(tabs);

    const panel = document.createElement('div');
    this.applyPanelStyle(panel);
    this.element.appendChild(panel);

    if (this.activeTab === 'touch') {
      panel.appendChild(this.createToggleRow(
        'Invert Touchscreen Y-Axis',
        this.state.invertTouchYAxis,
        'Reverse vertical motion for touchscreen look/aim.',
        (value) => this.updateState({ invertTouchYAxis: value }),
      ));
      panel.appendChild(this.createSliderRow(
        'Touch Sensitivity',
        this.state.touchSensitivity,
        0.1,
        2.0,
        0.05,
        'Control touchscreen responsiveness for look and aim.',
        (value) => this.updateState({ touchSensitivity: value }),
      ));
      panel.appendChild(this.createCycleRow(
        'Virtual Joystick Style',
        this.state.joystickStyle,
        ['Fixed', 'Dynamic'] as JoystickStyle[],
        'Choose a fixed or dynamic on-screen joystick layout.',
        (value) => this.updateState({ joystickStyle: value }),
      ));
    } else if (this.activeTab === 'video') {
      panel.appendChild(this.createCycleRow(
        'Graphics Quality',
        this.state.graphicsQuality,
        ['Low', 'Medium', 'High', 'Ultra'] as GraphicsQuality[],
        'Select the overall rendering quality preset.',
        (value) => this.updateState({ graphicsQuality: value }),
      ));
      panel.appendChild(this.createCycleRow(
        'Frame Rate Limit',
        this.state.frameRateLimit,
        ['30 FPS', '60 FPS', '120 FPS', 'Uncapped'] as FrameRateLimit[],
        'Choose a frame rate cap for smooth performance.',
        (value) => this.updateState({ frameRateLimit: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'Motion Blur',
        this.state.motionBlur,
        'Enable or disable motion blur effects.',
        (value) => this.updateState({ motionBlur: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'Bloom',
        this.state.bloom,
        'Enable or disable screen bloom in post-processing.',
        (value) => this.updateState({ bloom: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'V-Sync',
        this.state.vSync,
        'Toggle vertical sync to eliminate tearing.',
        (value) => this.updateState({ vSync: value }),
      ));
      panel.appendChild(this.createCycleRow(
        'Render Pipeline',
        this.state.renderPipelineMode,
        ['Raw', 'Passthrough', 'Pixelated', 'Crunchy'] as RenderPipelineMode[],
        'Switch the runtime render pass between legacy, pixelation, and crunchy shader modes.',
        (value) => this.updateState({ renderPipelineMode: value }),
      ));
      panel.appendChild(this.createSliderRow(
        'Pixel Size',
        this.state.pixelSize,
        1,
        10,
        0.5,
        'Set the pixelation / shader sample size for the current render pipeline.',
        (value) => this.updateState({ pixelSize: value }),
      ));
      panel.appendChild(this.createSliderRow(
        'Color Bits',
        this.state.colorBits,
        1,
        8,
        0.5,
        'Control the color quantization level for crunchy shader rendering.',
        (value) => this.updateState({ colorBits: value }),
      ));
      panel.appendChild(this.createToggleRow(
        'Dithering',
        this.state.ditherEnabled,
        'Apply dithering to soften banding in the crunchy shader.',
        (value) => this.updateState({ ditherEnabled: value }),
      ));
    } else {
      panel.appendChild(this.createSliderRow(
        'Master Volume',
        this.state.masterVolume,
        0,
        1,
        0.01,
        'Control the overall game audio output.',
        (value) => this.updateState({ masterVolume: value }),
        true,
      ));
      panel.appendChild(this.createSliderRow(
        'SFX Volume',
        this.state.sfxVolume,
        0,
        1,
        0.01,
        'Adjust sound effects volume independently.',
        (value) => this.updateState({ sfxVolume: value }),
        true,
      ));
      panel.appendChild(this.createSliderRow(
        'Music Volume',
        this.state.musicVolume,
        0,
        1,
        0.01,
        'Set the music mixer output level.',
        (value) => this.updateState({ musicVolume: value }),
        true,
      ));
    }

    const buttonRow = document.createElement('div');
    this.applyButtonRowStyle(buttonRow);
    const backButton = document.createElement('button');
    backButton.textContent = 'Back';
    this.applyActionButtonStyle(backButton, false);
    backButton.addEventListener('click', () => this.onBackCb?.());
    buttonRow.appendChild(backButton);

    const applyButton = document.createElement('button');
    applyButton.textContent = 'Apply';
    this.applyActionButtonStyle(applyButton, true);
    applyButton.addEventListener('click', () => this.onApplyCb?.());
    buttonRow.appendChild(applyButton);
    this.element.appendChild(buttonRow);
  }

  private createTabButton(label: string, tab: 'touch' | 'video' | 'audio'): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = label;
    this.applyTabButtonStyle(button, this.activeTab === tab);
    button.addEventListener('click', () => this.setTab(tab));
    button.type = 'button';
    return button;
  }

  private createToggleRow(label: string, enabled: boolean, description: string, onChange: (value: boolean) => void): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';

    const labelText = document.createElement('div');
    labelText.textContent = label;
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = enabled ? 'ON' : 'OFF';
    toggle.style.minWidth = '80px';
    toggle.style.padding = '10px 14px';
    toggle.style.borderRadius = '999px';
    toggle.style.border = `1px solid ${enabled ? OGUI.toggleOn : OGUI.border}`;
    toggle.style.background = enabled ? 'rgba(112,168,112,0.18)' : 'rgba(255,255,255,0.04)';
    toggle.style.color = enabled ? OGUI.toggleOn : '#c8d2e1';
    toggle.style.cursor = 'pointer';
    toggle.addEventListener('click', () => onChange(!enabled));
    labelWrapper.appendChild(toggle);
    row.appendChild(labelWrapper);

    const desc = document.createElement('div');
    desc.textContent = description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '8px';
    row.appendChild(desc);
    return row;
  }

  private createCycleRow<T extends string>(
    label: string,
    current: T,
    options: T[],
    description: string,
    onChange: (value: T) => void,
  ): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';

    const labelText = document.createElement('div');
    labelText.textContent = label;
    labelText.style.fontSize = '14px';
    labelText.style.fontWeight = '700';
    labelText.style.color = '#eef4ff';
    labelWrapper.appendChild(labelText);

    const valueButton = document.createElement('button');
    valueButton.type = 'button';
    valueButton.textContent = current;
    valueButton.style.minWidth = '110px';
    valueButton.style.padding = '10px 14px';
    valueButton.style.borderRadius = '18px';
    valueButton.style.border = `1px solid ${OGUI.border}`;
    valueButton.style.background = 'rgba(255,255,255,0.04)';
    valueButton.style.color = '#c7d4eb';
    valueButton.style.cursor = 'pointer';
    valueButton.addEventListener('click', () => {
      const nextIndex = (options.indexOf(current) + 1) % options.length;
      onChange(options[nextIndex]);
    });
    labelWrapper.appendChild(valueButton);
    row.appendChild(labelWrapper);

    const desc = document.createElement('div');
    desc.textContent = description;
    desc.style.fontSize = '12px';
    desc.style.color = '#9ab2d4';
    desc.style.marginTop = '8px';
    row.appendChild(desc);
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
  ): HTMLDivElement {
    const row = document.createElement('div');
    this.applyControlRowStyle(row);

    const labelWrapper = document.createElement('div');
    labelWrapper.style.display = 'flex';
    labelWrapper.style.justifyContent = 'space-between';
    labelWrapper.style.alignItems = 'center';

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
    return row;
  }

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
  }

  private applyTabRowStyle(el: HTMLDivElement): void {
    const s = el.style;
    s.display = 'grid';
    s.gridTemplateColumns = 'repeat(3, minmax(0, 1fr))';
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
