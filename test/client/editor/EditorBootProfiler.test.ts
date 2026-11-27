/**
 * EditorBootProfiler — phase timing for the main-menu editor launch.
 *
 * THE BUG THIS LOCKS: "opening the editor takes forever" had no number behind
 * it. The profiler is the debug tool that turns the editor boot into a
 * per-phase breakdown, so a regression shows up as one slow phase instead of a
 * vague freeze. These tests pin the pure timing logic (deterministic via the
 * injectable clock) so the tool cannot rot into always-zero durations.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  startEditorBootProfiler,
  markEditorBootPhase,
  finishEditorBoot,
  resetEditorBootProfiler,
} from '@engine/4-runtime/editor/EditorBootProfiler';

afterEach(() => {
  resetEditorBootProfiler();
  vi.restoreAllMocks();
});

describe('EditorBootProfiler', () => {
  it('records one phase per mark with the correct durations', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'table').mockImplementation(() => {});

    startEditorBootProfiler(1000);
    markEditorBootPhase('chunk_load', 1250);
    markEditorBootPhase('runtime_bootstrap', 3400);
    markEditorBootPhase('overlay_open', 3500);
    const report = finishEditorBoot(3600);

    expect(report.phases.map((p) => p.name)).toEqual([
      'chunk_load',
      'runtime_bootstrap',
      'overlay_open',
    ]);
    expect(report.phases.map((p) => p.durationMs)).toEqual([250, 2150, 100]);
    expect(report.totalMs).toBe(2600);
  });

  it('is a no-op when no measurement window is open', () => {
    markEditorBootPhase('orphan', 500);
    const report = finishEditorBoot(600);
    expect(report.phases).toEqual([]);
    expect(report.totalMs).toBe(0);
  });

  it('reset discards an in-flight window', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    startEditorBootProfiler(0);
    markEditorBootPhase('chunk_load', 100);
    resetEditorBootProfiler();
    const report = finishEditorBoot(200);
    expect(report.phases).toEqual([]);
    expect(report.totalMs).toBe(0);
  });

  it('publishes the report on window.__editorBootMetrics', () => {
    // happy-dom is not needed: the profiler guards on `typeof window`.
    const previous = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = globalThis;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'table').mockImplementation(() => {});

    startEditorBootProfiler(0);
    markEditorBootPhase('runtime_bootstrap', 42);
    const report = finishEditorBoot(50);

    const published = (globalThis as unknown as { __editorBootMetrics?: typeof report }).__editorBootMetrics;
    expect(published).toEqual(report);
    expect(published?.phases[0].durationMs).toBe(42);

    (globalThis as { window?: unknown }).window = previous;
    delete (globalThis as { __editorBootMetrics?: unknown }).__editorBootMetrics;
  });
});