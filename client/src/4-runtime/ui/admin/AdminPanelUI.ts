/**
 * AdminPanelUI — DOM overlay for the unified admin & debug panel.
 *
 * Invariants:
 *  - Owns every node it creates; `dispose()` removes them all.
 *  - Every listener is registered with a shared AbortSignal, so a single
 *    abort() tears down the hotkey, the drag handler and every input binding.
 *  - No native Date.now()/performance.now(): the refresh cadence is driven by
 *    the caller-supplied frame callback (engine onRender), and all timestamps
 *    come from AdminPanelController.
 *  - Typing in the console input never leaks into the game: keydown/keyup are
 *    stopped and pointer lock is released while the panel has focus.
 */

import { ADMIN_TAB_IDS, type AdminPanelController, type AdminTabId, ALL_ENEMY_MODEL_KEYS } from '@engine/2-systems/editor/admin/AdminPanelController';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { setContext } from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import type { EnemyVariantId } from '@shared/contracts';
import { ENEMY_VARIANT_IDS } from '@shared/contracts';

const TAB_LABELS: Record<AdminTabId, string> = {
  player: 'CHEATS',
  spawn: 'SPAWNER',
  stress: 'STRESS',
  vendor: 'VENDOR',
  alchemy: 'SMITH',
  simulation: 'SIM',
  render: 'RENDER',
  graphics: 'GRAPHICS',
  console: 'CONSOLE',
  abilities: 'SPELLS',
  objects: 'OBJECTS',
};

const TIME_SCALE_PRESETS: ReadonlyArray<{ label: string; scale: number }> = [
  { label: 'II', scale: 0 },
  { label: '0.1x', scale: 0.1 },
  { label: '0.5x', scale: 0.5 },
  { label: '1x', scale: 1 },
  { label: '2x', scale: 2 },
  { label: '5x', scale: 5 },
];

const ALL_MODEL_KEYS: readonly string[] = ALL_ENEMY_MODEL_KEYS;

export type AdminHotkeyCombo = 'f1' | 'f7' | 'backquote' | 'ctrl+shift+d';

/**
 * Hotkey ownership map — verified against the live runtime, do not reuse:
 *   F1  DebugManager (system dashboard)  F2  DebugOverlay
 *   F3  Debug inspector                 F4  DODInspector
 *   F6  legacy DebugMenu                0   GameConsole
 * Free: F5, F7, and Ctrl+Shift+D.
 *
 * `0` is GameConsole's, not this panel's: `ADMIN_HOTKEYS.backquote` below is a
 * selectable option for the ADMIN panel alone and is unused by default
 * (`phase5-ui.ts` passes `ctrl+shift+d`). The console's own binding lives in
 * `editor/Console.ts` and is not configurable from here.
 */
export const ADMIN_HOTKEYS: Record<AdminHotkeyCombo, string> = {
  f1: 'F1',
  f7: 'F7',
  backquote: '`',
  'ctrl+shift+d': 'Ctrl+Shift+D',
};

export interface AdminPanelUIConfig {
  controller: AdminPanelController;
  /**
   * Toggle binding. Defaults to `ctrl+shift+d`, which is the only listed combo
   * not already owned by another overlay — see ADMIN_HOTKEYS.
   */
  hotkey?: AdminHotkeyCombo;
  notify?: (message: string) => void;
}

const DEFAULT_POSITION = { x: 48, y: 64 };
const MIN_WIDTH = 560;
const MIN_HEIGHT = 420;

export class AdminPanelUI {
  private readonly controller: AdminPanelController;
  private readonly abortController = new AbortController();
  private readonly hotkey: AdminHotkeyCombo;
  private readonly unsubscribeState: () => void;
  private readonly unsubscribeLog: () => void;
  private readonly ownedNodes: HTMLElement[] = [];
  private readonly notify: (message: string) => void;

  private root!: HTMLDivElement;
  private header!: HTMLDivElement;
  private body!: HTMLDivElement;
  private tabBar!: HTMLDivElement;
  private tabBodies = new Map<AdminTabId, HTMLDivElement>();
  private objectButtons = new Map<string, HTMLButtonElement>();
  private editorHeaderButton: HTMLButtonElement | null = null;

  private open = false;
  private collapsed = false;
  private disposed = false;
  private consoleTextFocused = false;
  private panelX = DEFAULT_POSITION.x;
  private panelY = DEFAULT_POSITION.y;

  private statusLine!: HTMLDivElement;
  private playerVitals!: HTMLDivElement;
  private entityMonitor!: HTMLDivElement;
  private simulationStatus!: HTMLDivElement;
  private stressStatus!: HTMLDivElement;
  private stressHydrateHint!: HTMLDivElement;
  private vendorList!: HTMLDivElement;
  private alchemyStatus!: HTMLDivElement;
  private consoleOutput!: HTMLDivElement;
  private consoleInput!: HTMLInputElement;
  private suggestionList!: HTMLDivElement;
  private sliderReadouts = new Map<string, HTMLSpanElement>();
  private toggleButtons = new Map<string, HTMLButtonElement>();
  private timeScaleButtons = new Map<number, HTMLButtonElement>();
  private graphicsLookButtons = new Map<string, HTMLButtonElement>();
  private refreshVariantStats!: () => void;
  private coordInputs = new Map<'x' | 'y' | 'z', HTMLInputElement>();
  private quickActionInputs: HTMLInputElement[] = [];

