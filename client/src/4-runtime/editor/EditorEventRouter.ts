import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { editorLog, editorWarn } from './EditorLogger';

type InputResult = boolean | void;

/**
 * A single modal entry in the input priority stack.
 *
 * Modals are LIFO: the most recently pushed modal receives input first.
 * When a modal is active, all lower-priority handlers (tools, gizmo,
 * editor controller) are skipped entirely.
 */
interface ModalEntry {
  id: string;
  /** Handlers consulted while this modal is topmost. */
  handler: RoutedInputHandler;
  /** When true, the modal also swallows pointer events even if it
   *  does not handle the key. */
  capturePointer: boolean;
}

/**
 * Drag capture ownership. While a drag is active, the drag owner receives
 * all pointer events exclusively; other handlers are skipped.
 */
interface DragCapture {
  id: string;
  handler: RoutedInputHandler;
}

/**
 * A registered editor shortcut: key chord -> handler.
 */
interface EditorShortcut {
  id: string;
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  description: string;
  handler: (event: KeyboardEvent) => boolean;
  /** When true, the shortcut works even while a modal is active. */
  global: boolean;
}

export interface EditorEventRouterOptions {
  canvas: HTMLCanvasElement;
  /** Optional logger callback for debug traces. */
  onTrace?: (message: string) => void;
}

/**
 * EditorEventRouter
 *
 * Centralized editor input routing layer that sits on top of the kernel
 * InputRouter. It adds:
 *
 * 1. Modal priority stack — modals receive input before all other handlers.
 * 2. Drag capture — an active drag owner receives all pointer input.
 * 3. Centralized editor shortcut map (Del, Ctrl+D, etc.) with conflict
 *    resolution.
 * 4. Deterministic teardown — all listeners and registrations are released.
 *
 * Tools register RoutedInputHandler instances with an explicit priority.
 * The router consults them in priority order, stopping at the first
 * handler that returns true.
 *
 * This does NOT replace the kernel InputRouter — it wraps its editor
 * handler slots and adds editor-specific orchestration on top.
 */
export class EditorEventRouter {
  private readonly options: Required<EditorEventRouterOptions>;
  private readonly modals = new Map<string, ModalEntry>();
  private readonly modalOrder: string[] = []; // push order, LIFO
  private readonly shortcuts = new Map<string, EditorShortcut>();
  private readonly toolHandlers = new Map<string, { priority: number; handler: RoutedInputHandler }>();
  private dragCapture: DragCapture | null = null;
  private destroyed = false;
  private enabled = true;
  private readonly destroyFns: Array<() => void> = [];
  private readonly trace = (message: string): void => {
    this.options.onTrace(`[EditorEventRouter] ${message}`);
  };

  constructor(options: EditorEventRouterOptions) {
    this.options = {
      canvas: options.canvas,
      onTrace: options.onTrace ?? (() => {}),
    };

    // Mount global editor keydown listener for centralized shortcuts.
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (this.destroyed) return;
      this.handleEditorKeyDown(event);
    };
    document.addEventListener('keydown', handleKeyDown, true);
    this.destroyFns.push(() => document.removeEventListener('keydown', handleKeyDown, true));

    // Mount global pointer capture listener for drag capture enforcement.
    const handlePointerDown = (event: MouseEvent): void => {
      if (this.destroyed) return;
      this.handleGlobalPointerDown(event);
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    this.destroyFns.push(() => window.removeEventListener('pointerdown', handlePointerDown, true));

    const handlePointerUp = (event: MouseEvent): void => {
      if (this.destroyed) return;
      this.handleGlobalPointerUp(event);
    };
    window.addEventListener('pointerup', handlePointerUp, true);
    this.destroyFns.push(() => window.removeEventListener('pointerup', handlePointerUp, true));

    this.trace('constructed');
  }

  /* ════════════════════════════════════════════════════════════════════
   * MODAL PRIORITY STACK
   * ════════════════════════════════════════════════════════════════════ */

  /**
   * Push a modal onto the input priority stack. While it is topmost,
   * its handler receives input before all tool handlers.
   *
   * Returns an unsubscribe function that removes the modal.
   */
  pushModal(id: string, handler: RoutedInputHandler, capturePointer = true): () => void {
    if (this.destroyed) {
      editorWarn('[EditorEventRouter] pushModal after destroy — ignored');
      return () => {};
    }

    // Replace if the same id already exists.
    if (this.modals.has(id)) {
      this.removeModalLocked(id);
    }

    const entry: ModalEntry = { id, handler, capturePointer };
    this.modals.set(id, entry);
    this.modalOrder.push(id);

    this.trace(`modal pushed: ${id} (depth ${this.modalOrder.length})`);
    return () => this.removeModal(id);
  }

  private removeModal(id: string): void {
    if (this.destroyed) return;
    this.removeModalLocked(id);
  }

  private removeModalLocked(id: string): void {
    if (!this.modals.has(id)) return;
    this.modals.delete(id);
    const idx = this.modalOrder.indexOf(id);
    if (idx !== -1) this.modalOrder.splice(idx, 1);
    this.trace(`modal removed: ${id} (depth ${this.modalOrder.length})`);
  }

