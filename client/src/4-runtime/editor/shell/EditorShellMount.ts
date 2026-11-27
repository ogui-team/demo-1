// File: client/src/4-runtime/editor/shell/EditorShellMount.ts
//
// Deferred item from docs/SESSION_HANDOFF_2026-11-27_editor-marathon-m24.md:
// bind the headless M24 EditorShell/DockLayout view-model to a live DOM layer,
// feed it the runtime EditorSelectionStore, and expose the viewport panel body
// so the InfiniteGrid render path can be attached to it.
//
// The kernel model (EditorShell, DockLayout) stays pure; this adapter owns every
// DOM node it creates and removes them all on destroy().

import type { DockNode, ComponentMeta, FieldSchema } from '@engine/1-kernel/core/public-api';
import type { EditorShell } from '@engine/1-kernel/core/public-api';
import type {
  EditorSelectionState,
  EditorSelectionStore,
} from '../../ui/docking/EditorSelectionStore';

export interface EditorShellMountOptions {
  shell: EditorShell;
  /** Overrides the shell's own layout (defaults to the shell's current layout). */
  layout?: DockNode;
  /** Live selection feed; when present the inspector re-renders on every change. */
  selectionStore?: EditorSelectionStore;
  /** Maps a selection state to the component metadata the inspector renders. */
  resolveComponents?: (state: EditorSelectionState) => ComponentMeta[];
  /** Per-panel content mounters, keyed by panel id (e.g. `viewport`, `outliner`). */
  renderers?: Record<string, (body: HTMLElement) => void>;
  /** Context passed to toolbar action `execute`. */
  toolbarContext?: unknown;
  /** Invoked when an inspector field changes. */
  onFieldChange?: (key: string, value: unknown) => void;
}

const STYLE = {
  root:
    'position:absolute;inset:0;display:flex;flex-direction:column;box-sizing:border-box;' +
    'font-size:12px;color:var(--suite-fg-0,#e6e6e6);background:var(--suite-bg-0,#1e1e1e);',
  toolbar:
    'display:flex;gap:4px;padding:4px 6px;border-bottom:1px solid var(--suite-border,#333);' +
    'background:var(--suite-bg-1,#252526);',
  toolbarButton:
    'height:22px;padding:0 8px;border:1px solid var(--suite-border,#333);' +
    'background:var(--suite-bg-2,#2d2d30);color:inherit;cursor:pointer;',
  split: 'display:flex;flex:1;min-height:0;min-width:0;',
  panel:
    'display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;' +
    'border:1px solid var(--suite-border,#333);overflow:hidden;',
  panelHeader:
    'padding:2px 6px;font-weight:600;border-bottom:1px solid var(--suite-border,#333);' +
    'background:var(--suite-bg-1,#252526);',
  panelBody: 'flex:1;min-height:0;overflow:auto;padding:4px 6px;',
  tabs: 'display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;',
  tabBar: 'display:flex;gap:2px;border-bottom:1px solid var(--suite-border,#333);',
  tabButton:
    'padding:2px 8px;border:none;background:transparent;color:inherit;cursor:pointer;' +
    'border-bottom:2px solid transparent;',
  tabButtonActive: 'border-bottom-color:var(--suite-accent,#4ea1ff);',
  fieldRow: 'display:flex;align-items:center;gap:6px;margin:2px 0;',
  fieldLabel: 'min-width:96px;opacity:0.85;',
  fieldInput: 'flex:1;min-width:0;background:var(--suite-bg-2,#2d2d30);color:inherit;border:1px solid var(--suite-border,#333);',
  empty: 'opacity:0.6;padding:4px 2px;',
} as const;

export class EditorShellMount {
  private readonly shell: EditorShell;
  private readonly selectionStore?: EditorSelectionStore;
  private readonly resolveComponents: (state: EditorSelectionState) => ComponentMeta[];
  private readonly renderers: Record<string, (body: HTMLElement) => void>;
  private readonly toolbarContext: unknown;
  private readonly onFieldChange?: (key: string, value: unknown) => void;
  private readonly layout: DockNode;

  private root: HTMLDivElement | null = null;
  private inspectorBody: HTMLElement | null = null;
  private readonly panelBodies = new Map<string, HTMLElement>();
  private unsubscribe: (() => void) | null = null;
  private lastSelection: EditorSelectionState | null = null;

  constructor(options: EditorShellMountOptions) {
    this.shell = options.shell;
    this.selectionStore = options.selectionStore;
    this.resolveComponents = options.resolveComponents ?? (() => []);
    this.renderers = options.renderers ?? {};
    this.toolbarContext = options.toolbarContext;
    this.onFieldChange = options.onFieldChange;
    this.layout = options.layout ?? options.shell.layout;
  }

  mount(container: HTMLElement): void {
    this.destroy();
    const root = document.createElement('div');
    root.className = 'editor-shell-mount';
    root.style.cssText = STYLE.root;
    this.root = root;

    root.appendChild(this.buildToolbar());
    root.appendChild(this.buildNode(this.layout));

    container.appendChild(root);

    if (this.selectionStore) {
      this.unsubscribe = this.selectionStore.subscribe((state) => this.setSelection(state));
    }
  }

