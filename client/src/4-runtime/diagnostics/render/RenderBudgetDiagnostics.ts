/**
 * RenderBudgetDiagnostics — the diagnostics surface's reader of the render
 * pipeline's budget state.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A7 made a render budget a GATE: a dev build throws out of the pipeline's
 * render when a frame breaks a budget, and a production build records the
 * failure instead of throwing. Both bootstraps CATCH that throw and log it,
 * so the only signal anybody got was a console line.
 *
 * A console line is not a diagnostic. It is not in the debug panel, it is not
 * in the hub snapshot, no CI check can fail on it, and it is gone the moment
 * the console scrolls. A failure that is caught and logged is a failure
 * nobody sees — the swallowed-failure shape, one layer up from the fetch
 * that never reads its status.
 *
 * This module is the diagnostics side of that gate. It reads the pipeline's
 * OWN state — A7's `getActiveRenderBudgetFailure()` and
 * `getActiveRenderBudgetViolations()` — and hands it to the surfaces that
 * show things to a human or to a harness.
 *
 * ONE READER
 * ----------
 * The debug panel's line and the hub's snapshot both want this state, and
 * two readers of one mapping is two owners. The read happens HERE, once, and
 * both surfaces consume this module's view. Neither of them touches the
 * render pipeline.
 *
 * THE DEV BUILD IS VISIBLE TOO
 * ----------------------------
 * A7's pipeline records the failure BEFORE it throws, in both builds, so the
 * failure is still readable after a dev build threw. That is what makes the
 * dev build's caught throw visible at all: the throw says "something broke"
 * in the console, and this says WHICH budget broke and by how much.
 *
 * "NO PIPELINE" IS NOT "WITHIN BUDGET"
 * ------------------------------------
 * A7's readers return null / an empty list both when there is no pipeline
 * and when the last frame was inside every budget. Those are different
 * states, and a diagnostics surface that cannot tell them apart will report
 * "the budgets are fine" for a scene that was never measured — the same
 * shape as the hub's "no scene" and "zero triangles". So the availability is
 * probed separately, through the active pipeline's own config.
 */

import {
  getActivePipelineConfig,
  getActiveRenderBudgetFailure,
  getActiveRenderBudgetViolations,
} from '@engine/2-systems/render/PS1RenderingPipeline';

/** One broken budget, as a plain-data copy. */
export interface RenderBudgetViolationView {
  /** Which budget broke: draw calls, triangles, shadow casters, materials. */
  readonly metric: string;
  /** What the frame actually did. */
  readonly value: number;
  /** The ceiling it broke. */
  readonly budget: number;
  /** The pipeline's own sentence about the violation. */
  readonly message: string;
}

/** The render budget's state, as the diagnostics surfaces see it. */
export interface RenderBudgetStatus {
  /** Is a render pipeline registered at all? */
  readonly available: boolean;
  /** Did the last frame break a budget? */
  readonly failed: boolean;
  /** The failure's message, or null when nothing failed. */
  readonly message: string | null;
  /** Every budget the last frame broke. */
  readonly violations: readonly RenderBudgetViolationView[];
}

/**
 * Read the live pipeline's budget state.
 *
 * Read-only, allocation-light and safe to call when there is no pipeline.
 */
export function readRenderBudgetStatus(): RenderBudgetStatus {
  // A7's readers answer null / [] for BOTH "no pipeline" and "inside the
  // budget", so availability is probed on its own.
  if (getActivePipelineConfig() === null) {
    return { available: false, failed: false, message: null, violations: [] };
  }

  const failure = getActiveRenderBudgetFailure();
  const violations = getActiveRenderBudgetViolations();

  const views: RenderBudgetViolationView[] = violations.map((violation) => ({
    metric: violation.metric,
    value: violation.value,
    budget: violation.budget,
    message: violation.message,
  }));

  return {
    available: true,
    failed: failure !== null || views.length > 0,
    message: failure?.message ?? (views.length > 0 ? views.map((violation) => violation.message).join('; ') : null),
    violations: views,
  };
}

/**
 * The one line a human reads.
 *
 * `ok` / `FAILED: …` / `no render pipeline` — never a bare null, because
 * "no pipeline" and "within budget" must not look alike.
 */
export function formatRenderBudgetStatus(status: RenderBudgetStatus): string {
  if (!status.available) {
    return 'no render pipeline';
  }
  if (!status.failed) {
    return 'ok';
  }
  const detail = status.message ?? status.violations.map((violation) => violation.message).join('; ');
  return `FAILED: ${detail}`;
}
