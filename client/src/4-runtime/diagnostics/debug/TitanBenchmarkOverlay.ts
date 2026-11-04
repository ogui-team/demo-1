import { gameBus, type GameEvents, type SimulationKernel } from '@engine/1-kernel/core/public-api';
import type { DummyEnemySystem } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import { BinaryTraceExporter } from '@engine/1-kernel/core/BinaryTraceExporter';
import { initializeTraceAPI } from '@engine/1-kernel/core/TraceWindowAPI';

/**
 * TITAN BENCHMARK OVERLAY — the stress harness, as touch knobs.
 *
 * WHAT CHANGED AND WHY
 * --------------------
 * The harness was written for a desktop pointer: 8px/12px-padded buttons with
 * hover-only affordances, 13px checkboxes, and a 320px panel that covered the
 * viewport it was meant to measure. It also had no way in — the boot path
 * carried a commented-out constructor call and a TODO.
 *
 * It is now:
 *
 *   1. GATED BEHIND `?bench=1` — the boot path dynamically imports it inside
 *      the flag branch, exactly like the `?test=crowd` suite. A normal boot
 *      must not import, construct, or subscribe a benchmark overlay it will
 *      never open, and the static import is gone from the boot module.
 *   2. TOUCH-ONLY AND KEYBOARD-FREE — every control is a pointer target of at
 *      least 44px on its smaller axis with `touch-action: manipulation` and
 *      no text selection, and NOTHING in this file listens for a key. The
 *      stress test is run against a live session on a tablet at least as
 *      often as at a desk, and a knob a thumb cannot hit is a knob that
 *      silently did nothing for the whole run.
 *   3. SMALL — collapsed to a single 44px FAB by default, because a benchmark
 *      overlay that covers the viewport measures itself.
 *
 * The instrumentation is unchanged: the same gameBus events, the same
 * `dummySystem.spawnArmy` call shape, the same BITE export through
 * `BinaryTraceExporter`. Only the way the harness is DRIVEN was rebuilt.
 */

/** Minimum touch target on any axis, in px. Platform guidance, not taste. */
const MIN_TOUCH_TARGET = 44;

/** Where the spawned army lands, as before. */
const ARMY_ORIGIN = { x: 16, y: 1, z: 16 };
const ARMY_SPACING = 2.0;

export class TitanBenchmarkOverlay {
  private container: HTMLDivElement | null = null;
  private body: HTMLDivElement | null = null;
  private toggleButton: HTMLButtonElement | null = null;
  private tickTimeEl: HTMLDivElement | null = null;
  private tickAvgEl: HTMLDivElement | null = null;
  private biteIndexEl: HTMLDivElement | null = null;
  private entityCountEl: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private bobButton: HTMLButtonElement | null = null;
  private ppButton: HTMLButtonElement | null = null;
  private buttons: HTMLButtonElement[] = [];
  private kernel: SimulationKernel | null = null;
  private dummySystem: DummyEnemySystem | null = null;
  private lastTickTime: number = 0;
  private tickTimeHistory: number[] = [];
  private readonly MAX_HISTORY = 60; // Last 60 frames
  private running: boolean = false;
  /** Collapsed by default: a benchmark overlay must not measure itself. */
  private expanded = false;
  private disposed = false;

  constructor() {
    this.initializeUI();
    this.subscribeToEvents();
  }

  // ─── DOM ─────────────────────────────────────────────────────────────────

