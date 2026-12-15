import { gameBus } from '@engine/1-kernel/core/public-api';
import { getEngineMode, isEngineInEditorMode } from '@engine/4-runtime/runtime/foundation/Engine';
import type { EditorMode } from '@engine/1-kernel/core/public-api';
import { EditorController } from '@engine/4-runtime/editor/EditorController';
import { EditorEventRouter } from '@engine/4-runtime/editor/EditorEventRouter';
import { applyStudioTheme, editorToast } from '@engine/4-runtime/editor/EditorStudioTheme';

/**
 * EditorTopbarUI - Unreal Engine-style top navigation
 *
 * Layout mirrors Unreal Engine's main editor frame:
 *
 *   Row 1 (Menu Bar):   File / Edit / View / Tools / Build / Help  — traditional dropdown menus
 *   Row 2 (Tool Tabs):  Project name + World name/dirty + tabs: Create / Content / Blueprints / Cinematics / ...
 *   Row 3 (Icon Toolbar): viewport mode icons, Play / Pause / Stop, Platforms dropdown, Settings
 *   Left vertical strip: tool icons (Select, Translate, Rotate, Scale)
 *
 * All callbacks injected via options; deterministic teardown on destroy().
 */

interface TopbarOptions {
  // ── Row 1: Menu bar ──────────────────────────────────────────
  onNewWorld?: () => void;
  onSaveWorld?: () => void;
  onSaveAsWorld?: () => void;
  onLoadWorld?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onTogglePanels?: () => void;
  onOpenGridSettings?: () => void;
  onOpenAdminPanel?: () => void;
  onCycleGraphicsPreset?: () => void;
  onBuildWorld?: () => void;
  onExport?: () => void;
  onImport?: () => void;
  onNewLevel?: () => void;

  // ── Row 3: Simulation controls ───────────────────────────────
  onPlay?: () => void;
  onPause?: () => void;
  onStop?: () => void;
  onSingleStep?: () => void;

  // ── Gizmo / snap ─────────────────────────────────────────────
  onSetGizmoMode?: (mode: 'translate' | 'rotate' | 'scale') => void;
  onToggleGizmoOrientation?: () => void;
  onSetGridSnap?: (value: number) => void;
  onToggleSnap?: () => void;

  // ── Mode readback (for active-state indicators) ──────────────
  getEditorMode?: () => EditorMode | null;
  isSimulationPlaying?: () => boolean;
  isSimulationPaused?: () => boolean;

  // ── Metrics ──────────────────────────────────────────────────
  getFps?: () => number;
  getVramMb?: () => number;

  // ── Project name (shown in row 2) ────────────────────────────
  projectName?: string;

  // ── World state ──────────────────────────────────────────────
  /** Current world / level name shown next to project name. */
  getWorldName?: () => string;
  /** Whether the world has unsaved changes (dirty indicator). */
  isWorldDirty?: () => boolean;
  /** Mark world as clean (called after save). */
  markWorldClean?: () => void;
}

const STYLE_ID = 'editor-topbar-style';

/** Helper: create a styled button. */
function tbButton(
  label: string,
  onClick: () => void,
  opts: { active?: boolean; danger?: boolean; title?: string; iconOnly?: boolean } = {},
): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (opts.title) b.title = opts.title;
  b.dataset.active = String(!!opts.active);
  if (opts.danger) b.dataset.danger = 'true';
  if (opts.iconOnly) b.style.width = '32px';
  b.style.cssText = [
    opts.iconOnly ? 'width:32px' : 'height:28px',
    opts.iconOnly ? 'padding:0' : 'padding:0 12px',
    'border:1px solid var(--suite-border)',
    'background:var(--suite-bg-2)',
    'color:var(--suite-fg-0)',
    'font-size:11px',
    'letter-spacing:0.03em',
    'cursor:pointer',
    'border-radius:var(--suite-radius)',
    'display:inline-flex',
    'align-items:center',
    'justify-content:center',
    'gap:6px',
    'user-select:none',
    '-webkit-tap-highlight-color:transparent',
  ].join(';');
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

