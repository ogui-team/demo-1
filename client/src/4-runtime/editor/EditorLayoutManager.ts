import { EditorDockLayout } from '@engine/4-runtime/ui/docking/EditorDockLayout';

/**
 * EditorLayoutManager - Dockable 4-Pane Studio Layout
 *
 * Establishes a clean, responsive 4-pane workspace:
 *
 *   Left   Pane : Scene Hierarchy & Entity Tree (search, expand/collapse all)
 *   Center Pane : 3D Viewport Canvas + overlay gizmo controls
 *   Right  Pane : Entity Component Inspector & Property Editor
 *   Bottom Pane : Asset / Spawn Catalog, Output Log Console, Profiler tabs
 *
 * Owns the EditorDockLayout (which in turn owns DockManager) and exposes
 * slot accessors so editor panels (HierarchyPanel, InspectorPanel, etc.)
 * can mount their content into the correct pane.
 *
 * Supports collapsible sidebars and persists panel visibility state in
 * localStorage so the layout survives refreshes.
 *
 * Keyboard shortcuts (when focus is not in an input):
 *   Ctrl+1 / Ctrl+2 / Ctrl+3 : toggle hierarchy / inspector / bottom panel
 *   Ctrl+0                   : toggle all side panels
 *
 * All panels mount via `setPanel(slot, title, content)`; the layout itself
 * never constructs editor panels — that's the caller's job, keeping this
 * module a pure layout shell.
 */

type PanelVisibility = Record<string, boolean>;

const STORAGE_KEY = 'editor.layout.panelVisibility.v1';

interface LayoutOptions {
  /** Initial sidebar width in px. */
  leftWidth?: number;
  /** Initial right sidebar width in px. */
  rightWidth?: number;
  /** Initial bottom pane height in px. */
  bottomHeight?: number;
  /** Optional callback when any panel visibility changes. */
  onVisibilityChange?: () => void;
}

function loadPanelVisibility(): PanelVisibility {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: PanelVisibility = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'boolean') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function savePanelVisibility(visibility: PanelVisibility): void {
  try {
    if (typeof window === 'undefined' || window.localStorage == null) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(visibility));
  } catch {
    // Ignore persistence failures in restricted contexts.
  }
}

export class EditorLayoutManager {
  private readonly dock: EditorDockLayout;
  private readonly visibility: PanelVisibility;
  private readonly collapsed = new Set<string>();
  private destroyed = false;
  private readonly onVisibilityChange?: () => void;
  private readonly keyDownHandler: (e: KeyboardEvent) => void;

