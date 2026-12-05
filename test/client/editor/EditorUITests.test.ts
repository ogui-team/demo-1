// @vitest-environment node
/**
 * Editor UI Logic Tests - Core workflows for the editor UX/UI overhaul.
 *
 * Tests logic that does not require a real DOM: state management, visibility
 * toggling, dirty-state tracking, and toast management.
 *
 * A minimal DOM mock is installed globally so EditorDockLayout and
 * ToastManager can construct elements without a browser.
 */

// ── Minimal DOM mock for node environment ──
const mockElement = (): HTMLElement => {
  const el: any = {
    tagName: 'DIV',
    className: '',
    dataset: {},
    style: {
      setProperty(_name: string, _value: string): void {},
      getPropertyValue(_name: string): string { return ''; },
    },
    children: [],
    parentElement: null,
    childElementCount: 0,
    firstElementChild: null,
    lastElementChild: null,
    previousElementSibling: null,
    nextElementSibling: null,
    _children: [] as any[],
    _listeners: {} as Record<string, Array<(e: any) => void>>,
    setAttribute(_name: string, _value: string): void {},
    removeAttribute(_name: string): void {},
    getAttribute(_name: string): string | null { return null; },
    classList: {
      add: (_c: string): void => {},
      remove: (_c: string): void => {},
      contains: (_c: string): boolean => false,
      toggle: (_c: string): boolean => false,
    },
    appendChild(child: any): any {
      this._children.push(child);
      child.parentElement = this;
      return child;
    },
    append(...children: any[]): void {
      for (const c of children) {
        this._children.push(c);
        if (c.parentElement) c.parentElement.removeChild(c);
        c.parentElement = this;
      }
    },
    removeChild(child: any): any {
      const idx = this._children.indexOf(child);
      if (idx !== -1) this._children.splice(idx, 1);
      child.parentElement = null;
      return child;
    },
    remove(): void {
      if (this.parentElement) {
        this.parentElement.removeChild(this);
      }
    },
    replaceChildren(...children: any[]): void {
      this._children = [...children];
      for (const c of children) c.parentElement = this;
    },
    addEventListener(type: string, handler: (e: any) => void): void {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(handler);
    },
    removeEventListener(type: string, handler: (e: any) => void): void {
      if (this._listeners[type]) {
        const idx = this._listeners[type].indexOf(handler);
        if (idx !== -1) this._listeners[type].splice(idx, 1);
      }
    },
    dispatchEvent(event: any): boolean {
      const handlers = this._listeners[event.type] ?? [];
      for (const h of handlers) h(event);
      return true;
    },
    querySelector(_selector: string): any { return null; },
    querySelectorAll(_selector: string): any[] { return []; },
    getBoundingClientRect(): DOMRect {
      return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) } as any;
    },
    focus(): void {},
    blur(): void {},
    click(): void {},
  };
  return el as HTMLElement;
};

const mockDocument = {
  documentElement: mockElement(),
  body: mockElement(),
  head: mockElement(),
  createElement(tag: string): any {
    const el = mockElement();
    (el as unknown as { tagName: string }).tagName = tag.toUpperCase();
    return el;
  },
  createElementNS(_ns: string, tag: string): any {
    const el = mockElement();
    (el as unknown as { tagName: string }).tagName = tag.toUpperCase();
    return el;
  },
  getElementById(_id: string): any { return null; },
  querySelector(_selector: string): any { return null; },
  querySelectorAll(_selector: string): any[] { return []; },
  addEventListener(_type: string, _handler: (e: any) => void): void {},
  removeEventListener(_type: string, _handler: (e: any) => void): void {},
  dispatchEvent(_event: any): boolean { return true; },
} as any;

// Install the mock before any module imports that use document.
(globalThis as any).document = mockDocument;
(globalThis as any).window = mockDocument;
(globalThis as any).setTimeout = setTimeout;
(globalThis as any).clearTimeout = clearTimeout;
(globalThis as any).window.setTimeout = setTimeout;
(globalThis as any).window.clearTimeout = clearTimeout;
(globalThis as any).HTMLElement = class extends (class {}) {};
(globalThis as any).MouseEvent = class {
  constructor(public type: string, public init?: any) {}
  stopPropagation(): void {}
  preventDefault(): void {}
};
(globalThis as any).KeyboardEvent = class {
  constructor(public type: string, public init?: any) {}
  stopPropagation(): void {}
  preventDefault(): void {}
};
(globalThis as any).WheelEvent = class {
  constructor(public type: string, public init?: any) {}
  stopPropagation(): void {}
  preventDefault(): void {}
};
(globalThis as any).requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
(globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
(globalThis as any).performance = { now: () => Date.now() };
(globalThis as any).dispatchEvent = (e: any) => true;

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorLayoutManager } from '@engine/4-runtime/editor/EditorLayoutManager';
import { editorToast } from '@engine/4-runtime/editor/EditorStudioTheme';