function tbMenuButton(
  label: string,
  items: Array<{ label: string; onClick: () => void; danger?: boolean }>,
): HTMLDivElement {
  const host = document.createElement('div');
  host.style.cssText = 'position:relative;display:inline-block;';

  const button = tbButton(label, () => {
    const open = host.classList.toggle('open');
    menu.style.display = open ? 'block' : 'none';
    // The outside-click listener exists only while the menu is open. Registered
    // permanently at build time it pinned this host/menu DOM on `window` for
    // the page's lifetime — six menus per topbar build, never removed by
    // `destroy()` (which only knows its own root, not these closures).
    if (open) {
      window.addEventListener('mousedown', closeOnClickOutside, true);
    } else {
      window.removeEventListener('mousedown', closeOnClickOutside, true);
    }
  }, { title: `${label} menu` });

  const menu = document.createElement('div');
  menu.style.cssText = [
    'position:absolute',
    'top:100%',
    'left:0',
    'z-index:1301',
    'min-width:170px',
    'border:1px solid var(--studio-border)',
    'background:var(--studio-surface)',
    'color:var(--studio-text)',
    'box-shadow:var(--studio-shadow)',
    'border-radius:var(--studio-radius)',
    'margin-top:4px',
    'display:none',
  ].join(';');
  menu.dataset.uiInteractive = 'true';
  menu.dataset.pointerBarrier = 'true';

  for (const item of items) {
    const mi = document.createElement('button');
    mi.type = 'button';
    mi.textContent = item.label;
    if (item.danger) mi.dataset.danger = 'true';
    mi.style.cssText = [
      'width:100%',
      'text-align:left',
      'padding:6px 10px',
      'border:0',
      'background:transparent',
      'color:var(--studio-text)',
      'font-size:11px',
      'cursor:pointer',
      'border-bottom:1px solid var(--studio-border)',
    ].join(';');
    mi.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      host.classList.remove('open');
      menu.style.display = 'none';
      window.removeEventListener('mousedown', closeOnClickOutside, true);
      item.onClick();
    });
    mi.addEventListener('mouseenter', () => { mi.style.background = 'var(--studio-foldout-hover)'; });
    mi.addEventListener('mouseleave', () => { mi.style.background = 'transparent'; });
    menu.appendChild(mi);
  }

  // A function declaration, not a const arrow: the button handler above closes
  // over it, and hoisting keeps that legal without a TDZ dependency on order.
  // Self-removing: after an outside click the menu is closed, so the listener
  // has no further job until the menu is reopened (the toggle re-adds it). A
  // topbar destroyed while its menu stood open leaves at most one listener
  // behind, and the first mousedown anywhere retires it via the isConnected
  // guard instead of pinning a detached tree forever.
  function closeOnClickOutside(e: MouseEvent): void {
    if (!host.isConnected || !host.contains(e.target as Node)) {
      host.classList.remove('open');
      menu.style.display = 'none';
      window.removeEventListener('mousedown', closeOnClickOutside, true);
    }
  }

  host.append(button, menu);
  return host;
}

function tbPill(label: string, value: string): HTMLDivElement {
  const host = document.createElement('div');
  host.style.cssText = [
    'display:inline-flex',
    'align-items:center',
    'gap:6px',
    'height:26px',
    'padding:0 10px',
    'border:1px solid var(--studio-border)',
    'background:var(--studio-surface-input)',
    'color:var(--studio-text)',
    'font-size:10px',
    'font-variant-numeric:tabular-nums',
    'border-radius:var(--suite-radius)',
    'white-space:nowrap',
  ].join(';');
  const cap = document.createElement('span');
  cap.textContent = label;
  cap.style.cssText = 'font-size:9px;color:var(--studio-text-dim);letter-spacing:0.05em;text-transform:uppercase;';
  const val = document.createElement('span');
  val.textContent = value;
  val.style.cssText = 'font-size:11px;color:var(--studio-text);font-weight:600;';
  host.append(cap, val);
  return host;
}

