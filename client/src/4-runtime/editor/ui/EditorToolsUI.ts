import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
/**
 * Editor Tools UI Manager
 * 
 * Renders editor tool buttons and controls to the DOM overlay.
 * Provides a clean, HTML/CSS-based interface for editor functionality.
 * 
 * This is the visual layer that connects HTML buttons to engine controllers.
 */

import { getEditorUIOverlay } from './EditorUIOverlay';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';

export class EditorToolsUI {
  private toolbarContainer: HTMLDivElement | null = null;
  private isInitialized = false;

  /**
   * Initialize the editor tools UI
   */
  initialize(): void {
    if (this.isInitialized) {
      editorWarn('[EditorToolsUI] Already initialized');
      return;
    }

    const overlay = getEditorUIOverlay();
    if (!overlay.isReady()) {
      throw new Error('[EditorToolsUI] EditorUIOverlay not initialized');
    }

    // Create main toolbar container on the right side of the editor
    this.toolbarContainer = overlay.createPanel({
      id: 'editor-tools-toolbar',
      style: {
        position: 'absolute',
        top: '80px',
        right: '10px',
        left: 'auto',
        display: 'none',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '8px',
        zIndex: '10',
        maxWidth: '240px',
        backgroundColor: 'rgba(20, 20, 30, 0.92)',
        padding: '12px',
        borderRadius: '8px',
        border: '1px solid rgba(0, 217, 255, 0.3)',
        fontFamily: "'Courier New', monospace",
        fontSize: '12px',
      },
    });

    // Mount to overlay
    overlay.mountElement(this.toolbarContainer, 'editor-tools-toolbar');

    // Build toolbar buttons
    this.buildToolbarButtons();

    // Show the toolbar by default in editor mode
    this.show();

    this.isInitialized = true;
    editorLog('[EditorToolsUI] Editor tools UI initialized (hidden by default)');
  }

