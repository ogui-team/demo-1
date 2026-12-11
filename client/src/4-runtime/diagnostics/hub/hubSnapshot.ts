/**
 * 4-runtime/diagnostics/hub/hubSnapshot.ts
 *
 * Phase 1 — Engine Snapshot Contract & Isolation.
 *
 * Pure passive extraction over the official Engine facade. This module
 * consolidates the probe logic that until now lived duplicated inside
 * scripts/fps-scorecard.mjs (LOOP_PROBE, METRICS_PROBE) and
 * scripts/multiplayer-scorecard.mjs (MP_STATE_PROBE).
 *
 * Hard constraints (review directives):
 * - NO direct access to internal engine subsystems. Reads go exclusively
 *   through the Engine facade / read-only getters. No `(engine as any).x`.
 * - NO caching of engine entities — only scalars, enums and structured
 *   copies of metrics. No engine object references leave this module.
 * - NO event listeners, NO interval loops. Strictly on-demand when called.
 * - All returned fields readonly so consumers cannot mutate engine state
 *   through the snapshot (accidental or otherwise).
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getGameLoopStats, isGameLoopRunning } from '@engine/4-runtime/runtime/foundation/GameLoop';
import {
  readRenderBudgetStatus,
  type RenderBudgetViolationView,
} from '@engine/4-runtime/diagnostics/render/RenderBudgetDiagnostics';

export interface RuntimeDiagnosticSnapshot {
  readonly capturedAt: string;
  readonly boot: {
    readonly engineExposed: boolean;
    readonly appState: string | null;
    readonly lifecyclePhase: string | null;
  };
  readonly loop: {
    readonly running: boolean | null;
    readonly frameIndex: number | null;
    readonly fps: number | null;
    readonly lastFrameMs: number | null;
    readonly lastUpdateMs: number | null;
    readonly lastRenderMs: number | null;
    readonly droppedFrameCount: number | null;
    readonly deltaTime: number | null;
  };
  readonly clock: {
    readonly engineTimeNow: number | null;
    readonly dateNow: number | null;
    readonly determinismShimActive: boolean;
  };
  readonly input: {
    readonly context: string | null;
    readonly inputEnabled: boolean | null;
    readonly inputGateRemainingMs: number | null;
    readonly pointerLocked: boolean | null;
    readonly hasPlayController: boolean | null;
    readonly playControllerEnabled: boolean | null;
    readonly playControllerBoundEntityId: string | null;
    readonly pressedKeyCount: number | null;
    /** Lifetime keydown ingestion counter — survives key-up (m10 evidence). */
    readonly totalKeyDownCount: number | null;
  };
  readonly network: {
    readonly mpRuntimeExposed: boolean;
    readonly connected: boolean | null;
    readonly inGame: boolean | null;
    readonly playerId: string | null;
    readonly roomId: string | null;
    readonly pingMs: number | null;
    readonly packetsInPerSec: number | null;
    readonly packetsOutPerSec: number | null;
  };
  readonly entities: {
    readonly count: number | null;
  };
  readonly performance: {
    /** CPU frame cost from the runtime metrics reporter (controlTower). */
    readonly cpuFrameAvgMs: number | null;
    readonly cpuFramePeakMs: number | null;
    readonly frameTimeAvgMs: number | null;
    readonly frameTimePeakMs: number | null;
  };
  readonly resourceUsage: {
    readonly jsHeapMb: number | null;
  };
  /**
   * The render budget's state.
   *
   * A dev build FAILS on a render budget — the pipeline throws — and both
   * bootstraps catch and log that throw, so the only trace of it is a console
   * line. A harness that reads the snapshot can see it here instead, and the
   * `r1_render_budget` check can fail on it.
   *
   * `available` is separate from `failed` on purpose: "no pipeline" and
   * "inside every budget" are different states, and a check that cannot tell
   * them apart reports a budget it never measured.
   */
  readonly renderBudget: {
    readonly available: boolean;
    readonly failed: boolean;
    readonly message: string | null;
    readonly violations: readonly RenderBudgetViolationView[];
  };
  /**
   * Live per-frame render counters (draw calls, triangles) and the renderer's
   * GPU-resource counts (geometries, textures).
   *
   * THE number to watch on a draw-call- or fill-bound host: `drawCalls` and
   * `triangles` are the frame totals the render path recorded, and
   * `geometries`/`textures` are what the GPU is holding. Read on demand from the
   * Engine facade — never a second stats store.
   */
  readonly renderInfo: {
    readonly available: boolean;
    readonly drawCalls: number | null;
    readonly triangles: number | null;
    readonly geometries: number | null;
    readonly textures: number | null;
  };
}