export class EditorTopbarUI {
  private readonly root: HTMLDivElement;
  private readonly row1: HTMLDivElement; // menu bar
  private readonly row2: HTMLDivElement; // tool tabs
  private readonly row3: HTMLDivElement; // icon toolbar
  private readonly playButton: HTMLButtonElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly stepButton: HTMLButtonElement;
  private readonly gizmoModeButtons: Map<'translate' | 'rotate' | 'scale', HTMLButtonElement> = new Map();
  private readonly fpsPill: HTMLDivElement;
  private readonly vramPill: HTMLDivElement;
  private readonly options: Required<TopbarOptions>;
  private destroyed = false;
  private metricsRaf: number | null = null;
  private _lastMetricsTick = 0;
  private static readonly METRICS_INTERVAL_MS = 250;
  /** World name label element in row 2. */
  private worldNameEl: HTMLSpanElement;
  /** Dirty state badge next to world name. */
  private dirtyBadge: HTMLSpanElement;
  private worldDirty = false;

  constructor(options: TopbarOptions = {}) {
    this.options = {
      onNewWorld: options.onNewWorld ?? (() => {}),
      onSaveWorld: options.onSaveWorld ?? (() => {}),
      onSaveAsWorld: options.onSaveAsWorld ?? (() => {}),
      onLoadWorld: options.onLoadWorld ?? (() => {}),
      onUndo: options.onUndo ?? (() => {}),
      onRedo: options.onRedo ?? (() => {}),
      onDuplicate: options.onDuplicate ?? (() => {}),
      onDelete: options.onDelete ?? (() => {}),
      onTogglePanels: options.onTogglePanels ?? (() => {}),
      onOpenGridSettings: options.onOpenGridSettings ?? (() => {}),
      onOpenAdminPanel: options.onOpenAdminPanel ?? (() => {}),
      onCycleGraphicsPreset: options.onCycleGraphicsPreset ?? (() => {}),
      onBuildWorld: options.onBuildWorld ?? (() => {}),
      onExport: options.onExport ?? (() => {}),
      onImport: options.onImport ?? (() => {}),
      onNewLevel: options.onNewLevel ?? (() => {}),
      onPlay: options.onPlay ?? (() => {}),
      onPause: options.onPause ?? (() => {}),
      onStop: options.onStop ?? (() => {}),
      onSingleStep: options.onSingleStep ?? (() => {}),
      onSetGizmoMode: options.onSetGizmoMode ?? (() => {}),
      onToggleGizmoOrientation: options.onToggleGizmoOrientation ?? (() => {}),
      onSetGridSnap: options.onSetGridSnap ?? (() => {}),
      onToggleSnap: options.onToggleSnap ?? (() => {}),
      getEditorMode: options.getEditorMode ?? (() => null),
      isSimulationPlaying: options.isSimulationPlaying ?? (() => false),
      isSimulationPaused: options.isSimulationPaused ?? (() => false),
      getFps: options.getFps ?? (() => 0),
      getVramMb: options.getVramMb ?? (() => 0),
      projectName: options.projectName ?? 'Untitled',
      getWorldName: options.getWorldName ?? (() => 'Untitled World'),
      isWorldDirty: options.isWorldDirty ?? (() => false),
      markWorldClean: options.markWorldClean ?? (() => {}),
    };

    ensureStyle();

    this.root = document.createElement('div');
    this.root.className = 'editor-topbar';
    this.root.dataset.uiInteractive = 'true';
    this.root.dataset.pointerBarrier = 'true';
    this.root.addEventListener('pointerdown', (e) => e.stopPropagation(), true);
    this.root.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'right:0',
      'z-index:1300',
      'display:flex',
      'flex-direction:column',
      'background:var(--studio-surface-elev)',
      'border-bottom:1px solid var(--studio-border)',
      'color:var(--studio-text)',
      'box-sizing:border-box',
    ].join(';');