  constructor(options: LayoutOptions = {}) {
    this.dock = new EditorDockLayout();
    this.visibility = loadPanelVisibility();
    this.onVisibilityChange = options.onVisibilityChange;

    // Default visibility: all panels visible.
    this.setVisibility('hierarchy', this.visibility.hierarchy ?? true);
    this.setVisibility('inspector', this.visibility.inspector ?? true);
    this.setVisibility('bottom', this.visibility.bottom ?? true);

    // Keyboard shortcuts for panel toggling (when not typing in an input).
    this.keyDownHandler = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const key = e.key;
      if (key === '1') { e.preventDefault(); this.toggleVisibility('hierarchy'); }
      else if (key === '2') { e.preventDefault(); this.toggleVisibility('inspector'); }
      else if (key === '3') { e.preventDefault(); this.toggleVisibility('bottom'); }
      else if (key === '0') { e.preventDefault(); this.toggleAllSidePanels(); }
    };
    window.addEventListener('keydown', this.keyDownHandler, true);
  }

  /** The underlying dock layout. */
  getDock(): EditorDockLayout {
    return this.dock;
  }

  /** Mount content into a dock slot. Replaces any existing panel in that slot. */
  setPanel(slot: 'left' | 'right' | 'bottom', title: string, content: HTMLElement): void {
    this.dock.setPanel(slot, title, content);
  }

  /** Set the topbar content (EditorTopbarUI element). */
  setTopbar(content: HTMLElement): void {
    this.dock.setTopbar(content);
  }

  /** Mount the viewport canvas into the center slot. */
  mountViewport(canvas: HTMLElement): void {
    const centerSlot = this.dock.getSlot('center');
    centerSlot.replaceChildren(canvas);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
  }

  /** Get the viewport layer element (behind panels, for canvas reparenting). */
  getViewportLayer(): HTMLElement {
    return this.dock.getViewportLayer();
  }

  /** Get viewport bounds for renderer sizing. */
  getViewportBounds(): { width: number; height: number } {
    return this.dock.getViewportBounds();
  }

  /** Toggle editor mode on/off (shows/hides the whole dock). */
  setEditorMode(active: boolean): void {
    this.dock.setEditorMode(active);
  }

  /** Get current left sidebar width in px. */
  getLeftWidth(): number {
    return parseFloat(this.dock.getSlot('left').parentElement?.style.getPropertyValue('--dock-left-width') ?? '300') || 300;
  }

  /** Get current right sidebar width in px. */
  getRightWidth(): number {
    return parseFloat(this.dock.getSlot('right').parentElement?.style.getPropertyValue('--dock-right-width') ?? '360') || 360;
  }

  /** Get current bottom pane height in px. */
  getBottomHeight(): number {
    return parseFloat(this.dock.getSlot('bottom').parentElement?.style.getPropertyValue('--dock-bottom-height') ?? '220') || 220;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // Panel visibility (collapse/expand sidebars + bottom pane)
  // ════════════════════════════════════════════════════════════════════════

  /** Set visibility of a named panel. Persists to localStorage. */
  setVisibility(panel: 'hierarchy' | 'inspector' | 'bottom', visible: boolean): void {
    if (this.destroyed) return;
    this.visibility[panel] = visible;
    savePanelVisibility(this.visibility);

    const slotMap: Record<'hierarchy' | 'inspector' | 'bottom', 'left' | 'right' | 'bottom'> = {
      hierarchy: 'left',
      inspector: 'right',
      bottom: 'bottom',
    };
    const slot = this.dock.getSlot(slotMap[panel]);
    if (visible) {
      slot.style.display = 'flex';
      this.collapsed.delete(panel);
    } else {
      slot.style.display = 'none';
      this.collapsed.add(panel);
    }
    this.notifyVisibilityChanged();
  }

  /** Is a panel currently visible? */
  isVisible(panel: 'hierarchy' | 'inspector' | 'bottom'): boolean {
    return this.visibility[panel] ?? true;
  }

  /** Toggle a panel's visibility. */
  toggleVisibility(panel: 'hierarchy' | 'inspector' | 'bottom'): void {
    this.setVisibility(panel, !this.isVisible(panel));
  }

  /** Show all side panels (hierarchy + inspector + bottom). */
  showAllSidePanels(): void {
    this.setVisibility('hierarchy', true);
    this.setVisibility('inspector', true);
    this.setVisibility('bottom', true);
  }

  /** Hide all side panels (fullscreen viewport). */
  hideAllSidePanels(): void {
    this.setVisibility('hierarchy', false);
    this.setVisibility('inspector', false);
    this.setVisibility('bottom', false);
  }

  /** Toggle all side panels at once. */
  toggleAllSidePanels(): void {
    const allVisible = this.isVisible('hierarchy') && this.isVisible('inspector') && this.isVisible('bottom');
    if (allVisible) {
      this.hideAllSidePanels();
    } else {
      this.showAllSidePanels();
    }
  }

  /** Callback fired whenever any panel visibility changes. */
  private notifyVisibilityChanged(): void {
    this.onVisibilityChange?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('keydown', this.keyDownHandler, true);
    savePanelVisibility(this.visibility);
    this.dock.destroy();
  }
}