  /** The topmost modal, or null if none. */
  private getTopModal(): ModalEntry | null {
    for (let i = this.modalOrder.length - 1; i >= 0; i--) {
      const entry = this.modals.get(this.modalOrder[i]);
      if (entry) return entry;
    }
    return null;
  }

  /** True when any modal is active. */
  hasModal(): boolean {
    return this.modalOrder.length > 0;
  }

  /* ════════════════════════════════════════════════════════════════════
   * DRAG CAPTURE
   * ════════════════════════════════════════════════════════════════════ */

  /**
   * Begin drag capture. While active, the drag owner's handler receives
   * all pointer events exclusively.
   *
   * Returns an unsubscribe function that ends the capture.
   */
  beginDragCapture(id: string, handler: RoutedInputHandler): () => void {
    if (this.destroyed) {
      editorWarn('[EditorEventRouter] beginDragCapture after destroy — ignored');
      return () => {};
    }
    if (this.dragCapture) {
      editorWarn('[EditorEventRouter] drag capture already active — replacing', {
        previous: this.dragCapture.id,
        next: id,
      });
      this.endDragCapture();
    }

    this.dragCapture = { id, handler };
    this.trace(`drag capture begun: ${id}`);
    return () => this.endDragCapture();
  }

  /** End drag capture. */
  endDragCapture(): void {
    if (!this.dragCapture) return;
    this.trace(`drag capture ended: ${this.dragCapture.id}`);
    this.dragCapture = null;
  }

  /** True when a drag capture is active. */
  hasDragCapture(): boolean {
    return this.dragCapture !== null;
  }

  /* ═════════════════════════════════════════════════════════════════════
   * TOOL HANDLER REGISTRATION
   * ════════════════════════════════════════════════════════════════════ */

  /**
   * Register a tool input handler with a priority. Lower numbers are
   * consulted first. Returns an unsubscribe function.
   */
  registerToolHandler(id: string, handler: RoutedInputHandler, priority = 100): () => void {
    if (this.destroyed) {
      editorWarn('[EditorEventRouter] registerToolHandler after destroy — ignored');
      return () => {};
    }
    this.toolHandlers.set(id, { priority, handler });
    this.trace(`tool handler registered: ${id} (priority ${priority})`);
    return () => this.unregisterToolHandler(id);
  }

  private unregisterToolHandler(id: string): void {
    this.toolHandlers.delete(id);
    this.trace(`tool handler unregistered: ${id}`);
  }

  /** Tool handlers sorted by priority (ascending = consulted first). */
  private getSortedToolHandlers(): Array<{ id: string; handler: RoutedInputHandler }> {
    return [...this.toolHandlers.entries()]
      .sort((a, b) => a[1].priority - b[1].priority)
      .map(([id, entry]) => ({ id, handler: entry.handler }));
  }

  /* ═════════════════════════════════════════════════════════════════════
   * EDITOR SHORTCUTS
   * ════════════════════════════════════════════════════════════════════ */

  /**
   * Register a centralized editor shortcut. The handler is invoked when the
   * matching key chord is pressed, unless a modal is active and the shortcut
   * is not global.
   *
   * Returns an unsubscribe function.
   */
  registerShortcut(shortcut: Omit<EditorShortcut, 'id'> & { id?: string }): () => void {
    if (this.destroyed) {
      editorWarn('[EditorEventRouter] registerShortcut after destroy — ignored');
      return () => {};
    }
    const id = shortcut.id ?? `shortcut-${this.shortcuts.size + 1}`;
    if (this.shortcuts.has(id)) {
      editorWarn('[EditorEventRouter] shortcut id already exists — replacing', { id });
    }
    const entry: EditorShortcut = { ...shortcut, id };
    this.shortcuts.set(id, entry);
    this.trace(`shortcut registered: ${id} (${entry.key}${entry.ctrlKey ? '+Ctrl' : ''}${entry.shiftKey ? '+Shift' : ''}${entry.altKey ? '+Alt' : ''}${entry.metaKey ? '+Meta' : ''})`);
    return () => this.unregisterShortcut(id);
  }

  private unregisterShortcut(id: string): void {
    this.shortcuts.delete(id);
    this.trace(`shortcut unregistered: ${id}`);
  }

  /** True when a shortcut with the given id is registered. */
  hasShortcut(id: string): boolean {
    return this.shortcuts.has(id);
  }

  /* ═════════════════════════════════════════════════════════════════════
   * INPUT DISPATCH
   * ════════════════════════════════════════════════════════════════════ */