    // ── ROW 1: Menu bar (File / Edit / View / Tools / Build / Help) ──
    this.row1 = document.createElement('div');
    this.row1.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:0',
      'height:26px',
      'padding:0 14px',
      'flex:0 0 auto',
      'border-bottom:1px solid var(--studio-border)',
      'background:var(--studio-surface-elev)',
    ].join(';');

    const fileMenu = tbMenuButton('File', [
      { label: 'New World', onClick: () => this.options.onNewWorld() },
      { label: 'Save World', onClick: () => this.options.onSaveWorld() },
      { label: 'Save World As…', onClick: () => this.options.onSaveAsWorld() },
      { label: 'Load World', onClick: () => this.options.onLoadWorld() },
    ]);
    const editMenu = tbMenuButton('Edit', [
      { label: 'Undo', onClick: () => this.options.onUndo() },
      { label: 'Redo', onClick: () => this.options.onRedo() },
      { label: 'Duplicate', onClick: () => this.options.onDuplicate() },
      { label: 'Delete', onClick: () => this.options.onDelete(), danger: true },
    ]);
    const viewMenu = tbMenuButton('View', [
      { label: 'Toggle Panels', onClick: () => this.options.onTogglePanels() },
      { label: 'Grid Settings…', onClick: () => this.options.onOpenGridSettings() },
    ]);
    const toolsMenu = tbMenuButton('Tools', [
      { label: 'Admin Panel', onClick: () => this.options.onOpenAdminPanel() },
      { label: 'Graphics Preset', onClick: () => this.options.onCycleGraphicsPreset() },
    ]);
    const buildMenu = tbMenuButton('Build', [
      { label: 'Build World', onClick: () => this.options.onBuildWorld() },
      { label: 'Export', onClick: () => this.options.onExport() },
      { label: 'Import', onClick: () => this.options.onImport() },
      { label: 'New Level', onClick: () => this.options.onNewLevel() },
    ]);
    const helpMenu = tbMenuButton('Help', []);

    this.row1.append(fileMenu, editMenu, viewMenu, toolsMenu, buildMenu, helpMenu);

    // ── ROW 2: Tool tabs (project name + world state + tabs) ──
    this.row2 = document.createElement('div');
    this.row2.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:8px',
      'height:30px',
      'padding:0 14px',
      'flex:0 0 auto',
      'border-bottom:1px solid var(--studio-border)',
      'background:var(--studio-surface)',
    ].join(';');

    const projectLabel = document.createElement('div');
    projectLabel.textContent = this.options.projectName;
    projectLabel.style.cssText = [
      'font-size:12px',
      'font-weight:600',
      'color:var(--studio-accent)',
      'white-space:nowrap',
      'padding:0 10px',
      'height:28px',
      'display:flex',
      'align-items:center',
      'border:1px solid var(--studio-border)',
      'border-radius:var(--studio-radius)',
      'background:var(--studio-surface-input)',
    ].join(';');

    this.worldNameEl = document.createElement('span');
    this.worldNameEl.textContent = this.options.getWorldName();
    this.worldNameEl.style.cssText = 'color:var(--studio-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:140px;font-size:11px;';

    this.dirtyBadge = document.createElement('span');
    this.dirtyBadge.className = 'studio-badge studio-badge--warning';
    this.dirtyBadge.textContent = '●';
    this.dirtyBadge.style.cssText = 'font-size:8px;display:none;';

    const saveBtn = tbButton('Save', () => {
      this.options.markWorldClean?.();
      this.setWorldDirty(false);
      editorToast.show('World saved', { type: 'success', durationMs: 2000 });
    }, { title: 'Save world (Ctrl+S)' });
    saveBtn.style.cssText = [
      'height:22px',
      'padding:0 8px',
      'font-size:10px',
      'border:1px solid var(--studio-border)',
      'background:var(--studio-surface-elev)',
      'color:var(--studio-text)',
      'border-radius:var(--studio-radius)',
      'cursor:pointer',
    ].join(';');

    const worldStateHost = document.createElement('div');
    worldStateHost.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'height:28px',
      'padding:0 8px',
      'border:1px solid var(--studio-border)',
      'border-radius:var(--studio-radius)',
      'background:var(--studio-surface-input)',
      'flex:0 0 auto',
      'font-size:11px',
    ].join(';');
    worldStateHost.dataset.uiInteractive = 'true';

    const worldIcon = document.createElement('span');
    worldIcon.textContent = '🗺';
    worldIcon.style.cssText = 'font-size:11px;flex-shrink:0;';

    worldStateHost.append(worldIcon, this.worldNameEl, this.dirtyBadge, saveBtn);

    const tabBtn = (label: string, onClick: () => void, active = false): HTMLButtonElement => {
      const b = tbButton(label, onClick, { active });
      b.style.cssText = [
        'height:28px',
        'padding:0 14px',
        'border:1px solid ' + (active ? 'var(--studio-accent)' : 'var(--studio-border)'),
        'background:' + (active ? 'var(--studio-accent-soft)' : 'var(--studio-surface-elev)'),
        'color:' + (active ? '#0b1218' : 'var(--studio-text)'),
        'font-size:11px',
        'font-weight:' + (active ? '600' : '400'),
      ].join(';');
      return b;
    };

    this.row2.append(
      projectLabel,
      worldStateHost,
      tabBtn('Create', () => {}),
      tabBtn('Content', () => {}),
      tabBtn('Blueprints', () => {}),
      tabBtn('Cinematics', () => {}),
    );

    // Spacer to push right-side items
    const spacer2 = document.createElement('div');
    spacer2.style.flex = '1 1 auto';
    this.row2.appendChild(spacer2);

    // ── ROW 3: Icon toolbar (viewport modes, play, platforms, settings) ──
    this.row3 = document.createElement('div');
    this.row3.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:8px',
      'height:42px',
      'padding:0 14px',
      'flex:0 0 auto',
      'background:var(--studio-surface-elev)',
    ].join(';');

    // Viewport mode icons
    const viewportLabel = document.createElement('span');
    viewportLabel.textContent = 'Viewport';
    viewportLabel.style.cssText = 'font-size:10px;color:var(--studio-text-dim);letter-spacing:0.05em;text-transform:uppercase;white-space:nowrap;margin-right:8px;';

    const viewPerspective = tbButton('Persp', () => {}, { iconOnly: true, title: 'Perspective view' });
    const viewLit = tbButton('Lit', () => {}, { iconOnly: true, active: true, title: 'Lit mode' });
    const viewWire = tbButton('Wire', () => {}, { iconOnly: true, title: 'Wireframe mode' });
    const viewShow = tbButton('Show', () => {}, { iconOnly: true, title: 'Show flags' });

    this.row3.append(viewportLabel, viewPerspective, viewLit, viewWire, viewShow);

    const sep3 = document.createElement('div');
    sep3.style.cssText = 'width:1px;background:var(--studio-border);margin:0 8px;flex:0 0 auto;';
    this.row3.appendChild(sep3);

    // Simulation controls
    const simLabel = document.createElement('span');
    simLabel.textContent = 'Simulation';
    simLabel.style.cssText = 'font-size:10px;color:var(--studio-text-dim);letter-spacing:0.05em;text-transform:uppercase;white-space:nowrap;margin-right:8px;';

    this.playButton = tbButton('Play ▶', () => this.options.onPlay(), { title: 'Start simulation (P)' });
    this.pauseButton = tbButton('Pause ⏸', () => this.options.onPause(), { title: 'Pause simulation' });
    this.stopButton = tbButton('Stop ⏹', () => this.options.onStop(), { danger: true, title: 'Stop simulation & restore editor snapshot' });
    this.stepButton = tbButton('Step ›', () => this.options.onSingleStep(), { title: 'Single-step one frame' });

    this.row3.append(simLabel, this.playButton, this.pauseButton, this.stopButton, this.stepButton);

    const sep4 = document.createElement('div');
    sep4.style.cssText = 'width:1px;background:var(--studio-border);margin:0 8px;flex:0 0 auto;';
    this.row3.appendChild(sep4);

    // Gizmo modes
    const gizmoLabel = document.createElement('span');
    gizmoLabel.textContent = 'Gizmo';
    gizmoLabel.style.cssText = 'font-size:10px;color:var(--studio-text-dim);letter-spacing:0.05em;text-transform:uppercase;white-space:nowrap;margin-right:8px;';

    for (const mode of ['translate', 'rotate', 'scale'] as const) {
      const b = tbButton(mode.charAt(0).toUpperCase() + mode.slice(1), () => {
        this.options.onSetGizmoMode?.(mode);
        this.refreshGizmoActive();
      }, { title: `${mode} mode` });
      b.dataset.gizmoMode = mode;
      this.gizmoModeButtons.set(mode, b);
      this.row3.appendChild(b);
    }

    this.row3.appendChild(gizmoLabel);

    const orientBtn = tbButton('World ↻', () => {
      this.options.onToggleGizmoOrientation?.();
      this.refreshGizmoActive();
    }, { title: 'Toggle World / Local coordinate space' });
    this.row3.appendChild(orientBtn);

    const snapBtn = tbButton('Snap ✚', () => {
      this.options.onToggleSnap?.();
      this.refreshSnapActive();
    }, { title: 'Toggle snap-to-grid' });
    this.row3.appendChild(snapBtn);

    // Spacer + metrics + settings on the right
    const spacer3 = document.createElement('div');
    spacer3.style.flex = '1 1 auto';
    this.row3.appendChild(spacer3);

    this.fpsPill = tbPill('FPS', '0');
    this.vramPill = tbPill('VRAM', '0 MB');
    const settingsBtn = tbButton('⚙', () => {}, { iconOnly: true, title: 'Editor Settings' });
    this.row3.append(this.fpsPill, this.vramPill, settingsBtn);

    this.root.append(this.row1, this.row2, this.row3);

    // Initial active-state sync
    this.refreshSimulationControls();
    this.refreshGizmoActive();
    this.refreshWorldState();

    // Metrics loop
    this.startMetricsLoop();
  }

  /** The root DOM element for the topbar. */
  getElement(): HTMLElement {
    return this.root;
  }

  /** Re-read engine state and refresh all active indicators. */
  refresh(): void {
    this.refreshSimulationControls();
    this.refreshGizmoActive();
    this.refreshWorldState();
  }

  private refreshSimulationControls(): void {
    const playing = this.options.isSimulationPlaying();
    const paused = this.options.isSimulationPaused();
    const editor = isEngineInEditorMode();

    this.playButton.disabled = playing || paused || !editor;
    this.pauseButton.disabled = !playing || paused;
    this.stopButton.disabled = !playing && !paused;
    this.stepButton.disabled = !playing || paused || !editor;

    this.playButton.dataset.active = String(playing && !paused);
    this.pauseButton.dataset.active = String(paused);
    this.stopButton.dataset.active = String(!playing && !paused && (playing || paused));
    this.stepButton.dataset.active = String(playing && paused);
  }

  private refreshGizmoActive(): void {
    const mode = this.currentGizmoMode();
    for (const [m, b] of this.gizmoModeButtons) {
      b.dataset.active = String(m === mode);
    }
  }

  private currentGizmoMode(): 'translate' | 'rotate' | 'scale' {
    for (const [m, b] of this.gizmoModeButtons) {
      if (b.dataset.active === 'true') return m;
    }
    return 'translate';
  }

  private refreshSnapActive(): void {
    // Snap state owned by gizmo system / editor state; updated via refresh() caller.
  }

  /** Build the world name + dirty indicator row-2 widget. */
  private buildWorldState(): HTMLDivElement {
    const host = document.createElement('div');
    host.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'height:28px',
      'padding:0 8px',
      'border:1px solid var(--studio-border)',
      'border-radius:var(--studio-radius)',
      'background:var(--studio-surface-input)',
      'flex:0 0 auto',
      'font-size:11px',
    ].join(';');
    host.dataset.uiInteractive = 'true';

    const worldIcon = document.createElement('span');
    worldIcon.textContent = '🗺';
    worldIcon.style.cssText = 'font-size:11px;flex-shrink:0;';

    const saveBtn = tbButton('Save', () => {
      this.options.markWorldClean?.();
      this.setWorldDirty(false);
      editorToast.show('World saved', { type: 'success', durationMs: 2000 });
    }, { title: 'Save world (Ctrl+S)' });
    saveBtn.style.cssText = [
      'height:22px',
      'padding:0 8px',
      'font-size:10px',
      'border:1px solid var(--studio-border)',
      'background:var(--studio-surface-elev)',
      'color:var(--studio-text)',
      'border-radius:var(--studio-radius)',
      'cursor:pointer',
    ].join(';');

    host.append(worldIcon, this.worldNameEl, this.dirtyBadge, saveBtn);
    return host;
  }

  /** Mark the world as dirty (unsaved changes). */
  setWorldDirty(dirty: boolean): void {
    if (this.worldDirty === dirty) return;
    this.worldDirty = dirty;
    this.dirtyBadge.style.display = dirty ? '' : 'none';
    this.worldNameEl.textContent = this.options.getWorldName() + (dirty ? ' *' : '');
    document.title = this.options.projectName + ' — ' + this.options.getWorldName() + (dirty ? ' *' : '');
  }

  /** Refresh world name and dirty state from options. */
  refreshWorldState(): void {
    this.worldNameEl.textContent = this.options.getWorldName() + (this.worldDirty ? ' *' : '');
    this.dirtyBadge.style.display = this.worldDirty ? '' : 'none';
    document.title = this.options.projectName + ' — ' + this.options.getWorldName() + (this.worldDirty ? ' *' : '');
  }

  private startMetricsLoop(): void {
    const tick = (): void => {
      if (this.destroyed) return;
      const now = performance.now();
      if (now - this._lastMetricsTick >= EditorTopbarUI.METRICS_INTERVAL_MS) {
        this._lastMetricsTick = now;
        const fpsEl = this.fpsPill.querySelector('span:last-child');
        if (fpsEl) fpsEl.textContent = Math.round(this.options.getFps()).toString() + ' FPS';
        const vramEl = this.vramPill.querySelector('span:last-child');
        if (vramEl) vramEl.textContent = Math.round(this.options.getVramMb()).toString() + ' MB';
      }
      this.metricsRaf = requestAnimationFrame(tick);
    };
    this.metricsRaf = requestAnimationFrame(tick);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.metricsRaf !== null) {
      cancelAnimationFrame(this.metricsRaf);
      this.metricsRaf = null;
    }
    this.root.remove();
  }
}

function ensureStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.engine-studio-theme .editor-topbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1300;
  display: flex;
  flex-direction: column;
  background: var(--studio-surface-elev);
  border-bottom: 1px solid var(--studio-border);
  color: var(--studio-text);
  box-sizing: border-box;
}
.engine-studio-theme .editor-topbar button {
  font-family: inherit;
}
.engine-studio-theme .editor-topbar button[data-active="true"] {
  background: var(--studio-accent-soft);
  border-color: var(--studio-accent);
  color: #0b1218;
}
.engine-studio-theme .editor-topbar button[data-active="true"]::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 1px;
  background: var(--studio-accent);
}
.engine-studio-theme .editor-topbar button[data-danger="true"] {
  color: #ff8a80;
}
.engine-studio-theme .editor-topbar button[data-danger="true"][data-active="true"] {
  color: #ffab91;
  border-color: #ff7066;
}
.engine-studio-theme .editor-topbar button:hover:not([disabled]) {
  border-color: var(--studio-border-focus);
  background: var(--studio-surface-raised);
}
.engine-studio-theme .editor-topbar button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
`;
  document.head.appendChild(style);
}
