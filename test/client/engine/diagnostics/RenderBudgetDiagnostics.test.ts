/**
 * A render budget that broke must be VISIBLE, not merely recorded.
 *
 * A7 made the budget a gate: a dev build throws out of the pipeline's
 * render, and both bootstraps catch the throw and log it. A console line is
 * not a diagnostic — it is not in the debug panel, no harness can fail on
 * it, and it is gone when the console scrolls. So the diagnostics surface has
 * to read the pipeline's own state and SHOW it.
 *
 * WHAT THESE CASES PIN
 * --------------------
 * 1. "No pipeline" and "inside every budget" must not look alike. A surface
 *    that cannot tell them apart reports a budget it never measured.
 * 2. The failure must carry the VIOLATION — which budget, what it did, what
 *    the ceiling was — not just "something broke".
 * 3. Every field must have a READER. The debug-panel line is the reader a
 *    human sees, and the case below drives the real binding and reads the
 *    value it returns, so removing the binding fails the test rather than
 *    leaving a field nothing reads.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RenderBudgetExceededError } from '@engine/1-kernel/core/PerformanceBudgets';
import { RuntimeDiagnosticsCoordinator } from '../../../../client/src/4-runtime/diagnostics/debug/RuntimeDiagnosticsCoordinator';
import { registerRuntimeDiagnosticsDebugBindings } from '../../../../client/src/4-runtime/diagnostics/debug/registerRuntimeDiagnosticsDebugBindings';
import { readRenderBudgetStatus, formatRenderBudgetStatus } from '../../../../client/src/4-runtime/diagnostics/render/RenderBudgetDiagnostics';
import type { DebugManager } from '../../../../client/src/4-runtime/diagnostics/debug/DebugManager';
import type { ParameterBinding } from '../../../../client/src/4-runtime/diagnostics/debug/ParameterBinding';

/**
 * The pipeline's state, as the test drives it.
 *
 * `vi.hoisted` so the mock factory (which vitest hoists above the imports)
 * can close over it. The mock replaces ONLY the three readers and keeps the
 * rest of A7's module real, so the import chain that reaches the pipeline
 * (the Engine facade → EngineBootstrapper) still works.
 */
const pipelineState = vi.hoisted(() => ({
  active: false,
  failure: null as RenderBudgetExceededError | null,
  violations: [] as ReadonlyArray<{ metric: string; value: number; budget: number; message: string }>,
}));

vi.mock('@engine/2-systems/render/PS1RenderingPipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/PS1RenderingPipeline')>();
  return {
    ...actual,
    getActivePipelineConfig: () => (pipelineState.active ? ({} as never) : null),
    getActiveRenderBudgetFailure: () => pipelineState.failure,
    getActiveRenderBudgetViolations: () => pipelineState.violations,
  };
});

const VIOLATION = {
  metric: 'drawCalls',
  value: 1200,
  budget: 1000,
  message: 'drawCalls 1200 is over the budget of 1000',
};

function buildCoordinator(): RuntimeDiagnosticsCoordinator {
  return new RuntimeDiagnosticsCoordinator({
    defaultBaseUrl: 'http://default.com',
    metricsBaseUrlOverride: null,
    multiplayerClient: {
      connected: true,
      roomId: 'room-42',
      getServerHttpBaseUrl: () => 'http://example.com',
      getProtocolDiagnostics: () => ({ recentIncoming: [] }),
    },
    renderingDiagnostics: {
      getDiagnostics: () => ({ cullEntries: 5, culledCount: 3, lastCullDurationMs: 4 }),
    },
    shouldPoll: () => false,
  });
}

/** A debug manager that records the bindings, so a test can read them back. */
class RecordingDebugManager {
  readonly registered: Array<{ group: string; binding: ParameterBinding }> = [];

  addParameter(group: string, binding: ParameterBinding): void {
    this.registered.push({ group, binding });
  }

  find(id: string): ParameterBinding | undefined {
    return this.registered.find((entry) => entry.binding.id === id)?.binding;
  }
}