  /**
   * Build and add toolbar buttons
   */
  private buildToolbarButtons(): void {
    if (!this.toolbarContainer) return;

    // Tool selection buttons
    const selectBtn = this.createToolButton('SELECT', () => {
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool: 'SELECT',
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    const terrainBtn = this.createToolButton('TERRAIN PEN', () => {
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool: 'TERRAIN',
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    const paintBtn = this.createToolButton('FOLIAGE PAINT', () => {
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool: 'PAINT',
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    const whiteboxBtn = this.createToolButton('WHITEBOX', () => {
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool: 'WHITEBOX',
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    const wallDraftBtn = this.createToolButton('DRAW WALLS', () => {
      const toolCoordinator = Engine.getEditorToolCoordinator();
      const currentMode = toolCoordinator?.getEditorMode() ?? 'OBJECT_SELECT';
      const newMode = currentMode === 'WALL_DRAFTING' ? 'OBJECT_SELECT' : 'WALL_DRAFTING';
      gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
        mode: newMode,
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    const splineDraftBtn = this.createToolButton('DRAW SPLINES', () => {
      const toolCoordinator = Engine.getEditorToolCoordinator();
      const currentMode = toolCoordinator?.getEditorMode() ?? 'OBJECT_SELECT';
      const newMode = currentMode === 'SPLINE_DRAFTING' ? 'OBJECT_SELECT' : 'SPLINE_DRAFTING';
      gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
        mode: newMode,
        reason: 'toolbar_click',
        source: 'ui',
        timestamp: Engine.time?.now?.() ?? Date.now(),
      });
    });

    // Separator
    const separator = document.createElement('div');
    separator.style.height = '1px';
    separator.style.width = '100%';
    separator.style.backgroundColor = 'rgba(0, 217, 255, 0.2)';
    separator.style.margin = '6px 0';

    // Action buttons
    const undoBtn = this.createToolButton('UNDO', () => {
      // Emit a generic action event that can be captured by the coordinator
      const event = new CustomEvent('editor:undo-requested', {
        detail: { source: 'toolbar', timestamp: Engine.time?.now?.() ?? Date.now() }
      });
      window.dispatchEvent(event);
    });

    const redoBtn = this.createToolButton('REDO', () => {
      // Emit a generic action event that can be captured by the coordinator
      const event = new CustomEvent('editor:redo-requested', {
        detail: { source: 'toolbar', timestamp: Engine.time?.now?.() ?? Date.now() }
      });
      window.dispatchEvent(event);
    });

    const saveBtn = this.createToolButton('SAVE', () => {
      // Emit a generic action event that can be captured by the coordinator
      const event = new CustomEvent('editor:save-requested', {
        detail: { source: 'toolbar', timestamp: Engine.time?.now?.() ?? Date.now() }
      });
      window.dispatchEvent(event);
    });

    // Add all buttons to toolbar
    this.toolbarContainer.appendChild(selectBtn);
    this.toolbarContainer.appendChild(paintBtn);
    this.toolbarContainer.appendChild(whiteboxBtn);
    this.toolbarContainer.appendChild(wallDraftBtn);
    this.toolbarContainer.appendChild(splineDraftBtn);
    this.toolbarContainer.appendChild(separator);
    this.toolbarContainer.appendChild(undoBtn);
    this.toolbarContainer.appendChild(redoBtn);
    this.toolbarContainer.appendChild(saveBtn);
  }

  /**
   * Create a styled tool button
   */
  private createToolButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = label;
    button.style.cssText = `
      width: 100%;
      padding: 8px 12px;
      background-color: rgba(0, 217, 255, 0.1);
      border: 1px solid rgba(0, 217, 255, 0.4);
      color: #00d9ff;
      cursor: pointer;
      font-family: 'Courier New', monospace;
      font-size: 12px;
      border-radius: 5px;
      transition: all 0.2s ease;
      pointer-events: auto;
      text-align: left;
    `;

    button.addEventListener('mouseenter', () => {
      button.style.backgroundColor = 'rgba(0, 217, 255, 0.2)';
      button.style.borderColor = 'rgba(0, 217, 255, 0.7)';
      button.style.boxShadow = '0 0 10px rgba(0, 217, 255, 0.3)';
    });

    button.addEventListener('mouseleave', () => {
      button.style.backgroundColor = 'rgba(0, 217, 255, 0.1)';
      button.style.borderColor = 'rgba(0, 217, 255, 0.4)';
      button.style.boxShadow = 'none';
    });

    button.addEventListener('click', onClick);

    return button;
  }

  /**
   * Show a status message in the toolbar
   */
  showStatus(message: string, duration: number = 3000): void {
    if (!this.toolbarContainer) return;

    const statusEl = document.createElement('div');
    statusEl.textContent = message;
    statusEl.style.cssText = `
      color: #00d9ff;
      padding: 0 10px;
      display: flex;
      align-items: center;
      opacity: 1;
      transition: opacity 0.3s ease;
    `;

    this.toolbarContainer.appendChild(statusEl);

    // Auto-remove after duration
    setTimeout(() => {
      statusEl.style.opacity = '0';
      setTimeout(() => {
        if (statusEl.parentElement) {
          this.toolbarContainer?.removeChild(statusEl);
        }
      }, 300);
    }, duration);
  }

  /**
   * Get the toolbar container element
   */
  getToolbarContainer(): HTMLDivElement | null {
    return this.toolbarContainer;
  }

  /**
   * Check if initialized
   */
  isReady(): boolean {
    return this.isInitialized;
  }

  /**
   * Show the toolbar
   */
  show(): void {
    if (this.toolbarContainer) {
      this.toolbarContainer.style.display = 'flex';
    }
  }

  /**
   * Hide the toolbar
   */
  hide(): void {
    if (this.toolbarContainer) {
      this.toolbarContainer.style.display = 'none';
    }
  }

  /**
   * Destroy the UI
   */
  destroy(): void {
    if (this.toolbarContainer && this.toolbarContainer.parentElement) {
      this.toolbarContainer.parentElement.removeChild(this.toolbarContainer);
    }
    this.isInitialized = false;
  }
}

// Singleton instance
let instance: EditorToolsUI | null = null;

export function getEditorToolsUI(): EditorToolsUI {
  if (!instance) {
    instance = new EditorToolsUI();
  }
  return instance;
}

export function initializeEditorToolsUI(): EditorToolsUI {
  const ui = getEditorToolsUI();
  ui.initialize();
  return ui;
}
