// @vitest-environment happy-dom
//
// The hub snapshot reads the window (the multiplayer runtime lives there), so
// this file needs a browser environment. The marker is EMPIRICAL — the set of
// files that fail under `--environment node` — and the hub snapshot is one of
// them.

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RenderBudgetExceededError } from '@engine/1-kernel/core/PerformanceBudgets';
import { readRuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';
import type { RuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';
import { runHubChecks } from '../../../client/src/4-runtime/diagnostics/hub/hubChecks';

/**
 * The pipeline's state, as the test drives it.
 *
 * `vi.hoisted` so the mock factory (which vitest hoists above the imports)
 * can close over it. Only the three readers are replaced; the rest of A7's
 * module stays real, so the import chain that reaches the pipeline (the
 * Engine facade → EngineBootstrapper) still works.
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
  metric: 'shadowCasters',
  value: 900,
  budget: 400,
  message: 'shadowCasters 900 is over the budget of 400',
};

describe('the hub snapshot — the render budget is machine-readable', () => {
  beforeEach(() => {
    pipelineState.active = false;
    pipelineState.failure = null;
    pipelineState.violations = [];
  });

  it('carries the budget state, with the violation', () => {
    pipelineState.active = true;
    pipelineState.violations = [VIOLATION];
    pipelineState.failure = new RenderBudgetExceededError([VIOLATION as never]);

    const snapshot = readRuntimeDiagnosticSnapshot();

    expect(snapshot.renderBudget.available).toBe(true);
    expect(snapshot.renderBudget.failed).toBe(true);
    expect(snapshot.renderBudget.violations).toEqual([VIOLATION]);
    expect(snapshot.renderBudget.message).toContain('shadowCasters 900 is over the budget of 400');
  });

  it('the budget check FAILS on a broken budget, with the violation as evidence', () => {
    pipelineState.active = true;
    pipelineState.violations = [VIOLATION];
    pipelineState.failure = new RenderBudgetExceededError([VIOLATION as never]);

    const results = runHubChecks(readRuntimeDiagnosticSnapshot());
    const budgetCheck = results.find((result) => result.id === 'r1_render_budget');

    // The check has to be IN the registry: a check that is defined but not
    // registered is a field nothing reads.
    expect(budgetCheck).toBeDefined();
    expect(budgetCheck!.status).toBe('fail');
    expect(budgetCheck!.evidence.failed).toBe(true);
    expect(JSON.stringify(budgetCheck!.evidence)).toContain('shadowCasters 900 is over the budget of 400');
  });

  it('the budget check is unknown, not pass, when no pipeline is registered', () => {
    const results = runHubChecks(readRuntimeDiagnosticSnapshot());
    const budgetCheck = results.find((result) => result.id === 'r1_render_budget');

    expect(budgetCheck).toBeDefined();
    // A budget nobody measured is not a budget that was respected.
    expect(budgetCheck!.status).toBe('unknown');
  });

  it('the budget check passes when the pipeline is inside every budget', () => {
    pipelineState.active = true;

    const results = runHubChecks(readRuntimeDiagnosticSnapshot());
    const budgetCheck = results.find((result) => result.id === 'r1_render_budget');

    expect(budgetCheck!.status).toBe('pass');
  });

  it('a snapshot without the section does not throw — a probe must not throw', () => {
    // A snapshot assembled by hand (a harness, a fixture) can lack the
    // section. A check that throws takes every OTHER check down with it,
    // which is how one missing field became seven red tests.
    const withoutSection = {
      ...readRuntimeDiagnosticSnapshot(),
      renderBudget: undefined,
    } as unknown as RuntimeDiagnosticSnapshot;

    const results = runHubChecks(withoutSection);
    const budgetCheck = results.find((result) => result.id === 'r1_render_budget');

    expect(budgetCheck).toBeDefined();
    expect(budgetCheck!.status).toBe('unknown');
    // The other checks still ran.
    expect(results.length).toBeGreaterThan(1);
  });
});
