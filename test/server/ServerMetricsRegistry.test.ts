/**
 * B3 — the live server metrics registry, the bandwidth controller and the
 * Prometheus exposition.
 *
 * WHAT IS BEING PROVEN HERE
 * -------------------------
 * Three claims that the rest of the task rests on:
 *
 *   1. The tick duration is MEASURED, and the percentiles mean something.
 *      A tick duration that is recorded once is not a percentile, and a
 *      percentile that is the mean is not a percentile either.
 *   2. The bandwidth controller ACTS. A controller that only reports is a
 *      report, and the whole point of this task is that the byte numbers
 *      `SnapshotBroadcast` already tracked now change what the server does.
 *   3. The instrumentation PROVES it matched. A tick histogram that is empty
 *      because the timer was never installed is not "a fast tick", and the
 *      difference has to be visible.
 *
 * THE PLANTED DEFECTS FOR THIS SUITE
 * ----------------------------------
 *   · `recordTick` not being called by the instrumentation  → the histogram
 *     stays empty and the "the tick is measured" case fails.
 *   · the byte rate computed from the CUMULATIVE total instead of the delta
 *     → the rate is off by the whole session's history and the rate case
 *     fails by orders of magnitude.
 *   · the controller reporting a level but never refusing admission → the
 *     "it acts" case fails.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import {
  BandwidthController,
  RollingWindow,
  ServerMetricsRegistry,
  escapePrometheusLabel,
  flattenDiagnostics,
  instrumentSessionTick,
  percentileOfSorted,
  renderPrometheusMetrics,
  resolveBandwidthBudget,
  type BandwidthBudget,
} from '../../server/src/system/RuntimeMetricsStore';

const TEST_BUDGET: BandwidthBudget = {
  sessionSoftBytesPerSecond: 1000,
  sessionHardBytesPerSecond: 2000,
  processSoftBytesPerSecond: 5000,
  processHardBytesPerSecond: 10_000,
};

describe('percentiles', () => {
  it('interpolates between ranks rather than picking one sample', () => {
    const sorted = [10, 20, 30, 40];
    expect(percentileOfSorted(sorted, 0)).toBe(10);
    expect(percentileOfSorted(sorted, 1)).toBe(40);
    // The median of four numbers is between the two middle ones.
    expect(percentileOfSorted(sorted, 0.5)).toBe(25);
    // The 25th percentile of four numbers sits three quarters of the way
    // from the first to the second.
    expect(percentileOfSorted(sorted, 0.25)).toBe(17.5);
  });

  it('answers zero for an empty sample instead of NaN', () => {
    expect(percentileOfSorted([], 0.5)).toBe(0);
    expect(percentileOfSorted([], 0.95)).toBe(0);
  });
});

describe('the rolling window', () => {
  it('keeps its p50, p95 and max separate', () => {
    const window = new RollingWindow();
    // 100 samples: 99 fast ticks and one very slow one.
    for (let index = 0; index < 99; index += 1) window.push(1);
    window.push(100);

    expect(window.count).toBe(100);
    expect(window.percentile(0.5)).toBe(1);
    expect(window.percentile(0.95)).toBeLessThan(100);
    expect(window.max).toBe(100);
  });

  it('is bounded, so a long-lived session cannot grow it without limit', () => {
    const window = new RollingWindow();
    for (let index = 0; index < 5000; index += 1) window.push(index);
    expect(window.count).toBeLessThanOrEqual(256);
  });
});

describe('the tick duration is measured', () => {
  it('records every tick the instrumented session runs', () => {
    const registry = new ServerMetricsRegistry();
    const session = { _gameTick(this: { ticks: number }) { this.ticks += 1; } , ticks: 0 };

    const result = instrumentSessionTick(session, 'room_1', registry);
    expect(result.installed).toBe(true);

    for (let index = 0; index < 5; index += 1) (session as unknown as { _gameTick(): void })._gameTick();

    const metrics = registry.getSessionMetrics();
    expect(metrics).toHaveLength(1);
    expect(metrics[0].sessionId).toBe('room_1');
    expect(metrics[0].tickCount).toBe(5);
    // A tick that was NOT measured is the difference between "fast" and
    // "absent", and the two must not look the same.
    expect(metrics[0].tickDurationMs.count).toBe(5);
    expect(metrics[0].tickDurationMs.p50).toBeGreaterThanOrEqual(0);
  });

  it('PROVES it matched: a session with no tick entry point is refused, with a reason', () => {
    const registry = new ServerMetricsRegistry();
    const result = instrumentSessionTick({ notATick: () => undefined }, 'room_2', registry);

    expect(result.installed).toBe(false);
    // The reason is the point. "It did not install" with no reason is a
    // mystery; the reason is what the metric publishes.
    expect(result.reason).toContain('room_2');
    expect(result.reason).toContain('_gameTick');

    registry.setTickInstrumentation('room_2', result.installed, result.reason);
    const metrics = registry.getSessionMetrics();
    expect(metrics[0].tickInstrumented).toBe(false);
    expect(metrics[0].tickInstrumentationReason).toContain('_gameTick');
  });

  it('still records the duration when the tick itself throws', () => {
    const registry = new ServerMetricsRegistry();
    const session = {
      _gameTick(): void {
        throw new Error('boom');
      },
    };

    instrumentSessionTick(session, 'room_3', registry);
    expect(() => (session as unknown as { _gameTick(): void })._gameTick()).toThrow('boom');

    // A tick that crashed is still a tick that took time, and hiding it would
    // make the histogram describe only the ticks that survived.
    expect(registry.getSessionMetrics()[0].tickCount).toBe(1);
  });
});

describe('the tick watchdog', () => {
  let registry: ServerMetricsRegistry;

  beforeEach(() => {
    registry = new ServerMetricsRegistry();
  });

  it('reports a session whose tick counter stopped advancing', () => {
    registry.recordTick('room_1', 4, 1000);
    const stalls = registry.detectTickStalls(1000 + 5000, 1000);
    expect(stalls).toHaveLength(1);
    expect(stalls[0].sessionId).toBe('room_1');
    expect(stalls[0].stalledForMs).toBeGreaterThanOrEqual(5000);
  });

  it('does NOT report a session that has simply not ticked yet', () => {
    registry.registerSession('room_2');
    expect(registry.detectTickStalls(1000 + 5000, 1000)).toHaveLength(0);
  });

  it('does not report a session that is ticking normally', () => {
    registry.recordTick('room_3', 4, 1000);
    expect(registry.detectTickStalls(1000 + 10, 1000)).toHaveLength(0);
  });
});

describe('the byte rate comes from the snapshot counters that were already tracked', () => {
  it('measures bytes per second from the DELTA, not from the cumulative total', () => {
    const registry = new ServerMetricsRegistry();

    // First sample: 1 MB sent so far. There is no window yet, so no rate.
    registry.applySessionSample('room_1', {
      players: 2,
      entities: 10,
      mobCount: 30,
      snapshotBytesTotal: 1_000_000,
      packBytesPerSecond: 0,
    }, 1000);
    expect(registry.getSessionBytesPerSecond('room_1')).toBe(0);

    // Second sample one second later: 1.5 MB sent. The delta is 500 kB/s.
    registry.applySessionSample('room_1', {
      players: 2,
      entities: 10,
      mobCount: 30,
      snapshotBytesTotal: 1_500_000,
      packBytesPerSecond: 0,
    }, 2000);

    expect(registry.getSessionBytesPerSecond('room_1')).toBeCloseTo(500_000, 0);
  });

  it('adds the mob channel onto the entity channel', () => {
    const registry = new ServerMetricsRegistry();
    registry.applySessionSample('room_1', {
      players: 1, entities: 1, mobCount: 0, snapshotBytesTotal: 0, packBytesPerSecond: 0,
    }, 1000);
    registry.applySessionSample('room_1', {
      players: 1, entities: 1, mobCount: 0, snapshotBytesTotal: 0, packBytesPerSecond: 250,
    }, 2000);

    expect(registry.getSessionBytesPerSecond('room_1')).toBe(250);
  });

  it('publishes the mob count and the player count per session', () => {
    const registry = new ServerMetricsRegistry();
    registry.applySessionSample('room_1', {
      players: 7, entities: 42, mobCount: 128, snapshotBytesTotal: 10, packBytesPerSecond: 0,
    }, 1000);

    const metrics = registry.getSessionMetrics()[0];
    expect(metrics.players).toBe(7);
    expect(metrics.entities).toBe(42);
    expect(metrics.mobCount).toBe(128);
  });
});

describe('the bandwidth controller ACTS', () => {
  it('admits players while the session is inside its budget', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    const evaluation = controller.evaluate([{ sessionId: 'room_1', bytesPerSecond: 10 }]);

    expect(evaluation.process.admitNewPlayers).toBe(true);
    expect(evaluation.sessions.get('room_1')?.admitNewPlayers).toBe(true);
    expect(evaluation.shedSessionId).toBeNull();
  });

  it('REFUSES new players once the session is over its soft budget', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    const evaluation = controller.evaluate([{ sessionId: 'room_1', bytesPerSecond: 1500 }]);

    const decision = evaluation.sessions.get('room_1');
    expect(decision?.level).toBe('over-soft-budget');
    // THE ACTION. A controller that only reports the level is a report.
    expect(decision?.admitNewPlayers).toBe(false);
    expect(decision?.reason).toContain('1500');
  });

  it('refuses new players process-wide once the PROCESS is over budget', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    // Six sessions, each comfortably inside its OWN soft budget (1000 B/s),
    // together well over the process's (5000 B/s). This is the case a
    // per-session controller cannot see.
    const evaluation = controller.evaluate([
      { sessionId: 'room_1', bytesPerSecond: 900 },
      { sessionId: 'room_2', bytesPerSecond: 900 },
      { sessionId: 'room_3', bytesPerSecond: 900 },
      { sessionId: 'room_4', bytesPerSecond: 900 },
      { sessionId: 'room_5', bytesPerSecond: 900 },
      { sessionId: 'room_6', bytesPerSecond: 900 },
    ]);

    expect(evaluation.process.level).toBe('over-soft-budget');
    expect(evaluation.process.admitNewPlayers).toBe(false);
    // Each session on its own is inside its own budget; the process is not.
    for (const decision of evaluation.sessions.values()) {
      expect(decision.level).toBe('nominal');
      expect(decision.admitNewPlayers).toBe(true);
    }
  });

  it('SHEDS the most expensive session when the process is over its hard budget', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    const evaluation = controller.evaluate([
      { sessionId: 'room_1', bytesPerSecond: 3000 },
      { sessionId: 'room_2', bytesPerSecond: 9000 },
      { sessionId: 'room_3', bytesPerSecond: 100 },
    ]);

    expect(evaluation.process.level).toBe('over-hard-budget');
    // The most expensive one, and only that one: shedding anything else
    // would cost a player their world and leave the process over budget.
    expect(evaluation.shedSessionId).toBe('room_2');
  });

  it('does not shed anything while the process is inside its hard budget', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    const evaluation = controller.evaluate([{ sessionId: 'room_1', bytesPerSecond: 3000 }]);

    // Over the session's SOFT budget, so admission is refused, but the
    // process is fine and no world is stopped.
    expect(evaluation.sessions.get('room_1')?.admitNewPlayers).toBe(false);
    expect(evaluation.shedSessionId).toBeNull();
  });

  it('counts the actions it took', () => {
    const controller = new BandwidthController(TEST_BUDGET);
    controller.recordAdmissionRefusal();
    controller.recordShed();
    expect(controller.getAdmissionRefusalCount()).toBe(1);
    expect(controller.getShedCount()).toBe(1);
  });
});

describe('the budget is resolved from the environment', () => {
  it('falls back to the documented defaults when nothing is set', () => {
    const previous = {
      soft: process.env.BANDWIDTH_SESSION_SOFT_BPS,
      hard: process.env.BANDWIDTH_SESSION_HARD_BPS,
    };
    delete process.env.BANDWIDTH_SESSION_SOFT_BPS;
    delete process.env.BANDWIDTH_SESSION_HARD_BPS;

    const budget = resolveBandwidthBudget();
    expect(budget.sessionSoftBytesPerSecond).toBe(512 * 1024);
    expect(budget.sessionHardBytesPerSecond).toBe(2 * 1024 * 1024);

    if (previous.soft !== undefined) process.env.BANDWIDTH_SESSION_SOFT_BPS = previous.soft;
    if (previous.hard !== undefined) process.env.BANDWIDTH_SESSION_HARD_BPS = previous.hard;
  });

  it('ignores a value that is not a number rather than propagating NaN', () => {
    const previous = process.env.BANDWIDTH_SESSION_SOFT_BPS;
    process.env.BANDWIDTH_SESSION_SOFT_BPS = 'lots';
    const budget = resolveBandwidthBudget();
    expect(budget.sessionSoftBytesPerSecond).toBe(512 * 1024);
    if (previous !== undefined) process.env.BANDWIDTH_SESSION_SOFT_BPS = previous;
    else delete process.env.BANDWIDTH_SESSION_SOFT_BPS;
  });
});

describe('the Prometheus exposition', () => {
  const render = (overrides: Partial<Parameters<typeof renderPrometheusMetrics>[0]> = {}) => {
    const registry = new ServerMetricsRegistry();
    registry.recordTick('room_1', 4, 1000);
    registry.recordTick('room_1', 40, 1016);
    registry.applySessionSample('room_1', {
      players: 3, entities: 12, mobCount: 64, snapshotBytesTotal: 4096, packBytesPerSecond: 128,
    }, 1000);

    return renderPrometheusMetrics({
      sessions: registry.getSessionMetrics(),
      process: { rss: 1000, heapUsed: 200, heapTotal: 300, external: 50 },
      eventLoopLag: { p50: 1, p95: 4, max: 9, mean: 2, count: 10 },
      clients: 5,
      sessionCount: 1,
      bandwidth: TEST_BUDGET,
      bandwidthProcessLevel: 'nominal',
      shedCount: 0,
      admissionRefusalCount: 0,
      logSuppressedCount: 7,
      collectionCount: 0,
      diagnostics: new Map(),
      ...overrides,
    });
  };

  it('emits a summary with quantiles, a sum and a count', () => {
    const body = render();
    expect(body).toContain('# TYPE game_server_tick_duration_ms summary');
    expect(body).toMatch(/game_server_tick_duration_ms\{quantile="0.5",session="room_1"\} /);
    expect(body).toMatch(/game_server_tick_duration_ms\{quantile="0.95",session="room_1"\} /);
    expect(body).toMatch(/game_server_tick_duration_ms\{quantile="1",session="room_1"\} /);
    expect(body).toMatch(/game_server_tick_duration_ms_sum\{session="room_1"\} /);
    expect(body).toMatch(/game_server_tick_duration_ms_count\{session="room_1"\} 2/);
  });

  it('emits the process, the lag and the per-session numbers', () => {
    const body = render();
    expect(body).toContain('game_server_sessions 1');
    expect(body).toContain('game_server_clients 5');
    expect(body).toContain('game_server_process_resident_memory_bytes 1000');
    expect(body).toContain('game_server_process_heap_used_bytes 200');
    expect(body).toContain('game_server_event_loop_lag_ms{quantile="0.95"} 4');
    expect(body).toContain('game_server_session_players{session="room_1"} 3');
    expect(body).toContain('game_server_session_mobs{session="room_1"} 64');
    expect(body).toContain('game_server_snapshot_bytes_total{session="room_1"} 4096');
    expect(body).toContain('game_server_log_suppressed_total 7');
  });

  it('publishes the diagnostics collectors generically, so a new collector needs no new metric', () => {
    const body = render({
      diagnostics: new Map([
        ['frontierPack', {
          collector: 'frontierPack',
          labels: { session: 'room_1' },
          tree: { mobCount: 64, occupancyRatio: 0.25, zoneCount: 3 },
        }],
      ]),
    });

    expect(body).toContain('game_server_diagnostic{collector="frontierPack",session="room_1",path="mobCount"} 64');
    expect(body).toContain('game_server_diagnostic{collector="frontierPack",session="room_1",path="zoneCount"} 3');
  });

  it('escapes a label value, so a session id cannot break the exposition', () => {
    expect(escapePrometheusLabel('a"b\\c')).toBe('a\\"b\\\\c');
    const body = render({
      sessions: [{
        sessionId: 'weird"id',
        tickCount: 1,
        tickDurationMs: { p50: 1, p95: 1, max: 1, mean: 1, count: 1, total: 1 },
        players: 0, entities: 0, mobCount: 0, snapshotBytesTotal: 0, snapshotBytesPerSecond: 0,
        peakBytesPerSecond: 0, packBytesPerSecond: 0, bandwidthLevel: 'nominal', slowTicks: 0,
        tickStalls: 0, lastTickAtMs: 0, serverTick: null, tickInstrumented: true,
        tickInstrumentationReason: null,
      }],
    });
    expect(body).toContain('session="weird\\"id"');
  });
});

describe('the diagnostics flattener', () => {
  it('walks branches and skips arrays', () => {
    const leaves: Array<{ path: string; value: number | boolean | string }> = [];
    flattenDiagnostics({ a: 1, b: { c: 2, d: [3, 4] }, e: 'text' }, '', leaves);
    const paths = leaves.map((leaf) => leaf.path).sort();
    expect(paths).toEqual(['a', 'b.c', 'e']);
  });
});