  /**
   * Centralized keydown handler for editor shortcuts. Called from the
   * global document keydown listener (capture phase).
   */
  private handleEditorKeyDown(event: KeyboardEvent): void {
    if (!this.enabled) return;

    // Do not fire shortcuts while typing into an input/textarea.
    if (this.isTypingTarget(event.target as EventTarget | null)) return;

    // Modals get first crack at global shortcuts.
    const topModal = this.getTopModal();
    if (topModal) {
      const handled = this.invokeHandler(topModal.handler.handleKeyDown, topModal.handler, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Non-global shortcuts are swallowed by modals.
      const matching = this.findMatchingShortcut(event);
      if (matching && !matching.global) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const shortcut = this.findMatchingShortcut(event);
    if (shortcut) {
      const handled = shortcut.handler(event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    // Fall through to tool handlers for keys not claimed by shortcuts.
    if (!topModal && !this.dragCapture) {
      const handled = this.dispatchToToolHandlers('handleKeyDown', event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }

  private handleGlobalPointerDown(event: MouseEvent): void {
    if (!this.enabled) return;
    if (this.dragCapture) {
      const handled = this.invokeHandler(this.dragCapture.handler.handlePointerDown, this.dragCapture.handler, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const topModal = this.getTopModal();
    if (topModal && topModal.capturePointer) {
      const handled = this.invokeHandler(topModal.handler.handlePointerDown, topModal.handler, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }

  private handleGlobalPointerUp(event: MouseEvent): void {
    if (this.dragCapture) {
      const handled = this.invokeHandler(this.dragCapture.handler.handlePointerUp, this.dragCapture.handler, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const topModal = this.getTopModal();
    if (topModal && topModal.capturePointer) {
      const handled = this.invokeHandler(topModal.handler.handlePointerUp, topModal.handler, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }

  /**
   * Dispatch an event to tool handlers in priority order. Stops at the
   * first handler that returns true.
   */
  private dispatchToToolHandlers(method: 'handleKeyDown' | 'handleKeyUp' | 'handlePointerDown' | 'handlePointerMove' | 'handlePointerUp' | 'handleDoubleClick' | 'handleWheel', event: unknown): boolean {
    for (const { id, handler } of this.getSortedToolHandlers()) {
      const fn = handler[method];
      if (!fn) continue;
      const handled = this.invokeHandler(fn, handler, event as any);
      if (handled) {
        this.trace(`tool handled ${method}: ${id}`);
        return true;
      }
    }
    return false;
  }

  private invokeHandler(fn: ((event: any) => InputResult) | undefined, handler: RoutedInputHandler, event: any): boolean {
    try {
      return fn?.call(handler, event) === true;
    } catch (error) {
      editorWarn('[EditorEventRouter] handler threw', { handler, error });
      return false;
    }
  }

  /**
   * Find a registered shortcut matching the event's key chord.
   */
  private findMatchingShortcut(event: KeyboardEvent): EditorShortcut | null {
    for (const shortcut of this.shortcuts.values()) {
      if (shortcut.key.toLowerCase() !== event.key.toLowerCase()) continue;
      if ((shortcut.ctrlKey ?? false) !== event.ctrlKey) continue;
      if ((shortcut.shiftKey ?? false) !== event.shiftKey) continue;
      if ((shortcut.altKey ?? false) !== event.altKey) continue;
      if ((shortcut.metaKey ?? false) !== event.metaKey) continue;
      return shortcut;
    }
    return null;
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  /* ═════════════════════════════════════════════════════════════════════
   * LIFECYCLE
   * ═════════════════════════════════════════════════════════════════════ */

  /** Diagnostic state for debugging. */
  getDiagnostics(): {
    modalCount: number;
    topModalId: string | null;
    dragCaptureId: string | null;
    toolHandlerCount: number;
    shortcutCount: number;
    enabled: boolean;
  } {
    return {
      modalCount: this.modalOrder.length,
      topModalId: this.getTopModal()?.id ?? null,
      dragCaptureId: this.dragCapture?.id ?? null,
      toolHandlerCount: this.toolHandlers.size,
      shortcutCount: this.shortcuts.size,
      enabled: this.enabled,
    };
  }

  /** Whether the router dispatches input to tool handlers and shortcuts. */
  isEnabled(): boolean {
    return this.enabled;
  }

  /** Enable dispatching input to tool handlers and shortcuts. */
  enable(): void {
    this.enabled = true;
  }

  /** Disable dispatching input to tool handlers and shortcuts (e.g. play mode). */
  disable(): void {
    this.enabled = false;
    this.endDragCapture();
  }

  /** Release all listeners, modals, drag capture, and tool handlers. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    // End drag capture.
    this.dragCapture = null;

    // Clear all modals.
    this.modals.clear();
    this.modalOrder.length = 0;

    // Clear all tool handlers.
    this.toolHandlers.clear();

    // Clear all shortcuts.
    this.shortcuts.clear();

    // Run destroy fns (removes global listeners).
    while (this.destroyFns.length > 0) {
      this.destroyFns.pop()?.();
    }

    this.trace('destroyed');
  }
}

/**
 * Singleton instance accessor. The EditorEventRouter is constructed once
 * during editor bootstrap and accessed via this accessor thereafter.
 */
let editorEventRouter: EditorEventRouter | null = null;

export function getEditorEventRouter(): EditorEventRouter | null {
  return editorEventRouter;
}

export function setEditorEventRouter(router: EditorEventRouter | null): void {
  editorEventRouter = router;
}
