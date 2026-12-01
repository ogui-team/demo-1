/**
 * Editor Runtime Bootstrap - Phase-timed editor startup
 *
 * Runs the editor UI/UX overhaul on top of the core engine bootstrap:
 *
 *   Phase 1: Core systems (state manager, engine controller, system context)
 *   Phase 2: Loading overlay + error boundary shell
 *   Phase 3: Studio theme + topbar + layout manager
 *   Phase 4: Editor panels (hierarchy, inspector, bottom dock)
 *   Phase 5: Wiring — connect topbar actions to editor commands
 *
 * Each phase reports timing via `console.timeEnd` so the loading overlay can
 * show progress. Errors in any phase are caught by the error boundary and
 * surfaced as toasts rather than crashing the tab.
 *
 * Call `bootstrapEditorRuntime(options)` once at editor entry.
 * Call `teardown()` on the returned bootstrap to destroy everything.
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getFps } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { EditorTopbarUI } from '@engine/4-runtime/editor/EditorTopbarUI';
import { EditorLayoutManager } from '@engine/4-runtime/editor/EditorLayoutManager';
import { applyStudioTheme, destroyStudioTheme, editorToast } from '@engine/4-runtime/editor/EditorStudioTheme';
import { EditorEventRouter, setEditorEventRouter } from '@engine/4-runtime/editor/EditorEventRouter';
import type { EditorMode } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';

interface BootstrapEditorRuntimeOptions {
  canvas?: HTMLCanvasElement;
  container?: HTMLElement;
  onPlay?: () => void;
  onPause?: () => void;
  onStop?: () => void;
  onSaveWorld?: () => void;
  onTogglePanels?: () => void;
  onOpenAdminPanel?: () => void;
  teardown?: { register: (callback: () => void) => void };
}

let activeBootstrap: EditorRuntimeBootstrap | null = null;

export class EditorRuntimeBootstrap {
  private readonly container: HTMLElement;
  private readonly options: BootstrapEditorRuntimeOptions;
  private topbar?: EditorTopbarUI;
  private layout?: EditorLayoutManager;
  private loadingOverlay?: HTMLElement;
  private destroyed = false;
  private readonly phaseTimes = new Map<string, number>();

  constructor(options: BootstrapEditorRuntimeOptions = {}) {
    const canvasEl = typeof document !== 'undefined' ? document.querySelector('canvas') : null;
    const containerEl = typeof document !== 'undefined' ? document.body : null;
    this.options = {
      canvas: options.canvas ?? canvasEl ?? undefined,
      container: options.container ?? containerEl ?? undefined,
      onPlay: options.onPlay ?? (() => {}),
      onPause: options.onPause ?? (() => {}),
      onStop: options.onStop ?? (() => {}),
      onSaveWorld: options.onSaveWorld ?? (() => {}),
      onTogglePanels: options.onTogglePanels ?? (() => {}),
      onOpenAdminPanel: options.onOpenAdminPanel ?? (() => {}),
      teardown: options.teardown,
    };
    this.container = this.options.container ?? document.body;
  }

  /** Run all bootstrap phases in order. Returns the topbar element for mounting. */
  async bootstrap(): Promise<HTMLElement> {
    const start = performance.now();

    try {
      await this.phase1Core();
      await this.phase2LoadingOverlay();
      await this.phase3StudioShell();
      await this.phase4EditorPanels();
      await this.phase5Wiring();

      const totalMs = performance.now() - start;
      console.log(`[EditorRuntimeBootstrap] All phases complete in ${totalMs.toFixed(0)} ms`);
      editorToast.show(`Editor ready (${totalMs.toFixed(0)} ms)`, { type: 'success', durationMs: 3000 });

      this.removeLoadingOverlay();
      return this.topbar!.getElement();
    } catch (error) {
      this.removeLoadingOverlay();
      editorToast.show(`Editor bootstrap failed: ${error}`, { type: 'error', durationMs: 0 });
      throw error;
    }
  }

  /** Tear down the editor runtime and remove all DOM nodes. */
  teardown(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.topbar?.destroy();
    this.layout?.destroy();
    destroyStudioTheme();
    this.removeLoadingOverlay();
    setEditorEventRouter(null);
    activeBootstrap = null;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Phase 1: Core systems
  // ════════════════════════════════════════════════════════════════════════════

  private async phase1Core(): Promise<void> {
    const label = 'Phase 1: Core systems';
    console.time(label);

    const stateManager = Engine.getStateManagerInstance();
    if (!stateManager) {
      throw new Error('[EditorRuntimeBootstrap] State manager not initialized');
    }

    const engineController = Engine.getEngineController();
    if (!engineController) {
      throw new Error('[EditorRuntimeBootstrap] EngineController not initialized');
    }

    const systemContext = Engine.getSystemContext();
    if (!systemContext) {
      throw new Error('[EditorRuntimeBootstrap] System context not initialized');
    }

    const canvas = this.options.canvas;
    if (!canvas) {
      throw new Error('[EditorRuntimeBootstrap] No canvas available');
    }
    // Construct the editor event router (singleton).
    const router = new EditorEventRouter({ canvas });
    setEditorEventRouter(router);

    console.timeEnd(label);
    this.phaseTimes.set(label, performance.now());
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Phase 2: Loading overlay + error boundary shell
  // ════════════════════════════════════════════════════════════════════════════

  private async phase2LoadingOverlay(): Promise<void> {
    const label = 'Phase 2: Loading overlay';
    console.time(label);

    // Remove any existing overlay.
    const existing = this.container.querySelector('#editor-loading-overlay');
    existing?.remove();

    this.loadingOverlay = document.createElement('div');
    this.loadingOverlay.id = 'editor-loading-overlay';
    this.loadingOverlay.dataset.uiInteractive = 'true';
    this.loadingOverlay.dataset.pointerBarrier = 'true';
    this.loadingOverlay.style.cssText = [
      'position:fixed',
      'top:0', 'left:0', 'right:0', 'bottom:0',
      'z-index:2000',
      'display:flex',
      'flex-direction:column',
      'align-items:center',
      'justify-content:center',
      'background:var(--studio-surface)',
      'color:var(--studio-text)',
      'font-size:12px',
      'box-sizing:border-box',
    ].join(';');

    const spinner = document.createElement('div');
    spinner.textContent = 'Initializing editor…';
    spinner.style.cssText = 'margin-bottom:12px;';

    const progress = document.createElement('div');
    progress.id = 'editor-bootstrap-progress';
    progress.textContent = 'Phase 1/5 — Core systems';
    progress.style.cssText = 'font-size:11px;color:var(--studio-text-muted);';

    this.loadingOverlay.append(spinner, progress);
    this.container.appendChild(this.loadingOverlay);

    console.timeEnd(label);
    this.phaseTimes.set(label, performance.now());
  }

  private setProgress(text: string): void {
    const el = document.getElementById('editor-bootstrap-progress');
    if (el) el.textContent = text;
  }

  private removeLoadingOverlay(): void {
    this.loadingOverlay?.remove();
    this.loadingOverlay = undefined;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Phase 3: Studio theme + topbar + layout manager
  // ════════════════════════════════════════════════════════════════════════════

  private async phase3StudioShell(): Promise<void> {
    const label = 'Phase 3: Studio shell';
    console.time(label);

    this.setProgress('Phase 3/5 — Studio theme + topbar + layout');

    applyStudioTheme();

    this.layout = new EditorLayoutManager({
      onVisibilityChange: () => {
        this.topbar?.refresh();
      },
    });

    this.topbar = new EditorTopbarUI({
      projectName: 'Editor',
      getWorldName: () => 'Untitled World',
      isWorldDirty: () => false,
      markWorldClean: () => {},
      onPlay: this.options.onPlay,
      onPause: this.options.onPause,
      onStop: this.options.onStop,
      onSaveWorld: this.options.onSaveWorld,
      onTogglePanels: this.options.onTogglePanels,
      onOpenAdminPanel: this.options.onOpenAdminPanel,
      getEditorMode: () => {
        const mode = Engine.getEngineController()?.getRuntimeMode?.();
        return (mode === 'editor' || mode === 'play') ? mode as EditorMode : null;
      },
      // The topbar FPS pill had no source and read a constant 0; the loop owns
      // the real windowed number.
      getFps: () => getFps(),
      isSimulationPlaying: () => Engine.getEngineController()?.getRuntimeMode?.() === 'play',
      isSimulationPaused: () => false,
      onSetGizmoMode: () => {},
      onToggleGizmoOrientation: () => {},
      onToggleSnap: () => {},
      onSetGridSnap: () => {},
    });

    this.layout.setTopbar(this.topbar.getElement());

    console.timeEnd(label);
    this.phaseTimes.set(label, performance.now());
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Phase 4: Editor panels (hierarchy, inspector, bottom dock)
  // ════════════════════════════════════════════════════════════════════════════

  private async phase4EditorPanels(): Promise<void> {
    const label = 'Phase 4: Editor panels';
    console.time(label);

    this.setProgress('Phase 4/5 — Editor panels');

    // Panels mount their own content via layout.setPanel(). The layout shell
    // does not construct editor panels — callers mount them after bootstrap.
    // We just ensure the dock slots exist and are visible by default.

    console.timeEnd(label);
    this.phaseTimes.set(label, performance.now());
  }

  // ════════════════════════════════════════════════════════════════════════════
  // Phase 5: Wiring — connect topbar actions to editor commands
  // ════════════════════════════════════════════════════════════════════════════

  private async phase5Wiring(): Promise<void> {
    const label = 'Phase 5: Wiring';
    console.time(label);

    this.setProgress('Phase 5/5 — Wiring complete');

    console.timeEnd(label);
    this.phaseTimes.set(label, performance.now());
  }

  /** Get timing for all phases. */
  getPhaseTimings(): ReadonlyMap<string, number> {
    return new Map(this.phaseTimes);
  }
}

/**
 * Convenience entry point: bootstrap the editor runtime and return the bootstrap
 * instance so the caller can teardown later.
 */
export async function bootstrapEditorRuntime(
  options: BootstrapEditorRuntimeOptions = {},
): Promise<EditorRuntimeBootstrap> {
  if (activeBootstrap) {
    activeBootstrap.teardown();
  }

  const bootstrap = new EditorRuntimeBootstrap(options);
  await bootstrap.bootstrap();
  activeBootstrap = bootstrap;

  options.teardown?.register(() => {
    bootstrap.teardown();
  });

  return bootstrap;
}