  constructor(config: AdminPanelUIConfig) {
    this.controller = config.controller;
    this.hotkey = config.hotkey ?? 'ctrl+shift+d';
    this.notify = config.notify ?? (() => {});

    this.buildDom();
    this.bindHotkey();
    this.bindEditorHeaderButton();
    this.bindFocusGuards();

    this.unsubscribeState = this.controller.onStateChange(() => this.refresh());
    this.unsubscribeLog = this.controller.onLogChange(() => this.refreshConsoleOutput());
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  isOpen(): boolean {
    return this.open;
  }

  toggle(): void {
    this.open ? this.close() : this.show();
  }

  show(): void {
    if (this.disposed || this.open) return;
    this.open = true;
    // A DOM panel needs a free cursor: the native <select> dropdowns (enemy
    // spawner) cannot open while the pointer is locked to the canvas, which is
    // why they were only clickable after ESC opened the menu. Switch to the 'ui'
    // input context and release the lock, exactly as the main menu does.
    setContext('ui');
    if (typeof document !== 'undefined' && document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      document.exitPointerLock();
    }
    this.root.style.display = 'flex';
    this.refresh();
    this.refreshConsoleOutput();
  }

  close(): void {
    if (this.disposed || !this.open) return;
    this.open = false;
    this.root.style.display = 'none';
    // A console field that keeps focus would keep swallowing game keys.
    if (this.consoleTextFocused && document.activeElement === this.consoleInput) {
      this.consoleInput.blur();
    }
    // Hand the input context back to whatever the panel interrupted (game or
    // editor), so closing it does not leave the engine stuck in 'ui'.
    setContext(Engine.getAuthoritativeInputContext());
    this.notify('Admin panel closed');
  }

  /** True while the user is typing — controllers use this to suppress input. */
  isTextEntryActive(): boolean {
    return this.consoleTextFocused;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // 1. Listeners (hotkey, drag, inputs) — one abort removes them all.
    this.abortController.abort();

    // 2. Editor header button.
    this.editorHeaderButton?.remove();
    this.editorHeaderButton = null;

    // 3. Controller subscriptions.
    this.unsubscribeState();
    this.unsubscribeLog();

    // 4. Every DOM node this component created.
    while (this.ownedNodes.length > 0) {
      const node = this.ownedNodes.pop();
      node?.remove();
    }
    this.tabBodies.clear();
    this.toggleButtons.clear();
    this.timeScaleButtons.clear();
    this.sliderReadouts.clear();
    this.coordInputs.clear();
    this.quickActionInputs = [];
  }

  // ─── Hotkey ───────────────────────────────────────────────────────────────

  private matchesHotkey(event: KeyboardEvent): boolean {
    switch (this.hotkey) {
      case 'f1':
        return event.key === 'F1' || event.code === 'F1';
      case 'f7':
        return event.key === 'F7' || event.code === 'F7';
      case 'backquote':
        return (event.key === '`' || event.key === '~' || event.code === 'Backquote')
          && !event.ctrlKey && !event.metaKey;
      case 'ctrl+shift+d':
        return (event.ctrlKey || event.metaKey) && event.shiftKey
          && event.key.toLowerCase() === 'd';
      default:
        return false;
    }
  }

  private bindHotkey(): void {
    const signal = this.abortController.signal;
    window.addEventListener('keydown', (event: KeyboardEvent) => {
      if (!this.matchesHotkey(event)) return;
      // Never steal the hotkey while the user is typing a console command.
      if (this.consoleTextFocused) return;
      event.preventDefault();
      this.toggle();
    }, { signal });
  }

  private bindEditorHeaderButton(): void {
    if (typeof document === 'undefined' || !document.body) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'admin-panel-toggle';
    button.textContent = 'ADMIN';
    button.title = `Toggle the admin & debug panel (${this.hotkeyLabel()})`;
    Object.assign(button.style, {
      position: 'fixed',
      top: '12px',
      // Left of the player roster, not on top of it.
      //
      // `HUDSystem` anchors the roster at `top:14px; right:14px`, so this
      // button used to cover the roster's first rows: it is z 9220 against the
      // HUD's 1000, so it painted straight over names and HP numbers rather
      // than sitting behind them. The roster's width is bounded at 150px
      // (border-box) precisely so this offset can be a constant —
      // 14 gutter + 150 roster + 12 gap = 176. If the roster cap is ever
      // raised, this number has to be raised with it;
      // `test/client/engine/ui/HUDCornerBudget.test.ts` pins the pair together.
      right: '176px',
      zIndex: String(OGUI.zDebug + 120),
      padding: '6px 12px',
      border: `1px solid ${OGUI.border}`,
      background: 'rgba(0,0,0,0.72)',
      color: OGUI.textPri,
      fontFamily: OGUI.font,
      fontSize: '10px',
      fontWeight: 'bold',
      letterSpacing: '2px',
      cursor: 'pointer',
      pointerEvents: 'auto',
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggle();
    }, { signal: this.abortController.signal });
    document.body.appendChild(button);
    this.ownedNodes.push(button);
    this.editorHeaderButton = button;
  }

  private hotkeyLabel(): string {
    return ADMIN_HOTKEYS[this.hotkey] ?? 'Ctrl+Shift+D';
  }

  /**
   * While the panel is open the mouse must be usable, so pointer lock is
   * released; keyboard events are only swallowed for text fields, otherwise the
   * game would go deaf whenever the panel is merely visible.
   */
  private bindFocusGuards(): void {
    const signal = this.abortController.signal;
    this.root.addEventListener('focusin', (event) => {
      const target = event.target as HTMLElement | null;
      this.consoleTextFocused = target === this.consoleInput;
    }, { signal });
    this.root.addEventListener('focusout', (event) => {
      const target = event.target as HTMLElement | null;
      if (target === this.consoleInput) this.consoleTextFocused = false;
    }, { signal });
    for (const input of [this.consoleInput]) {
      input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key !== 'Tab') event.preventDefault();
        this.handleConsoleKeydown(event);
      }, { signal });
    }
  }

  private handleConsoleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.submitConsole();
      return;
    }
    if (event.key === 'ArrowUp') {
      const previous = this.controller.historyBack();
      if (previous !== null) this.consoleInput.value = previous;
      return;
    }
    if (event.key === 'ArrowDown') {
      const next = this.controller.historyForward();
      this.consoleInput.value = next ?? '';
      return;
    }
    if (event.key === 'Tab') {
      const suggestions = this.controller.getConsoleSuggestions(this.consoleInput.value);
      if (suggestions.length === 1) {
        this.consoleInput.value = suggestions[0];
        this.renderSuggestions(suggestions, 0);
      }
      return;
    }
    if (event.key === 'Escape') {
      this.consoleInput.value = '';
      this.renderSuggestions([], 0);
      return;
    }
    this.renderSuggestions(this.controller.getConsoleSuggestions(this.consoleInput.value), 0);
  }

  private submitConsole(): void {
    const value = this.consoleInput.value;
    this.consoleInput.value = '';
    this.renderSuggestions([], 0);
    this.controller.runConsoleCommand(value);
  }

  // ─── DOM construction ─────────────────────────────────────────────────────

  private track<T extends HTMLElement>(node: T): T {
    this.ownedNodes.push(node);
    return node;
  }

  private buildDom(): void {
    const root = document.createElement('div');
    root.id = 'admin-panel';
    Object.assign(root.style, {
      position: 'fixed',
      left: `${this.panelX}px`,
      top: `${this.panelY}px`,
      width: `${MIN_WIDTH}px`,
      minHeight: `${MIN_HEIGHT}px`,
      maxWidth: 'min(720px, 94vw)',
      maxHeight: '86vh',
      display: 'none',
      flexDirection: 'column',
      zIndex: String(OGUI.zDebug + 200),
      background: 'rgba(9, 9, 11, 0.96)',
      border: `1px solid ${OGUI.borderSel}`,
      boxShadow: '0 18px 48px rgba(0,0,0,0.66)',
      color: OGUI.textPri,
      fontFamily: OGUI.font,
      fontSize: '11px',
      lineHeight: '1.45',
      pointerEvents: 'auto',
      overflow: 'hidden',
    });
    document.body.appendChild(root);
    this.root = root;
    this.track(root);

    this.header = this.buildHeader();
    root.appendChild(this.header);
    root.appendChild(this.buildTabBar());
    this.body = this.track(document.createElement('div'));
    Object.assign(this.body.style, {
      flex: '1',
      overflow: 'auto',
      padding: '10px 12px 14px',
    });
    root.appendChild(this.body);

    for (const tab of ADMIN_TAB_IDS) {
      const section = this.track(document.createElement('div'));
      section.dataset.adminTab = tab;
      section.style.display = tab === this.controller.activeTab ? 'block' : 'none';
      this.body.appendChild(section);
      this.tabBodies.set(tab, section);
    }

    this.buildPlayerTab();
    this.buildSimulationTab();
    this.buildSpawnTab();
    this.buildStressTab();
    this.buildVendorTab();
    this.buildAlchemyTab();
    this.buildRenderTab();
    this.buildGraphicsTab();
    this.buildConsoleTab();
    this.buildAbilitiesTab();
    this.buildObjectsTab();

    this.statusLine = this.track(document.createElement('div'));
    Object.assign(this.statusLine.style, {
      borderTop: `1px solid ${OGUI.borderDim}`,
      padding: '5px 12px',
      fontSize: '10px',
      color: OGUI.textSec,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
    root.appendChild(this.statusLine);

    this.bindDrag();
  }

  private buildHeader(): HTMLDivElement {
    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '6px 10px',
      background: 'rgba(255,255,255,0.045)',
      borderBottom: `1px solid ${OGUI.border}`,
      cursor: 'move',
      userSelect: 'none',
      flexShrink: '0',
    });

    const title = document.createElement('span');
    title.textContent = 'ADMIN & DEBUG';
    Object.assign(title.style, {
      color: OGUI.textWhite,
      fontWeight: 'bold',
      letterSpacing: '2px',
      fontSize: '10px',
      flex: '1',
    });
    header.appendChild(title);

    const hotkeyHint = document.createElement('span');
    hotkeyHint.textContent = this.hotkeyLabel();
    Object.assign(hotkeyHint.style, {
      color: OGUI.textDim,
      fontSize: '9px',
      border: `1px solid ${OGUI.borderDim}`,
      padding: '1px 5px',
    });
    header.appendChild(hotkeyHint);

    const collapseButton = this.createSmallButton(this.collapsed ? '▶' : '▼', () => {
      this.collapsed = !this.collapsed;
      this.body.style.display = this.collapsed ? 'none' : 'block';
      this.statusLine.style.display = this.collapsed ? 'none' : 'block';
      collapseButton.textContent = this.collapsed ? '▶' : '▼';
    });
    header.appendChild(collapseButton);

    const restartButton = this.createSmallButton('RESTART SESSION', () => {
      const result = this.controller.restartSession();
      if (!result.ok) {
        this.notify?.(`Restart blocked: ${result.reason}`);
        return;
      }
      // Full restart: the bootloader re-runs Engine.init → bootstrapClientRuntime
      // from a clean slate. This is the only reliable way to rebuild the engine
      // surface after a crash.
      window.location.reload();
    });
    Object.assign(restartButton.style, {
      color: OGUI.deathText,
      border: `1px solid ${OGUI.deathText}`,
      background: 'rgba(128, 0, 0, 0.35)',
    });
    header.appendChild(restartButton);

    return header;
  }

  private buildTabBar(): HTMLDivElement {
    const bar = document.createElement('div');
    Object.assign(bar.style, {
      display: 'flex',
      gap: '1px',
      background: 'rgba(0,0,0,0.55)',
      borderBottom: `1px solid ${OGUI.borderDim}`,
      flexShrink: '0',
      overflowX: 'auto',
    });
    for (const tab of ADMIN_TAB_IDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.adminTabButton = tab;
      button.textContent = TAB_LABELS[tab];
      Object.assign(button.style, {
        flex: '1',
        minWidth: '62px',
        padding: '6px 4px',
        border: 'none',
        borderRight: `1px solid ${OGUI.borderDim}`,
        background: 'rgba(0,0,0,0.4)',
        color: OGUI.textSec,
        fontFamily: 'inherit',
        fontSize: '9px',
        fontWeight: 'bold',
        letterSpacing: '1px',
        cursor: 'pointer',
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        this.controller.setTab(tab);
      }, { signal: this.abortController.signal });
      bar.appendChild(button);
    }
    this.tabBar = bar;
    return bar;
  }

  private bindDrag(): void {
    const signal = this.abortController.signal;
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    this.header.addEventListener('mousedown', (event: MouseEvent) => {
      // Ignore drags that start on a header control.
      if ((event.target as HTMLElement)?.tagName === 'BUTTON') return;
      dragging = true;
      offsetX = event.clientX - this.panelX;
      offsetY = event.clientY - this.panelY;
      event.preventDefault();
    }, { signal });

    window.addEventListener('mousemove', (event: MouseEvent) => {
      if (!dragging) return;
      // Clamp so the panel can never be dragged fully off-screen.
      const maxX = Math.max(0, window.innerWidth - 120);
      const maxY = Math.max(0, window.innerHeight - 40);
      this.panelX = Math.min(maxX, Math.max(0, event.clientX - offsetX));
      this.panelY = Math.min(maxY, Math.max(0, event.clientY - offsetY));
      this.root.style.left = `${this.panelX}px`;
      this.root.style.top = `${this.panelY}px`;
    }, { signal });

    window.addEventListener('mouseup', () => {
      dragging = false;
    }, { signal });
  }

  // ─── Widget helpers ───────────────────────────────────────────────────────

  private createSmallButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      border: `1px solid ${OGUI.borderDim}`,
      background: 'rgba(0,0,0,0.3)',
      color: OGUI.textPri,
      fontFamily: 'inherit',
      fontSize: '10px',
      padding: '2px 8px',
      cursor: 'pointer',
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    }, { signal: this.abortController.signal });
    return button;
  }

  private createSection(parent: HTMLElement, title: string): HTMLDivElement {
    const section = document.createElement('div');
    Object.assign(section.style, {
      marginBottom: '12px',
      border: `1px solid ${OGUI.borderDim}`,
      background: 'rgba(255,255,255,0.018)',
    });
    const heading = document.createElement('div');
    heading.textContent = title;
    Object.assign(heading.style, {
      padding: '4px 8px',
      fontSize: '9px',
      fontWeight: 'bold',
      letterSpacing: '2px',
      color: OGUI.textHead,
      borderBottom: `1px solid ${OGUI.borderDim}`,
      background: 'rgba(0,0,0,0.3)',
    });
    section.appendChild(heading);
    const content = document.createElement('div');
    Object.assign(content.style, { padding: '8px' });
    section.appendChild(content);
    parent.appendChild(section);
    return content;
  }

  private createRow(parent: HTMLElement, label: string): HTMLDivElement {
    const row = document.createElement('div');
    Object.assign(row.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      marginBottom: '6px',
      flexWrap: 'wrap',
    });
    if (label) {
      const labelEl = document.createElement('span');
      labelEl.textContent = label;
      Object.assign(labelEl.style, {
        color: OGUI.textSec,
        fontSize: '10px',
        minWidth: '96px',
      });
      row.appendChild(labelEl);
    }
    parent.appendChild(row);
    return row;
  }

  private createToggle(
    parent: HTMLElement,
    key: string,
    label: string,
    initial: boolean,
    onChange: (next: boolean) => void,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    const paint = (value: boolean): void => {
      button.textContent = `[${value ? 'x' : ' '}] ${label}`;
      Object.assign(button.style, {
        padding: '3px 9px',
        border: `1px solid ${value ? OGUI.toggleOn : OGUI.borderDim}`,
        background: value ? 'rgba(112,168,112,0.16)' : 'rgba(0,0,0,0.3)',
        color: value ? OGUI.toggleOn : OGUI.textSec,
        fontFamily: 'inherit',
        fontSize: '10px',
        cursor: 'pointer',
      });
    };
    paint(initial);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      const next = !(button.textContent?.startsWith('[x]') ?? false);
      onChange(next);
      paint(next);
    }, { signal: this.abortController.signal });
    this.toggleButtons.set(key, button);
    parent.appendChild(button);
    return button;
  }

  private createSlider(
    parent: HTMLElement,
    key: string,
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    onChange: (value: number) => void,
  ): void {
    const row = this.createRow(parent, label);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    Object.assign(input.style, { flex: '1', minWidth: '120px', cursor: 'pointer' });
    const readout = document.createElement('span');
    readout.textContent = Number(initial).toFixed(2);
    Object.assign(readout.style, {
      color: OGUI.textWhite,
      fontSize: '10px',
      minWidth: '42px',
      textAlign: 'right',
    });
    input.addEventListener('input', (event) => {
      const value = Number((event.target as HTMLInputElement).value);
      readout.textContent = value.toFixed(2);
      onChange(value);
    }, { signal: this.abortController.signal });
    row.appendChild(input);
    row.appendChild(readout);
    this.sliderReadouts.set(key, readout);
  }

  private createActionButton(
    parent: HTMLElement,
    label: string,
    onClick: () => void,
    tone: 'default' | 'danger' | 'good' | 'warn' = 'default',
  ): void {
    const color = tone === 'danger' ? OGUI.warn : tone === 'good' ? OGUI.ok : tone === 'warn' ? OGUI.warn : OGUI.textPri;
    const button = this.createSmallButton(label, onClick);
    button.style.color = color;
    button.style.borderColor = tone === 'default' ? OGUI.borderDim : color;
    parent.appendChild(button);
  }

  private createNumberInput(
    parent: HTMLElement,
    axis: 'x' | 'y' | 'z',
    initial: number,
  ): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '0.5';
    input.value = String(initial);
    Object.assign(input.style, {
      width: '84px',
      background: 'rgba(0,0,0,0.45)',
      border: `1px solid ${OGUI.borderDim}`,
      color: OGUI.textWhite,
      fontFamily: 'inherit',
      fontSize: '10px',
      padding: '2px 4px',
    });
    this.coordInputs.set(axis, input);
    parent.appendChild(input);
    return input;
  }

  // ─── Tab A ────────────────────────────────────────────────────────────────

  private buildPlayerTab(): void {
    const host = this.tabBodies.get('player');
    if (!host) return;

    const movement = this.createSection(host, 'MOVEMENT / COLLISION');
    this.createToggle(movement, 'noclip', 'NOCLIP', false, (v) => this.controller.toggleNoclip(v));
    this.createToggle(movement, 'freeCam', 'FREE-CAM', false, (v) => this.controller.toggleFreeCam(v));
    this.createSlider(movement, 'walkSpeed', 'Walk speed', 0.5, 5, 0.05, 1, (v) => this.controller.setWalkSpeedMultiplier(v));
    this.createSlider(movement, 'jump', 'Jump height', 0.25, 4, 0.05, 1, (v) => this.controller.setJumpMultiplier(v));
    this.createSlider(movement, 'gravity', 'Gravity scale', 0, 3, 0.05, 1, (v) => this.controller.setGravityScale(v));

    const vitals = this.createSection(host, 'PLAYER VITALS');
    this.createToggle(vitals, 'godMode', 'GOD MODE', false, (v) => this.controller.toggleGodMode(v));
    this.createToggle(vitals, 'infinite', 'INFINITE RESOURCES', false, (v) => this.controller.toggleInfiniteResources(v));
    this.playerVitals = document.createElement('div');
    Object.assign(this.playerVitals.style, {
      marginTop: '4px',
      padding: '5px 6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
    });
    vitals.appendChild(this.playerVitals);

    const teleport = this.createSection(host, 'TELEPORT');
    const targetRow = this.createRow(teleport, 'Checkpoint');
    const select = document.createElement('select');
    Object.assign(select.style, {
      flex: '1',
      minWidth: '140px',
      background: 'rgba(0,0,0,0.45)',
      border: `1px solid ${OGUI.borderDim}`,
      color: OGUI.textWhite,
      fontFamily: 'inherit',
      fontSize: '10px',
      padding: '2px',
    });
    for (const target of this.controller.getTeleportTargets()) {
      const option = document.createElement('option');
      option.value = target.id;
      option.textContent = target.label;
      select.appendChild(option);
    }
    select.addEventListener('change', () => {
      this.controller.teleportToTarget(select.value);
    }, { signal: this.abortController.signal });
    targetRow.appendChild(select);
    this.createActionButton(targetRow, 'GO', () => this.controller.teleportToTarget(select.value), 'good');

    const crosshairRow = this.createRow(teleport, 'Crosshair');
    this.createActionButton(crosshairRow, 'TELEPORT TO CROSSHAIR HIT', () => this.controller.teleportToCrosshair(), 'good');

    const coordRow = this.createRow(teleport, 'Manual XYZ');
    this.createNumberInput(coordRow, 'x', 0);
    this.createNumberInput(coordRow, 'y', 1);
    this.createNumberInput(coordRow, 'z', 0);
    this.createActionButton(coordRow, 'GO', () => {
      const x = Number(this.coordInputs.get('x')?.value ?? 0);
      const y = Number(this.coordInputs.get('y')?.value ?? 1);
      const z = Number(this.coordInputs.get('z')?.value ?? 0);
      this.controller.teleportTo({ x, y, z });
    }, 'good');

    // ─── SESSION ────────────────────────────────────────────────────────────
    const session = this.createSection(host, 'SESSION');
    const restartRow = this.createRow(session, 'Restart');
    this.createActionButton(restartRow, 'RESTART SESSION', () => {
      const result = this.controller.restartSession();
      if (!result.ok) {
        this.notify?.(`Restart blocked: ${result.reason}`);
        return;
      }
      window.location.reload();
    }, 'danger');
    const hint = document.createElement('div');
    Object.assign(hint.style, {
      marginTop: '4px',
      padding: '4px 6px',
      fontSize: '9px',
      color: OGUI.textDim,
      fontStyle: 'italic',
    });
    hint.textContent = 'Tears the engine down and reloads the page so the bootloader re-initializes everything from scratch. Use after a crash or a stuck session.';
    session.appendChild(hint);
  }

  // ─── Tab C ────────────────────────────────────────────────────────────────

  private buildSimulationTab(): void {
    const host = this.tabBodies.get('simulation');
    if (!host) return;

    const timing = this.createSection(host, 'SIMULATION TIME');
    const presetRow = this.createRow(timing, 'Time scale');
    for (const preset of TIME_SCALE_PRESETS) {
      const button = this.createSmallButton(preset.label, () => this.controller.setTimeScale(preset.scale));
      if (preset.scale === 1) Object.assign(button.style, { borderColor: OGUI.textHead, color: OGUI.textWhite });
      this.timeScaleButtons.set(preset.scale, button);
      presetRow.appendChild(button);
    }
    const stepRow = this.createRow(timing, 'Frame step');
    this.createActionButton(stepRow, 'STEP 1 FRAME', () => this.controller.stepFrame(1), 'good');
    this.createActionButton(stepRow, 'STEP 10 FRAMES', () => this.controller.stepFrame(10));
    this.simulationStatus = document.createElement('div');
    Object.assign(this.simulationStatus.style, {
      marginTop: '4px',
      padding: '5px 6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
    });
    timing.appendChild(this.simulationStatus);

    const environment = this.createSection(host, 'ENVIRONMENT');
    this.createSlider(environment, 'sunAzimuth', 'Sun azimuth', 0, 360, 1, this.controller.simulation.sunAzimuth,
      (v) => this.controller.setSunAngles(v, this.controller.simulation.sunElevation));
    this.createSlider(environment, 'sunElevation', 'Sun elevation', -90, 90, 1, this.controller.simulation.sunElevation,
      (v) => this.controller.setSunAngles(this.controller.simulation.sunAzimuth, v));
    // The three sliders below drive the active world as a unit rather than the
    // engine's global lights. Aurelia creates its own ambient/hemisphere/sun
    // and its own FogExp2, so the old per-light setters changed values that
    // nothing in the rendered scene was using. Darkness and visibility are also
    // the units a designer actually wants: "how dark" and "how far can I see",
    // with the latter preventing map-wide enemy sniping.
    this.createSlider(environment, 'worldDarkness', 'Darkness', 0, 1, 0.01, 0,
      (v) => this.controller.setWorldEnvironment(v, this.controller.getWorldVisibilityMeters()));
    this.createSlider(environment, 'worldVisibility', 'Visibility (m)', 10, 400, 5, 120,
      (v) => this.controller.setWorldEnvironment(this.controller.getWorldDarkness(), v));
    this.createSlider(environment, 'sunIntensity', 'Sun intensity', 0, 5, 0.05, this.controller.simulation.sunIntensity,
      (v) => this.controller.setSunIntensity(v));
    this.createSlider(environment, 'ambient', 'Ambient light', 0, 5, 0.05, this.controller.simulation.ambientIntensity,
      (v) => this.controller.setAmbientIntensity(v));
    this.createSlider(environment, 'fog', 'Fog density (engine)', 0, 1, 0.005, this.controller.simulation.fogDensity,
      (v) => this.controller.setFogDensity(v));

    // ─── The developer box: time of day & weather ────────────────────────────
    // Writes through the single atmosphere owner, so the dome and the world
    // lighting follow the same number — and the change survives the next frame,
    // because the world-lighting tandem reads that owner LIVE.
    const atmosphere = this.createSection(host, 'ATMOSPHERE (developer box)');
    const timeRow = this.createRow(atmosphere, 'Time of day');
    this.createSlider(atmosphere, 'atmosphereTime', 'Time of day', 0, 1, 0.01, this.controller.getAtmosphereState().timeOfDay,
      (v) => this.controller.setAtmosphereTimeOfDay(v));
    const weatherPresetRow = this.createRow(atmosphere, 'Weather preset');
    for (const preset of ['clear_day', 'clear_night', 'overcast_mist', 'storm_front', 'lunar_eclipse'] as const) {
      this.createActionButton(weatherPresetRow, preset.toUpperCase().replace('_', ' '), () => {
        this.controller.setAtmosphereWeather(preset);
        this.refresh();
      }, 'default');
    }
    const atmosphereHint = document.createElement('div');
    atmosphereHint.textContent =
      'Time 0 = midnight, 0.5 = noon. The slider drives the sun, ambient, hemisphere, moon and stars together. '
      + 'Weather presets replace the whole sky in one click.';
    Object.assign(atmosphereHint.style, { fontSize: '9px', color: OGUI.textDim, lineHeight: '1.4', padding: '2px 0' });
    atmosphere.appendChild(atmosphereHint);
  }

  // ─── Tab B ────────────────────────────────────────────────────────────────

  private buildSpawnTab(): void {
    const host = this.tabBodies.get('spawn');
    if (!host) return;

    const spawner = this.createSection(host, 'ENEMY SPAWNER');

    // ── Mob roster (every variant the engine knows) ────────────────────────
    const variantRow = this.createRow(spawner, 'Mob');
    const variantSelect = document.createElement('select');
    Object.assign(variantSelect.style, {
      flex: '1',
      background: 'rgba(0,0,0,0.45)',
      border: `1px solid ${OGUI.borderDim}`,
      color: OGUI.textWhite,
      fontFamily: 'inherit',
      fontSize: '10px',
      padding: '2px',
    });
    for (const id of ALL_MODEL_KEYS) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = id;
      if (id === this.controller.spawn.variantId || id === this.controller.spawn.modelKeyOverride) option.selected = true;
      variantSelect.appendChild(option);
    }
    // Indicator: full variant stats vs model-only fallback.
    const modelTypeHint = document.createElement('span');
    Object.assign(modelTypeHint.style, {
      marginLeft: '8px',
      fontSize: '9px',
      color: OGUI.textDim,
    });
    const updateModelHint = (): void => {
      const key = variantSelect.value;
      const isVariant = ENEMY_VARIANT_IDS.includes(key as EnemyVariantId);
      modelTypeHint.textContent = isVariant ? '— variant (full stats)' : '— model only (fallback stats)';
      modelTypeHint.style.color = isVariant ? OGUI.textSec : OGUI.warn;
    };
    variantSelect.addEventListener('change', () => {
      const key = variantSelect.value;
      const isVariant = ENEMY_VARIANT_IDS.includes(key as EnemyVariantId);
      if (isVariant) {
        this.controller.spawn.variantId = key as EnemyVariantId;
        this.controller.setModelKeyOverride(null);
      } else {
        this.controller.setModelKeyOverride(key);
      }
      updateModelHint();
      this.refreshVariantStats();
    }, { signal: this.abortController.signal });
    variantRow.appendChild(variantSelect);
    variantRow.appendChild(modelTypeHint);
    updateModelHint();

    // Enemy type (ground melee vs flying ranged).
    const typeRow = this.createRow(spawner, 'Type');
    const typeSelect = document.createElement('select');
    Object.assign(typeSelect.style, {
      flex: '1',
      background: 'rgba(0,0,0,0.45)',
      border: `1px solid ${OGUI.borderDim}`,
      color: OGUI.textWhite,
      fontFamily: 'inherit',
      fontSize: '10px',
      padding: '2px',
    });
    for (const label of ['default', 'flyingMask'] as const) {
      const option = document.createElement('option');
      option.value = label;
      option.textContent = label === 'default' ? 'Ground (melee)' : 'Flying (ranged)';
      if (label === this.controller.spawn.enemyType) option.selected = true;
      typeSelect.appendChild(option);
    }
    typeSelect.addEventListener('change', () => {
      this.controller.setEnemyType(typeSelect.value as 'default' | 'flyingMask');
    }, { signal: this.abortController.signal });
    typeRow.appendChild(typeSelect);

    // ── Variant authored stats ─────────────────────────────────────────────
    const variantStats = this.createSection(spawner, 'VARIANT STATS');
    const variantStatsEl = document.createElement('div');
    Object.assign(variantStatsEl.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
      fontFamily: "'Courier New', monospace",
    });
    variantStats.appendChild(variantStatsEl);
    this.refreshVariantStats = (): void => {
      const selectedKey = this.controller.spawn.modelKeyOverride ?? this.controller.spawn.variantId;
      const isVariant = ENEMY_VARIANT_IDS.includes(selectedKey as EnemyVariantId);
      const def = isVariant
        ? this.controller.getVariantDef(selectedKey as EnemyVariantId)
        : this.controller.getVariantDef('decay-husk');
      const modelLine = isVariant
        ? `model       ${def.authoredModel ?? '(procedural box)'}`
        : `model       ${selectedKey} (override; stats from decay-husk)`;
      variantStatsEl.textContent = [
        `key         ${selectedKey}`,
        `health      ${def.maxHealth}`,
        `moveSpeed   ${def.moveSpeed}`,
        `meleeDmg    ${def.meleeDamage ?? 0}`,
        `rangedDmg   ${def.rangedDamage ?? 0}`,
        `scale       ${def.scale.x}x`,
        `geometry    ${def.geometry.width}x${def.geometry.height}x${def.geometry.depth}`,
        modelLine,
      ].join('\n');
    };
    this.refreshVariantStats();

    // ── Spawn parameters ──────────────────────────────────────────────────
    this.createSlider(spawner, 'spawnCount', 'Count', 1, 100, 1, this.controller.spawn.count,
      (v) => { this.controller.spawn.count = Math.round(v); });
    this.createSlider(spawner, 'spawnRadius', 'Radius (m)', 1, 120, 1, this.controller.spawn.radius,
      (v) => { this.controller.spawn.radius = Math.round(v); });
    this.createSlider(spawner, 'spawnLevel', 'Level', 1, 50, 1, this.controller.spawn.level,
      (v) => { this.controller.spawn.level = Math.round(v); });

    const spawnAtCrosshair = this.createRow(spawner, 'At crosshair');
    const crosshairToggle = document.createElement('button');
    crosshairToggle.type = 'button';
    crosshairToggle.textContent = '[ ] SPAWN AT CROSSHAIR';
    Object.assign(crosshairToggle.style, {
      padding: '3px 9px',
      border: `1px solid ${OGUI.borderDim}`,
      background: 'rgba(0,0,0,0.3)',
      color: OGUI.textSec,
      fontFamily: 'inherit',
      fontSize: '10px',
      cursor: 'pointer',
    });
    let spawnAtCrosshairOn = false;
    crosshairToggle.addEventListener('click', (event) => {
      event.preventDefault();
      spawnAtCrosshairOn = !spawnAtCrosshairOn;
      crosshairToggle.textContent = spawnAtCrosshairOn ? '[x] SPAWN AT CROSSHAIR' : '[ ] SPAWN AT CROSSHAIR';
      Object.assign(crosshairToggle.style, {
        border: `1px solid ${spawnAtCrosshairOn ? OGUI.toggleOn : OGUI.borderDim}`,
        background: spawnAtCrosshairOn ? 'rgba(112,168,112,0.16)' : 'rgba(0,0,0,0.3)',
        color: spawnAtCrosshairOn ? OGUI.toggleOn : OGUI.textSec,
      });
    }, { signal: this.abortController.signal });
    spawnAtCrosshair.appendChild(crosshairToggle);

    const actionRow = this.createRow(spawner, '');
    this.createActionButton(actionRow, 'SPAWN AROUND PLAYER', () => {
      if (spawnAtCrosshairOn) {
        this.controller.spawnAtCrosshair();
      } else {
        this.controller.spawnEnemies();
      }
    }, 'good');

    // ── Last spawn result ─────────────────────────────────────────────────
    const lastSpawn = this.createSection(spawner, 'LAST SPAWN');
    const lastSpawnEl = document.createElement('div');
    Object.assign(lastSpawnEl.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
    });
    lastSpawn.appendChild(lastSpawnEl);
    const refreshLastSpawn = (): void => {
      const r = this.controller.spawn.lastSpawnResult;
      lastSpawnEl.textContent = r
        ? `spawned ${r.spawned}/${r.count} ${r.modelKeyOverride ?? r.variantId} (${r.enemyType})`
        : '(none yet)';
    };
    refreshLastSpawn();
    this.controller.onStateChange(refreshLastSpawn);

    // ── Mass controls ─────────────────────────────────────────────────────
    const massRow = this.createRow(spawner, 'Mass controls');
    this.createActionButton(massRow, 'KILL ALL', () => this.controller.killAllEnemies());
    this.createActionButton(massRow, 'DESPAWN ALL', () => this.controller.despawnAllEnemies(), 'danger');
    this.createActionButton(massRow, 'CLEAR DROPPED ITEMS', () => this.controller.clearDroppedItemsAndProjectiles());

    const monitor = this.createSection(host, 'LIVE ENTITY MONITOR');
    this.entityMonitor = document.createElement('div');
    Object.assign(this.entityMonitor.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
    });
    monitor.appendChild(this.entityMonitor);
  }

  // ─── Abilities tab ────────────────────────────────────────────────────────

  private buildAbilitiesTab(): void {
    const host = this.tabBodies.get('abilities');
    if (!host) return;

    const gas = this.createSection(host, 'GAS ABILITY SYSTEM');

    // ── Live debug state ─────────────────────────────────────────────────
    const stateEl = document.createElement('div');
    Object.assign(stateEl.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
      fontFamily: "'Courier New', monospace",
      marginBottom: '8px',
    });
    gas.appendChild(stateEl);
    const refreshState = (): void => {
      const s = this.controller.getAbilityDebugState();
      if (!s) {
        stateEl.textContent = '(ability system not available)';
        return;
      }
      const m = (s as { metrics?: Record<string, unknown> }).metrics ?? {};
      stateEl.textContent = [
        `status   ${s.status}`,
        `active   ${s.active}`,
        `cooldowns   ${m.cooldownCount ?? '—'}`,
        `projectiles ${m.projectileCount ?? '—'}`,
        `aoe zones   ${m.aoeZoneCount ?? '—'}`,
        `summons     ${m.summonCasterCount ?? '—'}`,
        `multiplayer ${m.multiplayerAttached ?? '—'}`,
      ].join('\n');
    };
    refreshState();
    this.controller.onStateChange(refreshState);

    // ── Diagnostics ──────────────────────────────────────────────────────
    const diagEl = document.createElement('div');
    Object.assign(diagEl.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
      fontFamily: "'Courier New', monospace",
      marginBottom: '8px',
    });
    gas.appendChild(diagEl);
    const refreshDiag = (): void => {
      const d = this.controller.getAbilityDiagnostics();
      if (!d) {
        diagEl.textContent = '(diagnostics not available)';
        return;
      }
      diagEl.textContent = [
        `cooldown count   ${d.cooldownCount ?? '—'}`,
        `group cooldown  ${d.groupCooldownCount ?? '—'}`,
        `projectiles     ${d.projectileCount ?? '—'}`,
        `aoe zones       ${d.aoeZoneCount ?? '—'}`,
        `summon casters  ${d.summonCasterCount ?? '—'}`,
        `multiplayer     ${d.multiplayerAttached ?? '—'}`,
      ].join('\n');
    };
    refreshDiag();
    this.controller.onStateChange(refreshDiag);

    // ── Test cast ────────────────────────────────────────────────────────
    const cast = this.createSection(host, 'TEST CAST (from player, ignores cost)');
    const abilityIds = ['ability_fireball', 'ability_frost_nova', 'ability_shield_dash', 'ability_evasive_roll'];
    for (const id of abilityIds) {
      this.createActionButton(cast, id.replace('ability_', '').replace(/_/g, ' ').toUpperCase(), () => {
        this.controller.castTestAbility(id);
      });
    }

    // ── Cooldown control ─────────────────────────────────────────────────
    const cd = this.createSection(host, 'COOLDOWN CONTROL');
    this.createActionButton(cd, 'RESET ALL COOLDOWNS', () => this.controller.resetAbilityCooldowns(), 'warn');
  }

  // ─── Stress test tab ──────────────────────────────────────────────────────

  private buildStressTab(): void {
    const host = this.tabBodies.get('stress');
    if (!host) return;

    const batch = this.createSection(host, 'BATCH SPAWN (zero-allocation path)');
    this.createSlider(batch, 'stressCount', 'Enemies', 1, 20000, 100, this.controller.spawn.stressCount,
      (v) => { this.controller.spawn.stressCount = Math.round(v); });
    this.createSlider(batch, 'stressSpacing', 'Spacing (m)', 0.5, 40, 0.5, this.controller.spawn.stressSpacing,
      (v) => { this.controller.spawn.stressSpacing = v; });

    const presetRow = this.createRow(batch, 'Presets');
    for (const n of [100, 1000, 5000, 10000]) {
      this.createActionButton(presetRow, String(n), () => {
        this.controller.spawn.stressCount = n;
        this.controller.spawnStressWave();
        this.refresh();
      });
    }
    const spawnRow = this.createRow(batch, '');
    this.createActionButton(spawnRow, '▶ SPAWN WAVE', () => this.controller.spawnStressWave(), 'good');
    this.createActionButton(spawnRow, 'CLEAR ALL', () => this.controller.despawnAllEnemies(), 'danger');

    // The blob spawn is cheap; the per-enemy scene-graph backfill (Three.js
    // group + 4 components + Rapier body) is what made a 500-enemy wave feel
    // like a hang. HEADLESS measures the simulation only, and HYDRATE VISUALS
    // backfills the meshes afterwards in bounded slices.
    this.createToggle(
      batch, 'stressHeadless', 'HEADLESS (sim only, no meshes)', false,
      (v) => { this.controller.spawn.stressHeadless = v; },
    );
    const hydrateRow = this.createRow(batch, '');
    this.createActionButton(hydrateRow, 'HYDRATE VISUALS', () => {
      this.controller.hydrateStressVisuals();
      this.refresh();
    });
    this.stressHydrateHint = document.createElement('div');
    Object.assign(this.stressHydrateHint.style, {
      marginTop: '2px',
      color: OGUI.textDim,
      fontSize: '9px',
      lineHeight: '1.35',
    });
    this.stressHydrateHint.textContent =
      'Enemies spawn at full fidelity (mesh + collider each). Turn HEADLESS on to measure '
      + 'the simulation alone, then HYDRATE VISUALS to add meshes in slices without freezing '
      + 'the page.\n'
      + 'Practical ceiling: ~1000 fully-meshed enemies stays playable (~55 FPS). Beyond that '
      + 'the GPU draw-call count, not the simulation, becomes the limit — the tab will stop '
      + 'responding. Use HEADLESS above 1000 to keep simulating.';
    batch.appendChild(this.stressHydrateHint);

    this.stressStatus = document.createElement('div');
    Object.assign(this.stressStatus.style, {
      marginTop: '4px',
      padding: '5px 6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
    });
    batch.appendChild(this.stressStatus);

    const behaviour = this.createSection(host, 'SIMULATION BEHAVIOUR');
    const dormancyRow = this.createRow(behaviour, 'Spatial dormancy');
    this.createActionButton(dormancyRow, 'TOGGLE', () => this.controller.toggleSpatialDormancy());
    const bobRow = this.createRow(behaviour, 'Idle-bob anim');
    this.createActionButton(bobRow, 'ON', () => this.controller.setIdleBob(true));
    this.createActionButton(bobRow, 'OFF', () => this.controller.setIdleBob(false));

    const cheats = this.createSection(host, 'PLAYER CHEATS FOR TESTING');
    this.createToggle(cheats, 'stressGod', 'GOD MODE', false, (v) => this.controller.toggleGodMode(v));
    this.createToggle(cheats, 'stressNoclip', 'NOCLIP', false, (v) => this.controller.toggleNoclip(v));
  }

  // ─── Vendor tab ───────────────────────────────────────────────────────────

  private buildVendorTab(): void {
    const host = this.tabBodies.get('vendor');
    if (!host) return;

    const gold = this.createSection(host, 'GOLD');
    const goldRow = this.createRow(gold, 'Adjust');
    for (const n of [100, 1000, 10000]) {
      this.createActionButton(goldRow, `+${n}`, () => this.controller.grantGold(n), 'good');
    }
    for (const n of [100, 1000]) {
      this.createActionButton(goldRow, `-${n}`, () => this.controller.grantGold(-n));
    }

    const vendors = this.createSection(host, 'TRADERS');
    this.vendorList = document.createElement('div');
    Object.assign(this.vendorList.style, {
      padding: '4px 0',
      fontSize: '10px',
      color: OGUI.textSec,
    });
    vendors.appendChild(this.vendorList);
    this.refreshVendorList();

    // ── Frontier job (Milestone 2) ──────────────────────────────────────
    // Placed in the vendor tab because that tab is already the "Aurelia world"
    // tab: both the job and the economy are frontier-specific and are dead
    // outside the mode. Every button below goes through the SAME safe-zone and
    // cooldown rules the player faces, so nothing here is a bypass.
    const job = this.createSection(host, 'FRONTIER JOB');
    const jobRow = this.createRow(job, 'Oath');
    this.createActionButton(jobRow, 'HUNTER', () => this.controller.setFrontierJob('hunter'), 'good');
    this.createActionButton(jobRow, 'THIEF', () => this.controller.setFrontierJob('thief'), 'warn');
    const jobRow2 = this.createRow(job, 'Cloak');
    this.createActionButton(jobRow2, 'REMOVE', () => this.controller.clearFrontierJob());
    this.createActionButton(jobRow2, 'WHERE AM I?', () => this.controller.reportSafeZone());
    const jobHint = document.createElement('div');
    jobHint.textContent =
      'Oaths and cloak removal are legal only inside Willowmere or Crownspire. '
      + 'Removing the cloak starts a 5 minute lockout. While State.InCombat is '
      + 'active (15 s after any damage) the settlement rim pushes you back.';
    jobHint.style.cssText = 'font-size:9px;color:#444;line-height:1.5;padding:2px 0;';
    job.appendChild(jobHint);
  }

  // ─── Smith tab (+1..+12) ──────────────────────────────────────────────────

  /**
   * The test lever for the Silkroad-style reinforcement loop.
   *
   * Two distinct paths on purpose:
   *
   *  - `ROLL FOR REAL` goes through `smithEquippedWeapon()` with no force
   *    level, so the safe-zone gate, the gold, the elixires, the band chance
   *    and every failure branch all apply. That is the path that proves the
   *    wiring works.
   *  - `FORCE +N` bypasses only the roll and the cost. Corruption and the
   *    rollback-to-+3 branches stay reachable through CORRUPT, which routes a
   *    real `corrupted` outcome through the same `applyOutcome` the failure
   *    path uses — an admin-only parallel implementation would prove nothing
   *    about the shipped one.
   */
  private buildAlchemyTab(): void {
    const host = this.tabBodies.get('alchemy');
    if (!host) return;

    const held = this.createSection(host, 'HELD WEAPON');
    this.alchemyStatus = document.createElement('div');
    Object.assign(this.alchemyStatus.style, {
      padding: '6px',
      background: 'rgba(0,0,0,0.4)',
      color: OGUI.textSec,
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
    });
    held.appendChild(this.alchemyStatus);

    const real = this.createSection(host, 'REAL SMITHING');
    const realRow = this.createRow(real, 'Roll +1');
    this.createActionButton(realRow, '▶ ATTEMPT +1', () => this.controller.smithHeldWeapon(), 'good');
    const fundRow = this.createRow(real, 'Fund it');
    this.createActionButton(fundRow, '+10k GOLD', () => this.controller.grantGold(10000), 'good');
    this.createActionButton(fundRow, '+20 ELIXIRS', () => this.controller.grantElixirs(20), 'good');
    this.createActionButton(fundRow, 'FUND ALL', () => this.controller.fundSmith(), 'good');
    const realHint = document.createElement('div');
    realHint.textContent =
      'ATTEMPT +1 costs the real band price and rolls the real chance: +1..+3 never fails, '
      + '+4..+6 drops to +3 on failure, +7..+9 may corrupt, +10..+12 always corrupts. '
      + 'Only legal at a smith in Willowmere or Crownspire.';
    realHint.style.cssText = 'font-size:9px;color:#444;line-height:1.5;padding:2px 0;';
    real.appendChild(realHint);

    const forced = this.createSection(host, 'FORCE LEVEL (admin)');
    const forceRow = this.createRow(forced, 'Set +N');
    for (let level = 0; level <= 12; level++) {
      this.createActionButton(forceRow, level === 0 ? '+0' : `+${level}`, () => {
        this.controller.forceEnhancement(level);
        this.refresh();
      }, 'default');
    }
    const forceRow2 = this.createRow(forced, 'Step');
    this.createActionButton(forceRow2, '-1', () => {
      this.controller.forceEnhancement(this.controller.alchemy.level - 1);
      this.refresh();
    });
    this.createActionButton(forceRow2, '+1', () => {
      this.controller.forceEnhancement(this.controller.alchemy.level + 1);
      this.refresh();
    }, 'good');

    const hazard = this.createSection(host, 'CORRUPTION PATH');
    const hazardRow = this.createRow(hazard, 'Branded relic');
    this.createActionButton(hazardRow, '☠ CORRUPT WEAPON', () => {
      this.controller.corruptHeldWeapon();
      this.refresh();
    }, 'danger');
    const hazardHint = document.createElement('div');
    hazardHint.textContent =
      'Corruption keeps the achieved plus level, halves max durability permanently, '
      + 'soulbinds the item and blocks every future roll. Normally only reachable '
      + 'through a failed +7..+12 roll, which is a 15% band.';
    hazardHint.style.cssText = 'font-size:9px;color:#444;line-height:1.5;padding:2px 0;';
    hazard.appendChild(hazardHint);
  }

  private refreshAlchemyStatus(): void {
    if (!this.alchemyStatus) return;
    const state = this.controller.getAlchemyState();
    if (!state.available) {
      this.alchemyStatus.textContent =
        'Smith unavailable — the frontier alchemy system is not active. Start Aurelia Frontier.';
      return;
    }
    if (!state.instanceId) {
      this.alchemyStatus.textContent = 'Hold a weapon to smith it.';
      return;
    }
    const tag = state.level > 0 ? `+${state.level}` : '+0';
    const glowLabel = state.glowTier === 0 ? 'none' : `tier ${state.glowTier}`;
    this.alchemyStatus.textContent = [
      `${state.itemDefId ?? '?'}  ${tag}${state.isCorrupted ? '  [CORRUPTED]' : ''}`,
      `instance  ${state.instanceId}`,
      `damage    ${state.damage}`,
      `fire rate ${state.fireRate} /s`,
      `durability ${state.maxDurability}`,
      `glow      ${glowLabel}`,
      `gold ${state.gold}   elixirs ${state.elixirs}`,
      `rolls ${state.successes}/${state.attempts}   corruptions ${state.corruptions}`,
    ].join('\n');
  }

  private refreshVendorList(): void {
    if (!this.vendorList) return;
    const vendors = this.controller.getVendors();
    this.vendorList.textContent = '';
    if (vendors.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'Aurelia economy is not active. Start Aurelia Frontier to enable traders.';
      empty.style.color = OGUI.textDim;
      this.vendorList.appendChild(empty);
      return;
    }
    for (const vendor of vendors) {
      const row = this.createRow(this.vendorList, vendor.name);
      const coords = document.createElement('span');
      coords.textContent = `(${vendor.x}, ${vendor.z})  gold: ${vendor.gold < 0 ? '?' : vendor.gold}`;
      coords.style.color = OGUI.textDim;
      row.appendChild(coords);
      this.createActionButton(row, 'VISIT', () => this.controller.visitVendor(vendor.id), 'good');
    }
  }

  // ─── Tab D ────────────────────────────────────────────────────────────────

  private buildRenderTab(): void {    const host = this.tabBodies.get('render');
    if (!host) return;

    const draw = this.createSection(host, 'DEBUG DRAW');
    const rowA = this.createRow(draw, '');
    this.createToggle(rowA, 'wireframe', 'WIREFRAME', false, (v) => this.controller.toggleWireframe(v));
    this.createToggle(rowA, 'collision', 'COLLISION / HITBOX', false, (v) => this.controller.toggleCollisionDebug(v));
    // The player's own capsule, tracked every frame. Kept separate from the
    // world collision overlay so the camera relationship is readable.
    this.createToggle(rowA, 'playerHitbox', 'PLAYER HITBOX', false, (v) => this.controller.togglePlayerHitboxDebug(v));
    const rowB = this.createRow(draw, '');
    this.createToggle(rowB, 'navmesh', 'NAVMESH', false, (v) => this.controller.toggleNavMeshDebug(v));
    this.createToggle(rowB, 'spatialGrid', 'SPATIAL GRID', false, (v) => this.controller.toggleSpatialGridDebug(v));
    const rowC = this.createRow(draw, '');
    this.createToggle(rowC, 'lightGizmos', 'LIGHT GIZMOS', false, (v) => this.controller.toggleLightGizmos(v));
    this.createToggle(rowC, 'cameraFrustum', 'CAMERA FRUSTUM', false, (v) => this.controller.toggleCameraFrustum(v));
    const navRow = this.createRow(draw, 'NavMesh');
    this.createActionButton(navRow, 'REBUILD NAVMESH', () => this.controller.rebuildNavMesh(), 'good');
  }

  // ─── Tab F: graphics effects ──────────────────────────────────────────────

  private buildGraphicsTab(): void {
    const host = this.tabBodies.get('graphics');
    if (!host) return;

    // ── Look ──
    const look = this.createSection(host, 'COMPOSITE LOOK');
    const lookRow = this.createRow(look, 'Look');
    this.graphicsLookButtons = new Map<string, HTMLButtonElement>();
    for (const value of ['raw', 'ps1', 'crunchy', 'modern', 'ps2'] as const) {
      const button = this.createSmallButton(value.toUpperCase(), () => {
        this.controller.setGraphicsLook(value);
        this.refreshGraphicsLookButtons();
      });
      this.graphicsLookButtons.set(value, button);
      lookRow.appendChild(button);
    }
    this.refreshGraphicsLookButtons();

    // ── Master switches ──
    const switches = this.createSection(host, 'MASTER SWITCHES');
    const swRowA = this.createRow(switches, '');
    this.createToggle(swRowA, 'postProcessing', 'POST-PROCESSING', this.controller.graphics.postProcessing, (v) => this.controller.togglePostProcessing(v));
    this.createToggle(swRowA, 'fog', 'FOG', this.controller.graphics.fog, (v) => this.controller.toggleFog(v));
    this.createToggle(swRowA, 'lighting', 'LIGHTING', this.controller.graphics.lighting, (v) => this.controller.toggleLighting(v));
    const swRowB = this.createRow(switches, '');
    this.createToggle(swRowB, 'cameraEffects', 'CAMERA EFFECTS', this.controller.graphics.cameraEffects, (v) => this.controller.toggleCameraEffects(v));
    this.createToggle(swRowB, 'pipeline', 'RENDER PIPELINE', this.controller.graphics.pipeline, (v) => this.controller.togglePipeline(v));
    this.createToggle(swRowB, 'ssao', 'SSAO', this.controller.graphics.ssao, (v) => this.controller.toggleSSAO(v));

    // ── PS1 pipeline effects ──
    const fx = this.createSection(host, 'PIPELINE EFFECTS');
    this.createSlider(fx, 'filmGrain', 'Film grain', 0, 1, 0.05, this.controller.graphics.filmGrain,
      (v) => this.controller.setFilmGrainIntensity(v));
    this.createSlider(fx, 'vignette', 'Vignette', 0, 1, 0.05, this.controller.graphics.vignette,
      (v) => this.controller.setVignetteIntensity(v));
    this.createSlider(fx, 'pipelineFog', 'Pipeline fog', 0, 1, 0.05, this.controller.graphics.pipelineFog,
      (v) => this.controller.setPipelineFogIntensity(v));
    this.createSlider(fx, 'pipelineDithering', 'Dithering', 0, 1, 0.05, this.controller.graphics.pipelineDithering,
      (v) => this.controller.setPipelineDithering(v));
    this.createSlider(fx, 'pipelineColorBits', 'Colour bits', 1, 8, 1, this.controller.graphics.pipelineColorBits,
      (v) => this.controller.setPipelineColorBits(v));

    // ── Crunchy look ──
    const crunchy = this.createSection(host, 'CRUNCHY LOOK');
    this.createSlider(crunchy, 'crunchyPixelSize', 'Pixel size', 1, 10, 1, this.controller.graphics.crunchyPixelSize,
      (v) => this.controller.setCrunchyPixelSize(v));
    this.createSlider(crunchy, 'crunchyColorBits', 'Colour bits', 1, 8, 1, this.controller.graphics.crunchyColorBits,
      (v) => this.controller.setCrunchyColorBits(v));
    this.createSlider(crunchy, 'crunchyDitherStrength', 'Dither strength', 0, 0.5, 0.05, this.controller.graphics.crunchyDitherStrength,
      (v) => this.controller.setCrunchyDitherStrength(v));

    // ── Adaptive quality ──
    const adaptive = this.createSection(host, 'ADAPTIVE QUALITY');
    const adRow = this.createRow(adaptive, '');
    this.createToggle(adRow, 'adaptiveQuality', 'ADAPTIVE QUALITY', this.controller.graphics.adaptiveQuality,
      (v) => this.controller.toggleAdaptiveQuality(v));
    this.createSlider(adaptive, 'manualResolutionScale', 'Manual scale', 0.1, 1, 0.05,
      this.controller.graphics.manualResolutionScale ?? 1,
      (v) => this.controller.setManualResolutionScale(v));

    // ── SSAO ──
    const ssao = this.createSection(host, 'SSAO (SCREEN-SPACE AMBIENT OCCLUSION)');
    const ssaoRow = this.createRow(ssao, '');
    this.createToggle(ssaoRow, 'ssaoEnabled', 'SSAO', this.controller.graphics.ssao,
      (v) => this.controller.toggleSSAO(v));
    this.createSlider(ssao, 'ssaoRadius', 'Radius', 0.1, 2, 0.1, this.controller.graphics.ssaoRadius,
      (v) => this.controller.setSSAORadius(v));
    this.createSlider(ssao, 'ssaoStrength', 'Strength', 0, 2, 0.1, this.controller.graphics.ssaoStrength,
      (v) => this.controller.setSSAOStrength(v));
    this.createSlider(ssao, 'ssaoBias', 'Bias', 0, 0.1, 0.005, this.controller.graphics.ssaoBias,
      (v) => this.controller.setSSAOBias(v));
    this.createSlider(ssao, 'ssaoSamples', 'Samples', 4, 64, 4, this.controller.graphics.ssaoSamples,
      (v) => this.controller.setSSAOSamples(v));
    this.createSlider(ssao, 'ssaoBlurPasses', 'Blur passes', 0, 6, 1, this.controller.graphics.ssaoBlurPasses,
      (v) => this.controller.setSSAOBlurPasses(v));

    // ── Depth of Field ──
    const dof = this.createSection(host, 'DEPTH OF FIELD');
    this.createToggle(dof, 'dofEnabled', 'DEPTH OF FIELD', this.controller.graphics.depthOfField,
      (v) => this.controller.toggleDepthOfField(v));
    this.createSlider(dof, 'dofFocusDistance', 'Focus distance', 1, 200, 1, this.controller.graphics.dofFocusDistance,
      (v) => this.controller.setDOFFocusDistance(v));
    this.createSlider(dof, 'dofAperture', 'Aperture', 0.5, 22, 0.1, this.controller.graphics.dofAperture,
      (v) => this.controller.setDOFAperture(v));
    this.createSlider(dof, 'dofFocalLength', 'Focal length (mm)', 18, 200, 1, this.controller.graphics.dofFocalLength,
      (v) => this.controller.setDOFFocalLength(v));
    this.createSlider(dof, 'dofMaxBlurRadius', 'Max blur radius', 1, 32, 1, this.controller.graphics.dofMaxBlurRadius,
      (v) => this.controller.setDOFMaxBlurRadius(v));
    this.createSlider(dof, 'dofBlurPasses', 'Blur passes', 1, 6, 1, this.controller.graphics.dofBlurPasses,
      (v) => this.controller.setDOFBlurPasses(v));

    // ── Post-processing / Bloom / Tone mapping ──
    const pp = this.createSection(host, 'POST-PROCESSING / BLOOM / TONE MAPPING');
    this.createToggle(pp, 'postProcessEnabled', 'POST-PROCESSING', this.controller.graphics.postProcess,
      (v) => this.controller.togglePostProcess(v));
    this.createToggle(pp, 'bloomEnabled', 'BLOOM', this.controller.graphics.bloom,
      (v) => this.controller.toggleBloom(v));
    this.createSlider(pp, 'bloomThreshold', 'Bloom threshold', 0, 2, 0.05, this.controller.graphics.bloomThreshold,
      (v) => this.controller.setBloomThreshold(v));
    this.createSlider(pp, 'bloomIntensity', 'Bloom intensity', 0, 4, 0.05, this.controller.graphics.bloomIntensity,
      (v) => this.controller.setBloomIntensity(v));
    this.createSlider(pp, 'exposure', 'Exposure', 0.1, 4, 0.05, this.controller.graphics.exposure,
      (v) => this.controller.setExposure(v));
    this.createSlider(pp, 'saturation', 'Saturation', 0, 2, 0.05, this.controller.graphics.saturation,
      (v) => this.controller.setSaturation(v));
    this.createSlider(pp, 'contrast', 'Contrast', 0, 2, 0.05, this.controller.graphics.contrast,
      (v) => this.controller.setContrast(v));
    this.createSlider(pp, 'postProcessVignette', 'Vignette', 0, 1, 0.05, this.controller.graphics.postProcessVignette,
      (v) => this.controller.setPostProcessVignette(v));

    // ── Volumetric Fog ──
    const vf = this.createSection(host, 'VOLUMETRIC FOG');
    this.createToggle(vf, 'volumetricFogEnabled', 'VOLUMETRIC FOG', this.controller.graphics.volumetricFog,
      (v) => this.controller.toggleVolumetricFog(v));
    this.createSlider(vf, 'volumetricFogDensity', 'Density', 0, 1, 0.005, this.controller.graphics.volumetricFogDensity,
      (v) => this.controller.setVolumetricFogDensity(v));
    this.createSlider(vf, 'volumetricFogHeightScale', 'Height scale', 1, 200, 1, this.controller.graphics.volumetricFogHeightScale,
      (v) => this.controller.setVolumetricFogHeightScale(v));
    this.createSlider(vf, 'volumetricFogDistanceScale', 'Distance scale', 1, 500, 1, this.controller.graphics.volumetricFogDistanceScale,
      (v) => this.controller.setVolumetricFogDistanceScale(v));

    // ── Cascaded Shadows ──
    const cs = this.createSection(host, 'CASCADED SHADOWS');
    this.createToggle(cs, 'cascadedShadowsEnabled', 'CASCADED SHADOWS', this.controller.graphics.cascadedShadows,
      (v) => this.controller.toggleCascadedShadows(v));

    // ── Screen Space Weather ──
    const weather = this.createSection(host, 'SCREEN-SPACE WEATHER');
    this.createToggle(weather, 'screenSpaceWeatherEnabled', 'SCREEN-SPACE WEATHER', this.controller.graphics.screenSpaceWeather,
      (v) => this.controller.toggleScreenSpaceWeather(v));
    const weatherRow = this.createRow(weather, 'Weather type');
    for (const type of ['rain', 'snow', 'ash', 'clear'] as const) {
      this.createSmallButton(type.toUpperCase(), () => this.controller.setWeatherType(type));
    }
    this.createSlider(weather, 'weatherIntensity', 'Intensity', 0, 2, 0.05, this.controller.graphics.weatherIntensity,
      (v) => this.controller.setWeatherIntensity(v));
  }

  private refreshGraphicsLookButtons(): void {
    const current = this.controller.graphics.look;
    for (const [value, button] of this.graphicsLookButtons) {
      const active = value === current;
      button.style.background = active ? 'rgba(180,180,180,0.14)' : 'rgba(0,0,0,0.4)';
      button.style.color = active ? OGUI.textWhite : OGUI.textSec;
    }
  }

  // ─── Tab E ────────────────────────────────────────────────────────────────

  // ─── Tab G: object spawner ─────────────────────────────────────────────────

  private buildObjectsTab(): void {
    const host = this.tabBodies.get('objects');
    if (!host) return;

    const items = this.controller.getAvailableSpawnableItems();

    // ── Go first: the 316-item picker below pushes everything under it out of
    // the viewport, so the action button and its two settings live ABOVE the
    // list, not after it. An operator who cannot see the button concludes the
    // feature does not exist.
    const go = this.createSection(host, 'SPAWN');
    const currentRow = this.createRow(go, 'Selected');
    const currentLabel = document.createElement('span');
    currentLabel.style.cssText = 'color:#fff;font-size:10px;';
    currentRow.appendChild(currentLabel);
    const spawnBtn = this.createSmallButton('SPAWN OBJECTS', () => this.controller.spawnObject());
    Object.assign(spawnBtn.style, {
      color: '#8f8',
      border: `1px solid ${OGUI.borderDim}`,
      padding: '4px 12px',
      fontWeight: 'bold',
      marginLeft: 'auto',
    });
    currentRow.appendChild(spawnBtn);
    const logHint = document.createElement('div');
    logHint.textContent = 'Spawned items are interactable pickups — walk up and press E to collect.';
    logHint.style.cssText = 'font-size:9px;color:#444;line-height:1.5;padding:2px 0;';
    go.appendChild(logHint);

    // ── Count ──
    const cnt = this.createSection(host, 'COUNT');
    const cntRow = this.createRow(cnt, 'How many');
    this.createSlider(cntRow, 'objectSpawnCount', '', 1, 50, 1, this.controller.objectSpawn.count,
      (v) => this.controller.setObjectSpawnCount(v));

    // ── Mode ──
    const mode = this.createSection(host, 'WHERE');
    const modeRow = this.createRow(mode, 'Spawn at');
    this.createToggle(modeRow, 'crosshair', 'CROSSHAIR', this.controller.objectSpawn.spawnAtCrosshair,
      (v) => this.controller.setObjectSpawnAtCrosshair(v));
    const modeHint = document.createElement('div');
    modeHint.textContent = 'Off: around your feet. On: where your crosshair points.';
    modeHint.style.cssText = 'font-size:9px;color:#444;line-height:1.5;padding:2px 0;';
    mode.appendChild(modeHint);

    // ── Item selector ──
    const pick = this.createSection(host, 'WHAT TO SPAWN');
    const pickRow = this.createRow(pick, 'Item');
    this.objectButtons = new Map<string, HTMLButtonElement>();
    const selectedLabel = (id: string): string => {
      const found = items.find((i) => i.id === id);
      return found ? found.label : '(none)';
    };
    currentLabel.textContent = selectedLabel(this.controller.objectSpawn.itemId);
    for (const item of items) {
      const btn = this.createSmallButton(item.label, () => {
        this.controller.setObjectSpawnItem(item.id);
        currentLabel.textContent = selectedLabel(item.id);
        this.refreshObjectButtons();
      });
      Object.assign(btn.style, {
        border: `1px solid ${OGUI.borderDim}`,
        color: OGUI.textSec,
        marginRight: '4px',
        marginBottom: '4px',
      });
      pickRow.appendChild(btn);
      // Keyed by the button just created — reading pickRow.lastElementChild in
      // a second loop would map every id onto the final button.
      this.objectButtons.set(item.id, btn);
    }
    this.refreshObjectButtons();
  }

  private refreshObjectButtons(): void {
    const current = this.controller.objectSpawn.itemId;
    for (const [id, button] of this.objectButtons) {
      const active = id === current;
      button.style.background = active ? 'rgba(180,180,180,0.14)' : 'rgba(0,0,0,0.4)';
      button.style.color = active ? OGUI.textWhite : OGUI.textSec;
    }
  }

  private buildConsoleTab(): void {
    const host = this.tabBodies.get('console');
    if (!host) return;

    const quick = this.createSection(host, 'QUICK ACTIONS');
    const quickRow = this.createRow(quick, '');
    this.controller.quickActions.forEach((command, index) => {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = command;
      input.title = 'Click to edit, Enter to run';
      Object.assign(input.style, {
        width: '84px',
        background: 'rgba(0,0,0,0.45)',
        border: `1px solid ${OGUI.borderDim}`,
        color: OGUI.textWhite,
        fontFamily: 'inherit',
        fontSize: '10px',
        padding: '2px 4px',
      });
      input.addEventListener('change', () => {
        this.controller.setQuickAction(index, input.value.trim());
      }, { signal: this.abortController.signal });
      input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          this.controller.runQuickAction(index);
        }
      }, { signal: this.abortController.signal });
      this.quickActionInputs.push(input);
      quickRow.appendChild(input);
    });
    const runRow = this.createRow(quick, '');
    this.controller.quickActions.forEach((_command, index) => {
      this.createActionButton(runRow, `#${index + 1}`, () => this.controller.runQuickAction(index));
    });

    const outputSection = this.createSection(host, 'LOG');
    const filterRow = this.createRow(outputSection, 'Filter');
    (['info', 'warn', 'error', 'debug'] as const).forEach((severity) => {
      this.createToggle(filterRow, `filter:${severity}`, severity.toUpperCase(), true, (v) => {
        this.controller.setConsoleFilter(severity, v);
        this.refreshConsoleOutput();
      });
    });

    this.consoleOutput = document.createElement('div');
    Object.assign(this.consoleOutput.style, {
      height: '160px',
      overflowY: 'auto',
      background: 'rgba(0,0,0,0.55)',
      border: `1px solid ${OGUI.borderDim}`,
      padding: '4px 6px',
      fontSize: '10px',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    });
    outputSection.appendChild(this.consoleOutput);

    this.suggestionList = document.createElement('div');
    Object.assign(this.suggestionList.style, {
      marginTop: '3px',
      color: OGUI.textDim,
      fontSize: '9px',
      minHeight: '12px',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
    outputSection.appendChild(this.suggestionList);

    const inputRow = this.createRow(outputSection, '');
    const prompt = document.createElement('span');
    prompt.textContent = '>';
    Object.assign(prompt.style, { color: OGUI.toggleOn, fontWeight: 'bold' });
    inputRow.appendChild(prompt);

    this.consoleInput = document.createElement('input');
    this.consoleInput.type = 'text';
    this.consoleInput.autocomplete = 'off';
    this.consoleInput.spellcheck = false;
    this.consoleInput.placeholder = 'type a command, ↑↓ for history, Tab to complete';
    Object.assign(this.consoleInput.style, {
      flex: '1',
      background: 'transparent',
      border: 'none',
      outline: 'none',
      color: OGUI.toggleOn,
      fontFamily: 'inherit',
      fontSize: '10px',
    });
    inputRow.appendChild(this.consoleInput);
  }

  private renderSuggestions(suggestions: string[], highlightIndex: number): void {
    if (suggestions.length === 0) {
      this.suggestionList.textContent = '';
      return;
    }
    const visible = suggestions.slice(0, 8);
    this.suggestionList.textContent = visible
      .map((name, index) => (index === highlightIndex ? `[${name}]` : name))
      .join('  ');
  }

  private refreshConsoleOutput(): void {
    if (this.disposed || !this.consoleOutput) return;
    const lines = this.controller.getFilteredConsoleLines();
    // Render only the tail: a full 300-line rewrite on every keystroke is
    // the single easiest way to make this panel feel slow.
    const tail = lines.slice(-120);
    this.consoleOutput.textContent = tail.map((entry) => entry.text).join('\n');
    this.consoleOutput.scrollTop = this.consoleOutput.scrollHeight;
  }

  // ─── Refresh ──────────────────────────────────────────────────────────────

  refresh(): void {
    if (this.disposed) return;

    for (const tab of ADMIN_TAB_IDS) {
      const section = this.tabBodies.get(tab);
      if (section) section.style.display = tab === this.controller.activeTab ? 'block' : 'none';
      const button = this.tabBar.querySelector<HTMLButtonElement>(`[data-admin-tab-button="${tab}"]`);
      if (button) {
        const active = tab === this.controller.activeTab;
        button.style.background = active ? 'rgba(180,180,180,0.14)' : 'rgba(0,0,0,0.4)';
        button.style.color = active ? OGUI.textWhite : OGUI.textSec;
      }
    }

    this.refreshPlayerVitals();
    this.refreshSimulationStatus();
    this.refreshEntityMonitor();
    this.refreshStressStatus();
    this.refreshVendorList();
    this.refreshAlchemyStatus();
    this.refreshGraphicsLookButtons();
    this.refreshStatusLine();
  }

  private refreshStressStatus(): void {
    if (!this.stressStatus) return;
    const stats = this.controller.getStressStats();
    if (stats.spawned === 0) {
      this.stressStatus.textContent = 'No wave spawned yet. Pick a count and press SPAWN WAVE.';
    } else {
      const rate = stats.ms > 0 ? Math.round((stats.spawned / stats.ms) * 1000) : stats.spawned;
      const pending = this.controller.spawn.stressPendingVisuals.length;
      this.stressStatus.textContent =
        `last wave: ${stats.spawned} enemies in ${stats.ms.toFixed(1)}ms (${rate}/s)\n`
        + `active now: ${stats.active}`
        + (pending > 0 ? `\npending visuals: ${pending} — press HYDRATE VISUALS` : '');
    }
  }

  private refreshPlayerVitals(): void {
    if (!this.playerVitals) return;
    const vitals = this.controller.getPlayerVitals();
    this.playerVitals.textContent = '';
    if (!vitals.registered) {
      this.playerVitals.textContent = 'Player health component not registered yet.';
      this.playerVitals.style.color = OGUI.textDim;
      return;
    }
    const hpColor = vitals.hp < 30 ? OGUI.hpLow : vitals.hp < 60 ? OGUI.hpMid : OGUI.hpFull;
    this.playerVitals.style.color = OGUI.textSec;
    const label = document.createElement('span');
    label.textContent = 'HP  ';
    const value = document.createElement('span');
    value.textContent = `${vitals.hp} / ${vitals.maxHp}`;
    value.style.color = hpColor;
    this.playerVitals.appendChild(label);
    this.playerVitals.appendChild(value);
    if (this.controller.player.godMode) {
      const badge = document.createElement('span');
      badge.textContent = '   GOD MODE ACTIVE';
      badge.style.color = OGUI.toggleOn;
      this.playerVitals.appendChild(badge);
    }
  }

  private refreshSimulationStatus(): void {
    if (!this.simulationStatus) return;
    const sim = this.controller.simulation;
    this.simulationStatus.textContent =
      `state=${sim.paused ? 'PAUSED' : 'RUNNING'}  scale=${sim.timeScale}x  queued steps=${sim.stepQueue}`;
    for (const [scale, button] of this.timeScaleButtons) {
      const active = Math.abs(scale - sim.timeScale) < 1e-6;
      button.style.borderColor = active ? OGUI.textWhite : OGUI.borderDim;
      button.style.color = active ? OGUI.textWhite : OGUI.textPri;
      button.style.background = active ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.3)';
    }
  }

  private refreshEntityMonitor(): void {
    if (!this.entityMonitor) return;
    const stats = this.controller.getEntityMonitorStats();
    const variants = Object.entries(stats.byVariant)
      .map(([id, count]) => `${id}=${count}`)
      .join('  ') || '(none)';
    const cells = Object.entries(stats.bySpatialCell)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([cell, count]) => `${cell}→${count}`)
      .join('  ') || '(none)';
    this.entityMonitor.textContent = [
      `total entities   ${stats.totalEntities}`,
      `enemies active   ${stats.activeEnemies}`,
      `enemies reduced  ${stats.reducedEnemies}`,
      `enemies dormant  ${stats.dormantEnemies}`,
      `by archetype     ${variants}`,
      `occupied cells   ${cells}`,
    ].join('\n');
  }

  private refreshStatusLine(): void {
    if (!this.statusLine) return;
    const last = this.controller.getLog().slice(-1)[0];
    this.statusLine.textContent = last ? `[${last.severity.toUpperCase()}] ${last.text}` : 'ready';
  }
}
