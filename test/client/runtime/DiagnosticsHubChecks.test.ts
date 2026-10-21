import { describe, expect, it } from 'vitest';
import { runHubChecks, checkFrameAdvance, checkClockAdvance, type DeltaSample } from '../../../client/src/4-runtime/diagnostics/hub/hubChecks';
import type { RuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';

/**
 * Diagnostics Hub — invariant-check layer unit tests.
 *
 * hubChecks are pure (snapshot) => CheckResult[] functions with zero engine
 * dependency, so these tests use plain fixtures: the frozen-clock regression
 * (DeterministicTimeImpl returning tick*16), the dead-input-route class (m10),
 * and healthy/unknown variants.
 */

const BOOT_EPOCH = 1_700_000_000_000;

function snapshot(overrides: Partial<RuntimeDiagnosticSnapshot> = {}): RuntimeDiagnosticSnapshot {
  return {
    capturedAt: '2026-09-11T00:00:00.000Z',
    boot: { engineExposed: true, appState: 'in_game', lifecyclePhase: 'PLAY_ACTIVE' },
    loop: {
      running: true,
      frameIndex: 100,
      fps: 30,
      frameMs: 16,
      lastUpdateMs: 4,
      lastRenderMs: 10,
      droppedFrameCount: 0,
      deltaTime: 0.016,
    },
    clock: { engineTimeNow: BOOT_EPOCH, dateNow: BOOT_EPOCH, determinismShimActive: false },
    input: {
      context: 'game',
      inputEnabled: true,
      inputGateRemainingMs: 0,
      pointerLocked: false,
      hasPlayController: true,
      playControllerEnabled: true,
      playControllerBoundEntityId: 'entity_0_test',
      pressedKeyCount: 1,
      totalKeyDownCount: 5,
    },
    network: {
      mpRuntimeExposed: true,
      connected: true,
      inGame: true,
      playerId: 'player_test',
      roomId: 'lobby_test',
      pingMs: 12,
      packetsInPerSec: 25,
      packetsOutPerSec: 5,
    },
    entities: { count: 4 },
    resourceUsage: { jsHeapMb: 80 },
    renderBudget: { available: true, failed: false, message: null, violations: [] },
    ...overrides,
  } as RuntimeDiagnosticSnapshot;
}

describe('hubChecks — healthy snapshot', () => {
  it('all invariants pass on a fully live runtime', () => {
    const results = runHubChecks(snapshot());
    const failures = results.filter((r) => r.status === 'fail');
    const expectedIds = [
      'f1_loop_running',
      'f3_engine_clock',
      'f4_date_clock',
      'm10_router_wired',
      'm10_controller_ready',
      'm2_session_state',
      'm6_snapshot_flow',
      'm7_entities',
      'r1_render_budget',
    ];
    expect(results.map((r) => r.id)).toEqual(expectedIds);
    expect(failures).toEqual([]);
  });
});

describe('hubChecks — regression guards', () => {
  it('f3 fails when Engine.time.now() is frozen at a tick-derived tiny value', () => {
    const frozen = snapshot({ clock: { engineTimeNow: 16 * 1373, dateNow: BOOT_EPOCH, determinismShimActive: true } });
    const results = runHubChecks(frozen);
    const f3 = results.find((r) => r.id === 'f3_engine_clock');
    expect(f3?.status).toBe('fail');
  });

  it('f1 fails when frameIndex never advanced (dead loop)', () => {
    const dead = snapshot({ loop: { ...snapshot().loop, frameIndex: 0 } });
    const f1 = runHubChecks(dead).find((r) => r.id === 'f1_loop_running');
    expect(f1?.status).toBe('fail');
  });

  it('m10 router check fails when PlayController route is missing', () => {
    const deadRoute = snapshot({ input: { ...snapshot().input, hasPlayController: false } });
    const m10 = runHubChecks(deadRoute).find((r) => r.id === 'm10_router_wired');
    expect(m10?.status).toBe('fail');
  });

  it('m10 controller check fails in_game when controller is disabled', () => {
    const disabled = snapshot({ input: { ...snapshot().input, playControllerEnabled: false } });
    const m10 = runHubChecks(disabled).find((r) => r.id === 'm10_controller_ready');
    expect(m10?.status).toBe('fail');
  });

  it('m10 controller check is unknown (not fail) while still in menu', () => {
    const inMenu = snapshot({ boot: { engineExposed: true, appState: 'menu', lifecyclePhase: 'NETWORK_SYNC' } });
    const m10 = runHubChecks(inMenu).find((r) => r.id === 'm10_controller_ready');
    expect(m10?.status).toBe('unknown');
  });

  it('unknown when the facade cannot provide a value (probe must not throw)', () => {
    const blind = snapshot({
      loop: { running: null, frameIndex: null, fps: null, lastFrameMs: null, lastUpdateMs: null, lastRenderMs: null, droppedFrameCount: null, deltaTime: null },
    });
    const results = runHubChecks(blind);
    const f1 = results.find((r) => r.id === 'f1_loop_running');
    expect(f1?.status).toBe('unknown');
  });
});

describe('hubChecks — delta checks', () => {
  const base = snapshot();

  it('frame advance passes when frames moved between snapshots', () => {
    const delta: DeltaSample = {
      before: base,
      after: snapshot({ loop: { ...base.loop, frameIndex: (base.loop.frameIndex ?? 0) + 12 } }),
      elapsedMs: 500,
    };
    const result = checkFrameAdvance(delta);
    expect(result.status).toBe('pass');
    expect(result.evidence.framesAdvanced).toBe(12);
  });

  it('frame advance fails on a stalled loop', () => {
    const delta: DeltaSample = { before: base, after: base, elapsedMs: 500 };
    expect(checkFrameAdvance(delta).status).toBe('fail');
  });

  it('clock advance fails when Date.now() froze (shim regression)', () => {
    const delta: DeltaSample = { before: base, after: base, elapsedMs: 500 };
    expect(checkClockAdvance(delta).status).toBe('fail');
  });

  it('clock advance passes when both clocks tick forward', () => {
    const delta: DeltaSample = {
      before: base,
      after: snapshot({ clock: { engineTimeNow: BOOT_EPOCH + 500, dateNow: BOOT_EPOCH + 500, determinismShimActive: false } }),
      elapsedMs: 500,
    };
    expect(checkClockAdvance(delta).status).toBe('pass');
  });
});