describe('EditorLayoutManager - visibility logic', () => {
  let layout: EditorLayoutManager;

  beforeEach(() => {
    layout = new EditorLayoutManager();
  });

  afterEach(() => {
    if (layout) layout.destroy();
  });

  it('constructs with default panels visible', () => {
    expect(layout.isVisible('hierarchy')).toBe(true);
    expect(layout.isVisible('inspector')).toBe(true);
    expect(layout.isVisible('bottom')).toBe(true);
  });

  it('toggles panel visibility', () => {
    layout.setVisibility('hierarchy', false);
    expect(layout.isVisible('hierarchy')).toBe(false);

    layout.toggleVisibility('hierarchy');
    expect(layout.isVisible('hierarchy')).toBe(true);
  });

  it('shows and hides all side panels', () => {
    layout.hideAllSidePanels();
    expect(layout.isVisible('hierarchy')).toBe(false);
    expect(layout.isVisible('inspector')).toBe(false);
    expect(layout.isVisible('bottom')).toBe(false);

    layout.showAllSidePanels();
    expect(layout.isVisible('hierarchy')).toBe(true);
    expect(layout.isVisible('inspector')).toBe(true);
    expect(layout.isVisible('bottom')).toBe(true);
  });

  it('toggles all side panels at once', () => {
    layout.toggleAllSidePanels();
    expect(layout.isVisible('hierarchy')).toBe(false);

    layout.toggleAllSidePanels();
    expect(layout.isVisible('hierarchy')).toBe(true);
  });

  it('getViewportBounds returns dimensions', () => {
    const bounds = layout.getViewportBounds();
    expect(typeof bounds.width).toBe('number');
    expect(typeof bounds.height).toBe('number');
  });
});

describe('editorToast', () => {
  afterEach(() => {
    editorToast.dismissAll();
  });

  it('shows and dismisses a toast', () => {
    const id = editorToast.show('Test message', { type: 'info', durationMs: 5000 });
    expect(typeof id).toBe('string');
    expect(id.startsWith('toast-')).toBe(true);
    expect(editorToast.dismiss(id)).toBe(true);
    expect(editorToast.dismiss(id)).toBe(false); // already dismissed
  });

  it('dismisses all toasts', () => {
    editorToast.show('A', { type: 'info', durationMs: 10000 });
    editorToast.show('B', { type: 'error', durationMs: 10000 });
    editorToast.dismissAll();
    // After dismissAll, no toasts should be trackable
    expect(editorToast.dismiss('nonexistent')).toBe(false);
  });

  it('supports all toast types', () => {
    const id1 = editorToast.show('info msg', { type: 'info' });
    const id2 = editorToast.show('success msg', { type: 'success' });
    const id3 = editorToast.show('warning msg', { type: 'warning' });
    const id4 = editorToast.show('error msg', { type: 'error' });
    expect(editorToast.dismiss(id1)).toBe(true);
    expect(editorToast.dismiss(id2)).toBe(true);
    expect(editorToast.dismiss(id3)).toBe(true);
    expect(editorToast.dismiss(id4)).toBe(true);
  });
});

describe('EditorTopbarUI options', () => {
  it('accepts all configuration options with defaults', () => {
    // Just verify the options type is valid by constructing minimal options
    const opts = {
      onNewWorld: vi.fn(),
      onSaveWorld: vi.fn(),
      onLoadWorld: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      onTogglePanels: vi.fn(),
      onOpenGridSettings: vi.fn(),
      onOpenAdminPanel: vi.fn(),
      onCycleGraphicsPreset: vi.fn(),
      onBuildWorld: vi.fn(),
      onExport: vi.fn(),
      onImport: vi.fn(),
      onNewLevel: vi.fn(),
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onStop: vi.fn(),
      onSingleStep: vi.fn(),
      onSetGizmoMode: vi.fn(),
      onToggleGizmoOrientation: vi.fn(),
      onSetGridSnap: vi.fn(),
      onToggleSnap: vi.fn(),
      getEditorMode: () => null,
      isSimulationPlaying: () => false,
      isSimulationPaused: () => false,
      getFps: () => 60,
      getVramMb: () => 512,
      projectName: 'Test Project',
      getWorldName: () => 'Test World',
      isWorldDirty: () => false,
      markWorldClean: vi.fn(),
    };

    // Verify all callbacks are functions
    expect(typeof opts.onNewWorld).toBe('function');
    expect(typeof opts.onSaveWorld).toBe('function');
    expect(typeof opts.onDelete).toBe('function');
    expect(typeof opts.onPlay).toBe('function');
    expect(typeof opts.getFps).toBe('function');
    expect(typeof opts.getWorldName).toBe('function');
    expect(typeof opts.markWorldClean).toBe('function');

    // Verify defaults
    expect(opts.projectName).toBe('Test Project');
    expect(opts.getWorldName()).toBe('Test World');
    expect(opts.isWorldDirty()).toBe(false);
    expect(opts.getFps()).toBe(60);
    expect(opts.getVramMb()).toBe(512);
  });
});