const safe = <T>(fn: () => T): T | null => {
  try {
    const value = fn();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
};

const safeNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
);

const safeString = (value: unknown): string | null => (
  typeof value === 'string' ? value : null
);

/**
 * Extract a structured copy of engine loop state through the facade.
 * Callers decide cadence (UI poll, CI probe, single keystroke) — this
 * function itself is event-free and loop-free by design.
 */
export function readRuntimeDiagnosticSnapshot(): RuntimeDiagnosticSnapshot {
  const loopStats = safe(() => getGameLoopStats()) ?? null;

  const inputRouter = safe(() => Engine.getInputRouter()) ?? null;
  const routerDiagnostics = inputRouter?.getDiagnostics?.() as Record<string, unknown> | undefined;

  const playController = safe(() => Engine.getPlayController()) ?? null;
  const playDiagnostics = safe(() => playController?.getDiagnostics?.() as Record<string, unknown>) ?? null;

  const entityManager = safe(() => Engine.getEntityManager()) ?? null;
  const entityCount = safeNumber(safe(() => entityManager?.getEntityCount?.()));

  // Runtime metrics via the kernel-registered control tower — the same
  // defensive read the fps-scorecard performed in-page; consolidated here so
  // harness and browser export share one schema.
  const controlTower = safe(() => Engine.getKernelRegisteredSystem<{ getSnapshot?: () => Record<string, unknown> | null }>('controlTower')) ?? null;
  const controlSnapshot = safe(() => controlTower?.getSnapshot?.() ?? null) ?? null;
  const runtimeMetrics = (controlSnapshot?.runtimeMetrics
    ?? (controlSnapshot as { gameplayRuntime?: { runtimeMetrics?: Record<string, unknown> } } | null)?.gameplayRuntime?.runtimeMetrics
    ?? null) as Record<string, unknown> | null;

  const mpRuntime = safe(() => (window as unknown as Record<string, unknown>).__multiplayerRuntime as {
    mpClient?: {
      connected?: boolean;
      inGame?: boolean;
      playerId?: string;
      roomId?: string;
      getDebugStats?: () => { pingMs?: number; packetsInPerSec?: number; packetsOutPerSec?: number };
    } | null;
  } | null) ?? null;
  const mpClient = mpRuntime?.mpClient ?? null;
  const debugStats = safe(() => mpClient?.getDebugStats?.()) ?? null;

  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;

  const renderInfo = safe(() => Engine.getEngineDiagnostics()?.getRenderInfo?.() ?? null) ?? null;

  return {
    capturedAt: new Date().toISOString(),
    boot: {
      engineExposed: typeof window !== 'undefined' && Boolean((window as unknown as Record<string, unknown>).__Engine),
      appState: safeString(safe(() => Engine.getEngineController()?.state)),
      lifecyclePhase: safeString(safe(() => (window as unknown as Record<string, unknown>).lifecycleOrchestrator as { getPhase?: () => string } | undefined)?.getPhase?.()),
    },
    loop: {
      running: safe(() => isGameLoopRunning()) ?? null,
      frameIndex: safeNumber(loopStats?.frameIndex),
      fps: safeNumber(loopStats?.fps),
      lastFrameMs: safeNumber(loopStats?.lastFrameMs),
      lastUpdateMs: safeNumber(loopStats?.lastUpdateMs),
      lastRenderMs: safeNumber(loopStats?.lastRenderMs),
      droppedFrameCount: safeNumber(loopStats?.droppedFrameCount),
      deltaTime: safeNumber(loopStats?.deltaTime),
    },
    clock: {
      engineTimeNow: safeNumber(safe(() => Engine.time.now())),
      dateNow: safeNumber(safe(() => Date.now())),
      determinismShimActive: safe(() => (window as unknown as Record<string, unknown>).__DETERMINISM_SHIM_ACTIVE__ === true) ?? false,
    },
    input: {
      context: safeString(routerDiagnostics?.context),
      inputEnabled: typeof routerDiagnostics?.inputEnabled === 'boolean' ? routerDiagnostics.inputEnabled : null,
      inputGateRemainingMs: safeNumber(routerDiagnostics?.inputGateRemainingMs),
      pointerLocked: typeof routerDiagnostics?.pointerLocked === 'boolean' ? routerDiagnostics.pointerLocked : null,
      hasPlayController: safe(() => typeof routerDiagnostics?.hasPlayController === 'boolean' ? routerDiagnostics.hasPlayController : (inputRouter !== null)) ?? null,
      playControllerEnabled: safe(() => typeof playController?.isEnabled?.() === 'boolean' ? playController.isEnabled() : null) ?? null,
      playControllerBoundEntityId: safeString(safe(() => playController?.getBoundEntityId?.())),
      pressedKeyCount: safeNumber(playDiagnostics?.metrics ? (playDiagnostics.metrics as Record<string, unknown>).pressedKeyCount : null),
      totalKeyDownCount: safeNumber(playDiagnostics?.metrics ? (playDiagnostics.metrics as Record<string, unknown>).totalKeyDownCount : null),
    },
    network: {
      mpRuntimeExposed: mpRuntime !== null && Boolean(mpRuntime.mpClient),
      connected: typeof mpClient?.connected === 'boolean' ? mpClient.connected : null,
      inGame: typeof mpClient?.inGame === 'boolean' ? mpClient.inGame : null,
      playerId: safeString(mpClient?.playerId),
      roomId: safeString(mpClient?.roomId),
      pingMs: safeNumber(debugStats?.pingMs),
      packetsInPerSec: safeNumber(debugStats?.packetsInPerSec),
      packetsOutPerSec: safeNumber(debugStats?.packetsOutPerSec),
    },
    entities: {
      count: entityCount,
    },
    performance: {
      cpuFrameAvgMs: safeNumber(runtimeMetrics?.cpuFrameAvgMs),
      cpuFramePeakMs: safeNumber(runtimeMetrics?.cpuFramePeakMs),
      frameTimeAvgMs: safeNumber(runtimeMetrics?.frameTimeAvgMs),
      frameTimePeakMs: safeNumber(runtimeMetrics?.frameTimePeakMs),
    },
    resourceUsage: {
      jsHeapMb: safeNumber(memory ? Math.round(memory.usedJSHeapSize / 1048576) : null),
    },
    renderBudget: (() => {
      const budget = readRenderBudgetStatus();
      return {
        available: budget.available,
        failed: budget.failed,
        message: budget.message,
        violations: budget.violations.map((violation) => ({ ...violation })),
      };
    })(),
    renderInfo: {
      available: renderInfo !== null,
      drawCalls: safeNumber(renderInfo?.drawCalls),
      triangles: safeNumber(renderInfo?.triangles),
      geometries: safeNumber(renderInfo?.geometries),
      textures: safeNumber(renderInfo?.textures),
    },
  };
}

/**
 * Throttled-poller adapter: schedules snapshot reads at a bounded cadence
 * (default 250ms floor per review directive) using Engine.timer when
 * available, so the hub never runs per-frame allocations in the render loop.
 * The caller owns the interval lifecycle — see hubUi dispose path.
 */
export function createHubSnapshotPoller(
  onSnapshot: (snapshot: RuntimeDiagnosticSnapshot) => void,
  intervalMs = 500,
): { dispose(): void } {
  if (intervalMs < 250) {
    throw new Error('[hubSnapshot] Poll interval must be >= 250ms (observer-effect guard)');
  }
  let disposed = false;
  let timerHandle: ReturnType<typeof setTimeout> | null = null;
  const tick = (): void => {
    if (disposed) return;
    onSnapshot(readRuntimeDiagnosticSnapshot());
    timerHandle = setTimeout(tick, intervalMs) as unknown as ReturnType<typeof setTimeout>;
  };
  timerHandle = setTimeout(tick, intervalMs) as unknown as ReturnType<typeof setTimeout>;
  return {
    dispose(): void {
      disposed = true;
      if (timerHandle !== null) {
        clearTimeout(timerHandle);
        timerHandle = null;
      }
    },
  };
}