  private buildToolbar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'editor-shell-toolbar';
    bar.style.cssText = STYLE.toolbar;
    for (const action of this.shell.toolbar()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'editor-shell-tool';
      button.style.cssText = STYLE.toolbarButton;
      button.textContent = action.icon ?? action.id;
      if (action.tooltip) button.title = action.tooltip;
      button.addEventListener('click', () => action.execute(this.toolbarContext));
      bar.appendChild(button);
    }
    return bar;
  }

  private buildNode(node: DockNode): HTMLElement {
    if (node.type === 'panel') return this.buildPanel(node.id);
    if (node.type === 'split') {
      const el = document.createElement('div');
      el.className = 'editor-shell-split';
      el.style.cssText = STYLE.split + (node.dir === 'column' ? 'flex-direction:column;' : 'flex-direction:row;');
      for (const child of node.children) el.appendChild(this.buildNode(child));
      return el;
    }
    return this.buildTabs(node.children);
  }

  private buildPanel(id: string): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'editor-shell-panel';
    panel.dataset.panelId = id;
    panel.style.cssText = STYLE.panel;

    const header = document.createElement('div');
    header.className = 'editor-shell-panel-header';
    header.style.cssText = STYLE.panelHeader;
    header.textContent = id;
    panel.appendChild(header);

    const body = document.createElement('div');
    body.className = 'editor-shell-panel-body';
    body.style.cssText = STYLE.panelBody;
    panel.appendChild(body);

    this.panelBodies.set(id, body);
    if (id === 'inspector') this.inspectorBody = body;

    const renderer = this.renderers[id];
    if (renderer) renderer(body);
    else if (id === 'inspector') this.renderInspector(null);

    return panel;
  }

  private buildTabs(children: DockNode[]): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'editor-shell-tabs';
    wrapper.style.cssText = STYLE.tabs;

    const bar = document.createElement('div');
    bar.className = 'editor-shell-tab-bar';
    bar.style.cssText = STYLE.tabBar;
    wrapper.appendChild(bar);

    const bodies: HTMLElement[] = [];
    children.forEach((child, index) => {
      const id = child.type === 'panel' ? child.id : `tab-${index}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'editor-shell-tab';
      button.style.cssText = STYLE.tabButton + (index === 0 ? STYLE.tabButtonActive : '');
      button.textContent = id;
      const body = this.buildNode(child);
      body.style.display = index === 0 ? '' : 'none';
      button.addEventListener('click', () => {
        bodies.forEach((b, i) => {
          b.style.display = i === index ? '' : 'none';
        });
        Array.from(bar.children).forEach((b, i) => {
          (b as HTMLElement).style.cssText = STYLE.tabButton + (i === index ? STYLE.tabButtonActive : '');
        });
      });
      bar.appendChild(button);
      bodies.push(body);
      wrapper.appendChild(body);
    });
    return wrapper;
  }

  /** Re-render the inspector for a new selection state. */
  setSelection(state: EditorSelectionState): void {
    this.lastSelection = state;
    this.renderInspector(state);
  }

  private renderInspector(state: EditorSelectionState | null): void {
    const body = this.inspectorBody;
    if (!body) return;
    body.innerHTML = '';

    const components = state ? this.resolveComponents(state) : [];
    const fields: FieldSchema[] = state
      ? this.shell.inspectorFields({ entityId: state.nodeId ?? '', components })
      : [];

    if (fields.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'editor-shell-empty';
      empty.style.cssText = STYLE.empty;
      empty.textContent = state?.label ?? 'No selection';
      body.appendChild(empty);
      return;
    }

    for (const field of fields) {
      body.appendChild(this.buildField(field));
    }
  }

  private buildField(field: FieldSchema): HTMLElement {
    const row = document.createElement('label');
    row.className = 'editor-shell-field';
    row.style.cssText = STYLE.fieldRow;

    const label = document.createElement('span');
    label.className = 'editor-shell-field-label';
    label.style.cssText = STYLE.fieldLabel;
    label.textContent = field.label ?? field.key;
    row.appendChild(label);

    const input = document.createElement('input');
    input.className = 'editor-shell-field-input';
    input.style.cssText = STYLE.fieldInput;
    input.dataset.fieldKey = field.key;
    if (field.type === 'number') {
      input.type = 'number';
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      if (field.step !== undefined) input.step = String(field.step);
    } else if (field.type === 'boolean') {
      input.type = 'checkbox';
    } else if (field.type === 'color') {
      input.type = 'color';
    } else {
      input.type = 'text';
    }
    const emit = (): void => {
      const value = field.type === 'boolean'
        ? (input as HTMLInputElement).checked
        : field.type === 'number'
          ? Number(input.value)
          : input.value;
      this.onFieldChange?.(field.key, value);
    };
    input.addEventListener('change', emit);
    row.appendChild(input);
    return row;
  }

  /** The body element of a mounted panel, or null when it is not in the layout. */
  getPanelBody(id: string): HTMLElement | null {
    return this.panelBodies.get(id) ?? null;
  }

  /** The viewport panel body — the attachment point for the InfiniteGrid. */
  getViewportBody(): HTMLElement | null {
    return this.getPanelBody('viewport');
  }

  get lastState(): EditorSelectionState | null {
    return this.lastSelection;
  }

  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.panelBodies.clear();
    this.inspectorBody = null;
    this.lastSelection = null;
    if (this.root?.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
    this.root = null;
  }
}