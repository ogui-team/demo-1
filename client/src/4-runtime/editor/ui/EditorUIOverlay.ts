import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
/**
 * Editor UI Overlay Manager
 *
 * Manages the DOM overlay layer for editor UI using the industry-standard
 * DOM-Overlay pattern.
 *
 * ⚠️ THIS LAYER IS INITIALIZED BUT EMPTY (verified 2026-10-03).
 * `initialize()` runs at boot (`bootstrapMinimalRuntime.ts:35`) and sets inline
 * styles that duplicate the ones `index.html:32-41` already declares by CSS.
 * But `mountElement()` is never called on any active path, so
 * `#editor-ui-container` has no children and captures nothing.
 *
 * The editor UI that people actually see is mounted into `.editor-dock-layout`
 * (z-index 1200) by `createRuntimeUiCompositionCoordinator.ts` — `TopActionBar`
 * in the topbar slot, `Hierarchy` left, `Inspector` right, `Systems` bottom. That
 * layer did not appear in this file's original architecture comment, which
 * described only three layers and was therefore misleading about both z-order
 * and pointer behavior.
 *
 * Kept for the API surface (`createPanel` / `createButton` / `mountElement`), not
 * because anything needs it today. See docs/DOM_OVERLAY_ARCHITECTURE.md.
 */

export class EditorUIOverlay {
  private container: HTMLDivElement | null = null;
  private isInitialized = false;

  /**
   * Initialize the overlay container
   * Must be called during engine startup
   */
  initialize(): void {
    if (this.isInitialized) {
      return;
    }

    this.container = document.getElementById('editor-ui-container') as HTMLDivElement | null;
    if (!this.container) {
      throw new Error('[EditorUIOverlay] #editor-ui-container element not found in DOM');
    }

    // Ensure styles are correct
    this.container.style.position = 'absolute';
    this.container.style.top = '0';
    this.container.style.left = '0';
    this.container.style.width = '100%';
    this.container.style.height = '100%';
    this.container.style.zIndex = '2';
    this.container.style.pointerEvents = 'none';
    this.container.style.overflow = 'hidden';

    this.isInitialized = true;
    editorLog('[EditorUIOverlay] Initialized DOM overlay layer');
  }

  /**
   * Get the overlay container element
   */
  getContainer(): HTMLDivElement {
    if (!this.container || !this.isInitialized) {
      throw new Error('[EditorUIOverlay] Not initialized. Call initialize() first.');
    }
    return this.container;
  }

  /**
   * Mount an HTML element to the overlay
   * The element will automatically have pointer-events: auto enabled
   * so it can receive mouse clicks
   */
  mountElement(element: HTMLElement, id?: string): void {
    if (!this.isInitialized || !this.container) {
      throw new Error('[EditorUIOverlay] Not initialized');
    }

    // Ensure the element can receive pointer events
    element.style.pointerEvents = 'auto';

    // Optional ID for identification
    if (id) {
      element.id = id;
    }

    this.container.appendChild(element);
  }

  /**
   * Unmount an HTML element from the overlay
   */
  unmountElement(element: HTMLElement): void {
    if (!this.container) return;
    if (element.parentElement === this.container) {
      this.container.removeChild(element);
    }
  }

  /**
   * Clear all UI elements from the overlay
   */
  clear(): void {
    if (!this.container) return;
    this.container.innerHTML = '';
  }

  /**
   * Check if overlay is initialized and ready
   */
  isReady(): boolean {
    return this.isInitialized && !!this.container;
  }

  /**
   * Show the overlay (set display to block)
   */
  show(): void {
    if (this.container) {
      this.container.style.display = 'block';
    }
  }

  /**
   * Hide the overlay (set display to none)
   * Useful for fullscreen canvas rendering without UI
   */
  hide(): void {
    if (this.container) {
      this.container.style.display = 'none';
    }
  }

  /**
   * Enable/disable pointer events on the container
   * By default, the container has pointer-events: none, so clicks pass through
   * to the canvas. Setting this to true blocks clicks from reaching the canvas.
   */
  setPointerEventsEnabled(enabled: boolean): void {
    if (this.container) {
      this.container.style.pointerEvents = enabled ? 'auto' : 'none';
    }
  }

  /**
   * Get current pointer events state
   */
  getPointerEventsEnabled(): boolean {
    return this.container?.style.pointerEvents !== 'none';
  }

  /**
   * Utility: Create a styled panel container
   * Useful for creating consistent UI panels in the overlay
   */
  createPanel(options: {
    id?: string;
    className?: string;
    style?: Partial<CSSStyleDeclaration>;
  }): HTMLDivElement {
    const panel = document.createElement('div');
    if (options.id) panel.id = options.id;
    if (options.className) panel.className = options.className;

    // Apply custom styles if provided
    if (options.style) {
      Object.assign(panel.style, options.style);
    }

    return panel;
  }

  /**
   * Utility: Create a button that triggers an engine action
   */
  createButton(options: {
    label: string;
    onClick: () => void;
    className?: string;
    style?: Partial<CSSStyleDeclaration>;
  }): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = options.label;
    button.addEventListener('click', options.onClick);
    if (options.className) button.className = options.className;
    if (options.style) {
      Object.assign(button.style, options.style);
    }

    // Default pointer events for button
    button.style.pointerEvents = 'auto';

    return button;
  }

  /**
   * Destroy the overlay system
   */
  destroy(): void {
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.isInitialized = false;
  }
}

// Singleton instance
let instance: EditorUIOverlay | null = null;

export function getEditorUIOverlay(): EditorUIOverlay {
  if (!instance) {
    instance = new EditorUIOverlay();
  }
  return instance;
}

export function initializeEditorUIOverlay(): EditorUIOverlay {
  const overlay = getEditorUIOverlay();
  overlay.initialize();
  return overlay;
}