function registerBindings(debugManager: RecordingDebugManager): void {
  registerRuntimeDiagnosticsDebugBindings({
    debugManager: debugManager as unknown as DebugManager,
    runtimeDiagnosticsCoordinator: buildCoordinator(),
    liveCullingSystem: { isEnabled: () => true, setEnabled: () => undefined },
    getAutoHealthChannelSync: () => true,
    setAutoHealthChannelSync: () => undefined,
    syncHealthChannels: () => undefined,
    getHealthChannelHpSummary: () => 'hp',
    getHealthChannelShieldSummary: () => 'shield',
    getHealthChannelGasSummary: () => 'gas',
    getRuntimeReplicationSampleSummary: () => 'sample',
    getRuntimeReplicationCorrelationSummary: () => 'correlation',
  });
}

describe('RenderBudgetDiagnostics — a broken budget has to be visible', () => {
  beforeEach(() => {
    pipelineState.active = false;
    pipelineState.failure = null;
    pipelineState.violations = [];
  });

  it('says there is no pipeline when none is registered', () => {
    const status = readRenderBudgetStatus();

    expect(status.available).toBe(false);
    expect(status.failed).toBe(false);
    // Never a bare null: "no pipeline" and "within budget" must not look alike.
    expect(formatRenderBudgetStatus(status)).toBe('no render pipeline');
  });

  it('reports ok when the pipeline is inside every budget', () => {
    pipelineState.active = true;

    const status = readRenderBudgetStatus();

    expect(status.available).toBe(true);
    expect(status.failed).toBe(false);
    expect(status.violations).toEqual([]);
    expect(formatRenderBudgetStatus(status)).toBe('ok');
  });

  it('carries the violation, not just "something broke"', () => {
    pipelineState.active = true;
    pipelineState.violations = [VIOLATION];
    pipelineState.failure = new RenderBudgetExceededError([VIOLATION as never]);

    const status = readRenderBudgetStatus();

    expect(status.failed).toBe(true);
    expect(status.violations).toEqual([VIOLATION]);
    expect(status.violations[0].metric).toBe('drawCalls');
    expect(status.violations[0].value).toBe(1200);
    expect(status.violations[0].budget).toBe(1000);
    expect(status.message).toContain('drawCalls 1200 is over the budget of 1000');

    const summary = formatRenderBudgetStatus(status);
    expect(summary).toContain('FAILED');
    expect(summary).toContain('drawCalls 1200 is over the budget of 1000');
  });

  it('the coordinator surfaces the failure in the rendering health warnings', () => {
    pipelineState.active = true;
    pipelineState.violations = [VIOLATION];
    pipelineState.failure = new RenderBudgetExceededError([VIOLATION as never]);

    const warnings = buildCoordinator().getRenderingHealthWarnings();

    expect(warnings.some((warning) => warning.includes('Render budget exceeded'))).toBe(true);
    expect(warnings.some((warning) => warning.includes('drawCalls 1200'))).toBe(true);
  });

  it('the coordinator stays quiet when the budget is intact', () => {
    pipelineState.active = true;

    const warnings = buildCoordinator().getRenderingHealthWarnings();

    expect(warnings.some((warning) => warning.includes('Render budget'))).toBe(false);
  });

  it('THE READER: the debug panel shows the failure, and the binding is what shows it', () => {
    pipelineState.active = true;
    pipelineState.violations = [VIOLATION];
    pipelineState.failure = new RenderBudgetExceededError([VIOLATION as never]);

    const debugManager = new RecordingDebugManager();
    registerBindings(debugManager);

    // The line an operator reads.
    const budgetLine = debugManager.find('render_budget_status');
    expect(budgetLine).toBeDefined();
    const budgetText = String(budgetLine!.get());
    expect(budgetText).toContain('FAILED');
    expect(budgetText).toContain('drawCalls 1200 is over the budget of 1000');

    // And the health line carries it too, because that list is what the
    // "suspected problems" surface reads.
    const healthLine = debugManager.find('render_culling_warnings');
    expect(healthLine).toBeDefined();
    expect(String(healthLine!.get())).toContain('Render budget exceeded');
  });

  it('the debug panel says ok, not FAILED, while the budget is intact', () => {
    pipelineState.active = true;

    const debugManager = new RecordingDebugManager();
    registerBindings(debugManager);

    expect(String(debugManager.find('render_budget_status')!.get())).toBe('ok');
  });
});
