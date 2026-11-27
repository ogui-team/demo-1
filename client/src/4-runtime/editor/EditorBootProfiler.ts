/**
 * Editor boot profiler.
 *
 * The main-menu editor path is a chain of slow, mostly-unrelated phases (lazy
 * chunk import, full runtime bootstrap, editor overlay/rebind). Nothing in that
 * chain reported how long each step took, so "opening the editor takes forever"
 * had no number attached to it and no way to tell which step was the culprit.
 *
 * This records a phase each time `markEditorBootPhase(name)` is called (the
 * duration of the phase that just ENDED), then `finishEditorBoot()` logs a
 * table and publishes the report on `window.__editorBootMetrics` for the debug
 * console / PerformanceMonitor.
 *
 * Pure timing logic only — no DOM, no Engine imports — so it is unit-testable.
 */

export interface EditorBootPhase {
  /** Name of the phase that just completed (e.g. `chunk_load`). */
  name: string;
  /** Absolute performance.now() timestamp at the phase start. */
  start: number;
  /** Duration of the phase in milliseconds. */
  durationMs: number;
}

export interface EditorBootReport {
  totalMs: number;
  phases: EditorBootPhase[];
}

interface PhaseMark {
  name: string;
  t: number;
}

declare global {
  interface Window {
    __editorBootMetrics?: EditorBootReport;
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

let marks: PhaseMark[] = [];
let completed: EditorBootPhase[] = [];
let profiling = false;

/** Begin a new editor-boot measurement window. */
export function startEditorBootProfiler(now: number = nowMs()): void {
  marks = [{ name: 'start', t: now }];
  completed = [];
  profiling = true;
}

/**
 * Record that the phase `name` just finished, from the previous mark to now.
 * No-op when no measurement window is open.
 *
 * `now` is injectable so the timing logic is deterministically testable.
 */
export function markEditorBootPhase(name: string, now: number = nowMs()): void {
  if (!profiling || marks.length === 0) return;
  const previous = marks[marks.length - 1];
  completed.push({ name, start: previous.t, durationMs: now - previous.t });
  marks.push({ name, t: now });
}

/**
 * Close the window, log the per-phase breakdown, and publish the report.
 * Returns the report (also stored on `window.__editorBootMetrics`).
 */
export function finishEditorBoot(now: number = nowMs()): EditorBootReport {
  const start = marks.length > 0 ? marks[0].t : now;
  const report: EditorBootReport = {
    totalMs: now - start,
    phases: completed.map((phase) => ({ ...phase })),
  };

  profiling = false;

  const breakdown = report.phases.map((phase) => ({
    phase: phase.name,
    ms: Number(phase.durationMs.toFixed(1)),
  }));
  console.log(`[EditorBoot] total ${report.totalMs.toFixed(0)} ms`); // console-allow: this profiler's whole output is a console timing table
  if (breakdown.length > 0) {
    console.table(breakdown); // console-allow: this profiler's whole output is a console timing table
  }

  if (typeof window !== 'undefined') {
    window.__editorBootMetrics = report;
  }

  return report;
}

/** Test helper: discard any in-flight window without publishing. */
export function resetEditorBootProfiler(): void {
  marks = [];
  completed = [];
  profiling = false;
}