  /**
   * Initialize the benchmark overlay UI.
   *
   * `onmouseover`/`onmouseout` affordances are gone: hover does not exist on
   * the device this runs on most, and a pressed state that only a mouse can
   * see is feedback a thumb never gets. The press feedback is the button's
   * `:active` background instead.
   */
  private initializeUI(): void {
    this.container = document.createElement('div');
    this.container.id = 'titan-benchmark-overlay';
    this.container.style.cssText = [
      'position:fixed',
      'top:10px',
      'right:10px',
      'z-index:9500',
      'display:flex',
      'flex-direction:column',
      'align-items:flex-end',
      'gap:6px',
      // The overlay itself must never eat a touch meant for the game.
      'pointer-events:none',
      'user-select:none',
      '-webkit-user-select:none',
      '-webkit-touch-callout:none',
    ].join(';');

    // ── The always-visible FAB: small, square, thumb-sized ─────────────────
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = 'BENCH';
    toggle.title = 'Titan benchmark harness';
    toggle.style.cssText = [
      `min-width:${MIN_TOUCH_TARGET}px`,
      `min-height:${MIN_TOUCH_TARGET}px`,
      `height:${MIN_TOUCH_TARGET}px`,
      'padding:0 12px',
      'border-radius:8px',
      'border:1px solid #00ff00',
      'background:rgba(0,20,0,0.9)',
      'color:#00ff00',
      "font:700 11px/1 'Courier New', monospace",
      'letter-spacing:0.6px',
      'box-shadow:0 0 12px rgba(0,255,0,0.25)',
      'touch-action:manipulation',
      'pointer-events:auto',
      'cursor:pointer',
    ].join(';');
    toggle.addEventListener('click', () => this.toggle());
    this.container.appendChild(toggle);
    this.toggleButton = toggle;

    // ── The expandable body ────────────────────────────────────────────────
    const body = document.createElement('div');
    body.id = 'titan-benchmark-body';
    body.style.cssText = [
      'display:none',
      'flex-direction:column',
      'gap:8px',
      'width:min(300px, 78vw)',
      'padding:12px',
      'border:1px solid #00ff00',
      'border-radius:8px',
      'background:rgba(10,16,10,0.95)',
      "font:12px/1.45 'Courier New', monospace",
      'color:#00ff00',
      'box-shadow:0 0 20px rgba(0,255,0,0.25)',
      'pointer-events:auto',
      'touch-action:manipulation',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = '⚡ TITAN BENCHMARK';
    title.style.cssText = 'font-weight:bold;border-bottom:1px solid #00ff00;padding-bottom:6px;letter-spacing:1px;';
    body.appendChild(title);

    // Metrics display — same fields as before, held by reference instead of
    // being re-queried by id on every tick.
    const metrics = document.createElement('div');
    metrics.id = 'titan-metrics';
    metrics.style.cssText = 'padding:8px;background:rgba(0,255,0,0.05);border-left:2px solid #00ff00;min-height:80px;display:flex;flex-direction:column;gap:2px;';

    const tickTime = document.createElement('div');
    tickTime.id = 'tick-time';
    tickTime.textContent = 'Kernel Tick: -- ms';
    const tickAvg = document.createElement('div');
    tickAvg.id = 'tick-avg';
    tickAvg.textContent = 'Avg Tick: -- ms';
    const biteIndex = document.createElement('div');
    biteIndex.id = 'bite-index';
    biteIndex.textContent = 'BITE Index: -- / 300';
    const entityCount = document.createElement('div');
    entityCount.id = 'entity-count';
    entityCount.textContent = 'Entities: 0';
    metrics.append(tickTime, tickAvg, biteIndex, entityCount);
    body.appendChild(metrics);
    this.tickTimeEl = tickTime;
    this.tickAvgEl = tickAvg;
    this.biteIndexEl = biteIndex;
    this.entityCountEl = entityCount;

    // ── Spawn presets: 100 / 500 / 1000 ────────────────────────────────────
    // The old UI offered exactly one army size. The stress test's actual
    // questions are "what does 1 000 creeps cost" and "where does it fall
    // over", so the presets are the control now — each a 44px target in a row.
    const spawnRow = document.createElement('div');
    spawnRow.style.cssText = 'display:flex;gap:6px;';
    for (const count of [100, 500, 1000]) {
      spawnRow.appendChild(this.makeButton(
        `SPAWN ${count}`,
        () => this.spawnArmy(count),
        '#00ff00',
        'rgba(0,255,0,0.10)',
      ));
    }
    body.appendChild(spawnRow);

    // ── Toggles as buttons, not checkboxes ─────────────────────────────────
    // A 13px native checkbox is not a touch target. A toggle button with a
    // pressed state is, and it says what it does on its face.
    const toggleRow = document.createElement('div');
    toggleRow.style.cssText = 'display:flex;gap:6px;';
    const bobButton = this.makeButton(
      'IDLE BOB',
      () => this.toggleIdleBob(),
      '#00ff00',
      'rgba(0,255,0,0.10)',
    );
    const ppButton = this.makeButton(
      'POST FX',
      () => this.togglePostProcessing(),
      '#0064ff',
      'rgba(0,100,255,0.1)',
    );
    toggleRow.append(bobButton, ppButton);
    body.appendChild(toggleRow);
    this.bobButton = bobButton;
    this.ppButton = ppButton;
    // Declare both toggles' initial state on their faces: an undeclared
    // pressed state is a toggle whose first press reads as "already on".
    this.setPressed(bobButton, false);
    this.setPressed(ppButton, true);

    // ── Export ─────────────────────────────────────────────────────────────
    const exportRow = document.createElement('div');
    exportRow.style.cssText = 'display:flex;gap:6px;';
    exportRow.appendChild(this.makeButton(
      'EXPORT BITE',
      () => this.exportTrace(),
      '#0064ff',
      'rgba(0,100,255,0.1)',
    ));
    body.appendChild(exportRow);

    const status = document.createElement('div');
    status.id = 'titan-status';
    status.style.cssText = 'padding-top:6px;border-top:1px solid #00ff00;font-size:11px;opacity:0.85;min-height:16px;';
    status.textContent = 'Ready...';
    body.appendChild(status);
    this.statusEl = status;

    this.container.appendChild(body);
    this.body = body;
    document.body.appendChild(this.container);
  }

  /** A panel button sized for a thumb, registered for disposal. */
  private makeButton(label: string, onClick: () => void, border: string, background: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = [
      // The floor applies to the SMALLEST axis: a row of three presets still
      // has to be hittable, and a stress run is ruined by a mis-tap far more
      // easily than by a slightly wide button.
      `min-height:${MIN_TOUCH_TARGET}px`,
      'min-width:56px',
      'flex:1',
      'padding:8px 10px',
      'border-radius:6px',
      `border:1px solid ${border}`,
      'background:' + background,
      'color:' + border,
      "font:700 10px/1.1 'Courier New', monospace",
      'letter-spacing:0.5px',
      'touch-action:manipulation',
      'pointer-events:auto',
      'cursor:pointer',
    ].join(';');
    button.addEventListener('click', onClick);
    this.buttons.push(button);
    return button;
  }

  /** Reflect a toggle's state on its face (and for tests). */
  private setPressed(button: HTMLButtonElement | null, pressed: boolean): void {
    if (!button) return;
    button.dataset['pressed'] = pressed ? 'true' : 'false';
    button.style.opacity = pressed ? '1' : '0.55';
  }

  /** Expand/collapse the body. Pointer-driven; there is no key for this. */
  private toggle(): void {
    this.expanded = !this.expanded;
    if (this.body) {
      this.body.style.display = this.expanded ? 'flex' : 'none';
    }
    if (this.toggleButton) {
      this.toggleButton.textContent = this.expanded ? 'BENCH ▾' : 'BENCH';
    }
  }

  /** Whether the harness body is open. For tests and for the console. */
  isExpanded(): boolean {
    return this.expanded;
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  private subscribeToEvents(): void {
    gameBus.on('KERNEL_TICK_TIME', (data: GameEvents['KERNEL_TICK_TIME']) => {
      this.onKernelTickTime(data);
    });

    gameBus.on('BITE_FRAME_RECORDED', (data: GameEvents['BITE_FRAME_RECORDED']) => {
      this.onBiteFrameRecorded(data);
    });

    gameBus.on('DUMMY_ARMY_SPAWNED', (data: GameEvents['DUMMY_ARMY_SPAWNED']) => {
      this.onArmySpawned(data);
    });
  }

  /**
   * Set kernel and system references for control
   */
  setKernel(kernel: SimulationKernel): void {
    this.kernel = kernel;
    initializeTraceAPI(kernel); // Enable window.exportTrace()
  }

  /**
   * Set dummy enemy system for spawn control
   */
  setDummyEnemySystem(system: DummyEnemySystem): void {
    this.dummySystem = system;
  }

  /**
   * Spawn an army of `count` entities. Same origin, spacing and call shape as
   * the original 500-entity spawn — only the count is now a parameter.
   */
  private spawnArmy(count: number): void {
    if (!this.dummySystem) {
      console.error('[TitanBenchmark] DummyEnemySystem not initialized');
      this.setStatus('DummyEnemySystem not initialized');
      return;
    }

    this.setStatus(`Spawning ${count} entities...`);

    const startTime = performance.now();
    const handles = this.dummySystem.spawnArmy(count, ARMY_ORIGIN, ARMY_SPACING);
    const elapsed = performance.now() - startTime;

    this.setStatus(`Spawned ${handles.length} entities in ${elapsed.toFixed(1)}ms`);

    // Enable idle-bob for maximum flux
    if (this.dummySystem.setIdleBobActive) {
      this.dummySystem.setIdleBobActive(true);
      this.setPressed(this.bobButton, true);
    }

    this.running = true;
    this.tickTimeHistory = [];
  }

  /**
   * Export BITE trace buffer
   */
  private exportTrace(): void {
    if (!this.kernel) {
      console.error('[TitanBenchmark] Kernel not initialized');
      this.setStatus('Kernel not initialized');
      return;
    }

    this.setStatus('Exporting trace...');

    BinaryTraceExporter.exportTrace(this.kernel);

    this.setStatus(`Trace exported (${(this.kernel.getBiteBuffer().byteLength / 1024).toFixed(0)}KB)`);
  }

  /**
   * Toggle Idle-Bob animation.
   *
   * A toggle rather than a setter, because the button owns the pressed state
   * and the old `setIdleBobActive(checked)` call site had no way to ask the
   * system what the state currently is.
   */
  private toggleIdleBob(): void {
    if (!this.dummySystem?.setIdleBobActive) return;
    const next = this.bobButton?.dataset['pressed'] !== 'true';
    this.dummySystem.setIdleBobActive(next);
    this.setPressed(this.bobButton, next);
  }

  /**
   * Toggle Post-Processing effects globally
   */
  private togglePostProcessing(): void {
    const Engine = (window as any).Engine;
    if (Engine && Engine.setEnginePostProcessingEnabled) {
      const next = this.ppButton?.dataset['pressed'] !== 'true';
      Engine.setEnginePostProcessingEnabled(next);
      this.setPressed(this.ppButton, next);
      console.log(`[TITAN] Post-Processing: ${next ? 'ENABLED' : 'DISABLED'}`);
    }
  }

  // ─── Metrics ─────────────────────────────────────────────────────────────

  private onKernelTickTime(data: any): void {
    const tickTime = data.ms ?? 0;
    this.lastTickTime = tickTime;
    this.tickTimeHistory.push(tickTime);

    if (this.tickTimeHistory.length > this.MAX_HISTORY) {
      this.tickTimeHistory.shift();
    }

    this.updateMetricsDisplay();
  }

  private onBiteFrameRecorded(data: any): void {
    const frameIndex = data.frameIndex ?? 0;
    if (this.biteIndexEl) {
      this.biteIndexEl.textContent = `BITE Index: ${frameIndex} / 300`;
    }
  }

  private onArmySpawned(data: any): void {
    const count = data.count ?? 0;
    if (this.entityCountEl) {
      this.entityCountEl.textContent = `Entities: ${count}`;
    }
  }

  private updateMetricsDisplay(): void {
    if (this.tickTimeEl) {
      this.tickTimeEl.textContent = `Kernel Tick: ${this.lastTickTime.toFixed(2)} ms`;
    }

    if (this.tickAvgEl && this.tickTimeHistory.length > 0) {
      const avg =
        this.tickTimeHistory.reduce((a, b) => a + b, 0) / this.tickTimeHistory.length;
      this.tickAvgEl.textContent = `Avg Tick: ${avg.toFixed(2)} ms`;

      // Color warning if avg > 1.5ms
      this.tickAvgEl.style.color = avg > 1.5 ? '#ff6600' : '#00ff00';
    }
  }

  /**
   * Show status message
   */
  setStatus(message: string): void {
    if (this.statusEl) this.statusEl.textContent = message;
  }

  // ─── Teardown ────────────────────────────────────────────────────────────

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const button of this.buttons) {
      button.remove();
    }
    this.buttons = [];
    if (this.container?.parentElement) {
      this.container.parentElement.removeChild(this.container);
    }
    this.container = null;
    this.body = null;
    this.toggleButton = null;
    this.bobButton = null;
    this.ppButton = null;
    this.statusEl = null;
    this.tickTimeEl = null;
    this.tickAvgEl = null;
    this.biteIndexEl = null;
    this.entityCountEl = null;
  }
}
