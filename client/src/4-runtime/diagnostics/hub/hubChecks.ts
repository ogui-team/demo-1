/**
 * 4-runtime/diagnostics/hub/hubChecks.ts
 *
 * Phase 2 — Invariant Checks (pure functions, zero engine dependency).
 *
 * Ports the passive state-test stages of the scorecards (f0–f5 clock/loop
 * sanity, m10 input-routing evidence) as pure (snapshot) => CheckResult[]
 * evaluators. These are fully deterministic and unit-testable in isolation.
 *
 * Distinction per review directive:
 * - INVARIANT checks only: pure state assertions over a snapshot.
 * - SEQUENCE checks (active stimulus, latency, movement deltas) remain the
 *   job of the Playwright harnesses — the hub never synthesizes key events
 *   into the live loop by itself.
 */

import type { RuntimeDiagnosticSnapshot } from './hubSnapshot';

export type CheckStatus = 'pass' | 'fail' | 'unknown';

export interface CheckResult {
  readonly id: string;
  readonly label: string;
  readonly status: CheckStatus;
  readonly evidence: Readonly<Record<string, unknown>>;
}

export interface DeltaSample {
  /** Previous snapshot captured by the poller (older). */
  readonly before: RuntimeDiagnosticSnapshot;
  /** Current snapshot (newer). */
  readonly after: RuntimeDiagnosticSnapshot;
  /** Observed wall-clock delta between the two captures, ms. */
  readonly elapsedMs: number;
}

type Check = (snapshot: RuntimeDiagnosticSnapshot) => CheckResult;

const check = (
  id: string,
  label: string,
  evaluate: (snapshot: RuntimeDiagnosticSnapshot) => { status: CheckStatus; evidence: Record<string, unknown> },
): Check => (snapshot) => ({ id, label, ...evaluate(snapshot) });

/**
 * The determinism shim stamps a flag on the global scope (see
 * `DeterminismShim`). Read it through `globalThis`, not `window`: this module
 * is deliberately pure and runs under the node test environment too, where
 * `window` is undefined and the clock checks would throw rather than report.
 */
interface DeterminismShimGlobal {
  __DETERMINISM_SHIM_ACTIVE__?: boolean;
}

function isDeterminismShimActive(): boolean {
  return (globalThis as DeterminismShimGlobal).__DETERMINISM_SHIM_ACTIVE__ === true;
}

// ── f1: loop liveness ────────────────────────────────────────────────────────

const loopRunning: Check = check('f1_loop_running', 'Game loop advances frames (frameIndex > 0)', (s) => {
  const frameIndex = s.loop.frameIndex;
  return {
    status: frameIndex === null ? 'unknown' : frameIndex > 0 ? 'pass' : 'fail',
    evidence: { frameIndex, loopRunning: s.loop.running },
  };
});

// ── f3/f4: determinism clock liveness (regression guard for the frozen-at-0 bug) ─

const engineClockAdvances: Check = check('f3_engine_clock', 'Engine.time.now() is frozen by the determinism shim (expected)', (s) => {
  const now = s.clock.engineTimeNow;
  const shimActive = isDeterminismShimActive();
  return {
    status: now === null ? 'unknown' : (shimActive || now > 1_577_836_800_000) ? 'pass' : 'fail',
    evidence: { engineTimeNow: now, determinismShimActive: shimActive },
  };
});

const dateClockAdvances: Check = check('f4_date_clock', 'Date.now() follows the determinism shim (expected)', (s) => {
  const now = s.clock.dateNow;
  const shimActive = isDeterminismShimActive();
  return {
    status: now === null ? 'unknown' : (shimActive || now > 1_577_836_800_000) ? 'pass' : 'fail',
    evidence: { dateNow: now, determinismShimActive: shimActive },
  };
});

// ── input routing invariants (m10 evidence class) ───────────────────────────

const inputRouterWired: Check = check('m10_router_wired', 'InputRouter exposes diagnostics and a PlayController route', (s) => {
  const hasContext = s.input.context !== null;
  const hasPlayController = s.input.hasPlayController === true;
  return {
    status: hasContext && hasPlayController ? 'pass' : 'fail',
    evidence: {
      context: s.input.context,
      hasPlayController: s.input.hasPlayController,
      inputEnabled: s.input.inputEnabled,
      inputGateRemainingMs: s.input.inputGateRemainingMs,
    },
  };
});

const playControllerReady: Check = check('m10_controller_ready', 'PlayController enabled and bound to an entity', (s) => {
  const enabled = s.input.playControllerEnabled === true;
  const bound = s.input.playControllerBoundEntityId !== null;
  return {
    // In the menu (not yet in game) the controller is legitimately idle:
    // unknown rather than fail, so the Tests tab stays honest.
    status: s.boot.appState === 'in_game'
      ? (enabled && bound ? 'pass' : 'fail')
      : 'unknown',
    evidence: {
      appState: s.boot.appState,
      playControllerEnabled: s.input.playControllerEnabled,
      boundEntityId: s.input.playControllerBoundEntityId,
    },
  };
});

// ── network/session invariants (m2-class evidence) ───────────────────────────

const networkSessionHealthy: Check = check('m2_session_state', 'Multiplayer client state consistent with app state', (s) => {
  if (!s.network.mpRuntimeExposed) {
    return { status: 'unknown', evidence: { mpRuntimeExposed: false } };
  }
  // Offline session (freeplay/local boot): no playerId was ever assigned,
  // so no multiplayer contract exists — connected=false is the correct
  // state, not a failure. The m2 evidence class only applies once a
  // session was requested (playerId present).
  if (!s.network.playerId) {
    return { status: 'unknown', evidence: { offlineSession: true, connected: s.network.connected, appState: s.boot.appState } };
  }
  const connected = s.network.connected === true;
  const inGame = s.network.inGame === true;
  const appState = s.boot.appState;
  const expected = appState === 'in_game' ? connected && inGame : true;
  return {
    status: expected ? 'pass' : 'fail',
    evidence: { connected, inGame, appState, playerId: s.network.playerId },
  };
});

const snapshotsFlowing: Check = check('m6_snapshot_flow', 'Authoritative snapshots flowing (incoming packet rate > 0)', (s) => {
  const rate = s.network.packetsInPerSec;
  if (!s.network.mpRuntimeExposed || !s.network.connected) {
    return { status: 'unknown', evidence: { connected: s.network.connected } };
  }
  return {
    status: rate === null ? 'unknown' : rate > 0 ? 'pass' : 'fail',
    evidence: { packetsInPerSec: rate, pingMs: s.network.pingMs },
  };
});

// ── entity sanity (m7-class evidence) ────────────────────────────────────────

const entitiesSpawned: Check = check('m7_entities', 'Entities present (spawn pipeline ran)', (s) => {
  const count = s.entities.count;
  return {
    status: count === null ? 'unknown' : count > 0 ? 'pass' : 'fail',
    evidence: { entityCount: count },
  };
});

// ── delta checks (need two snapshots; the UI poller supplies them) ──────────

export function checkFrameAdvance(delta: DeltaSample): CheckResult {
  const before = delta.before.loop.frameIndex;
  const after = delta.after.loop.frameIndex;
  const advanced = before !== null && after !== null ? after - before : null;
  return {
    id: 'f1_frame_advance',
    label: 'Frames advance between snapshots (loop not stalled)',
    status: advanced === null ? 'unknown' : advanced > 0 ? 'pass' : 'fail',
    evidence: { framesAdvanced: advanced, elapsedMs: delta.elapsedMs },
  };
}

export function checkClockAdvance(delta: DeltaSample): CheckResult {
  const engineAdvanced = bothNotNull(delta.before.clock.engineTimeNow, delta.after.clock.engineTimeNow)
    ? (delta.after.clock.engineTimeNow as number) - (delta.before.clock.engineTimeNow as number)
    : null;
  const dateAdvanced = bothNotNull(delta.before.clock.dateNow, delta.after.clock.dateNow)
    ? (delta.after.clock.dateNow as number) - (delta.before.clock.dateNow as number)
    : null;
  const ok = engineAdvanced !== null && dateAdvanced !== null && engineAdvanced > 0 && dateAdvanced > 0;
  return {
    id: 'f3_f4_clock_advance',
    label: 'Engine.time.now() and Date.now() advance between snapshots',
    status: engineAdvanced === null || dateAdvanced === null ? 'unknown' : ok ? 'pass' : 'fail',
    evidence: { engineTimeAdvancedMs: engineAdvanced, dateNowAdvancedMs: dateAdvanced },
  };
}

function bothNotNull(a: number | null, b: number | null): boolean {
  return a !== null && b !== null;
}

// ── render budget (the pipeline's own gate) ───────────────────────────────────

/**
 * The render budget, as a check.
 *
 * A dev build FAILS on a broken budget — the pipeline throws out of its
 * render — and both bootstraps catch and log the throw, so a harness had no
 * way to see it. This check is the machine-readable half of the diagnostics
 * surface: it FAILS on the same event, with the violation as evidence.
 *
 * `unknown` when no pipeline is registered: a budget nobody measured is not
 * a budget that was respected.
 */
const renderBudgetRespected: Check = check('r1_render_budget', 'Render budgets respected (no budget failure)', (s) => {
  const budget = s.renderBudget;
  // A probe must not throw. A snapshot assembled by hand (a harness, a test
  // fixture) can lack the section, and a check that throws takes every other
  // check down with it.
  if (!budget || !budget.available) {
    return { status: 'unknown', evidence: { available: false } };
  }
  return {
    status: budget.failed ? 'fail' : 'pass',
    evidence: {
      failed: budget.failed,
      message: budget.message,
      violations: budget.violations,
    },
  };
});

// ── registry ────────────────────────────────────────────────────────────────

/** All single-snapshot invariant checks, order = display order. */
export const HUB_CHECKS: readonly Check[] = [
  loopRunning,
  engineClockAdvances,
  dateClockAdvances,
  inputRouterWired,
  playControllerReady,
  networkSessionHealthy,
  snapshotsFlowing,
  entitiesSpawned,
  renderBudgetRespected,
];

/** Evaluate all single-snapshot checks. Pure: same snapshot in, same results out. */
export function runHubChecks(snapshot: RuntimeDiagnosticSnapshot): CheckResult[] {
  return HUB_CHECKS.map((evaluate) => evaluate(snapshot));
}
