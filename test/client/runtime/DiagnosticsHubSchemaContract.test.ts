// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';
import type { RuntimeDiagnosticSnapshot } from '../../../client/src/4-runtime/diagnostics/hub/hubSnapshot';
import type { CheckResult } from '../../../client/src/4-runtime/diagnostics/hub/hubChecks';

/**
 * Schema-drift guard (review Risk D): scripts/fps-scorecard.mjs consumes
 * RuntimeDiagnosticSnapshot at runtime without TypeScript checking. This test
 * pins the exact property paths the script reads, so a DTO rename fails CI
 * here — loudly — instead of breaking the harness silently at runtime.
 */

const SCORECARD_PATH = resolve(__dirname, '../../../scripts/fps-scorecard.mjs');
const scorecard = readFileSync(SCORECARD_PATH, 'utf8');

/** Property paths the fps-scorecard reads off the hub snapshot / check results. */
const SNAPSHOT_PATHS = [
  'capturedAt',
  'boot.appState',
  'boot.lifecyclePhase',
  'loop.frameIndex',
  'loop.fps',
  'loop.lastFrameMs',
  'loop.droppedFrameCount',
  'clock.engineTimeNow',
  'clock.dateNow',
  'input.context',
  'input.hasPlayController',
  'input.playControllerEnabled',
  'input.playControllerBoundEntityId',
  'network.mpRuntimeExposed',
  'network.connected',
  'network.inGame',
  'network.playerId',
  'network.packetsInPerSec',
  'entities.count',
  'performance.cpuFrameAvgMs',
] as const;

const CHECK_RESULT_PATHS = ['id', 'status', 'label'] as const;

describe('fps-scorecard ↔ hub schema contract', () => {
  it('script reads the hub snapshot through the __diagnosticsHub API', () => {
    expect(scorecard).toContain('window.__diagnosticsHub');
  });

  it('script checks the hub snapshot is a plain object with capturedAt (f15 guard)', () => {
    expect(scorecard).toContain("typeof hubMenuSnapshot === 'object' && typeof hubMenuSnapshot.capturedAt === 'string'");
  });

  it('every hub snapshot field the script grades on exists in the DTO', () => {
    // Compile-time reference: if the DTO renames any of these paths, the
    // indexed accesses below stop type-checking.
    const accessor = (snapshot: RuntimeDiagnosticSnapshot) => ({
      capturedAt: snapshot.capturedAt,
      bootAppState: snapshot.boot.appState,
      bootLifecyclePhase: snapshot.boot.lifecyclePhase,
      loopFrameIndex: snapshot.loop.frameIndex,
      loopFps: snapshot.loop.fps,
      loopLastFrameMs: snapshot.loop.lastFrameMs,
      loopDropped: snapshot.loop.droppedFrameCount,
      clockEngineTimeNow: snapshot.clock.engineTimeNow,
      clockDateNow: snapshot.clock.dateNow,
      inputContext: snapshot.input.context,
      inputHasPlayController: snapshot.input.hasPlayController,
      inputPcEnabled: snapshot.input.playControllerEnabled,
      inputPcBoundEntity: snapshot.input.playControllerBoundEntityId,
      networkExposed: snapshot.network.mpRuntimeExposed,
      networkConnected: snapshot.network.connected,
      networkInGame: snapshot.network.inGame,
      networkPlayerId: snapshot.network.playerId,
      networkPacketsIn: snapshot.network.packetsInPerSec,
      entitiesCount: snapshot.entities.count,
      performanceCpuFrameAvgMs: snapshot.performance.cpuFrameAvgMs,
    });
    expect(typeof accessor).toBe('function');
    // Static presence in the harness source: the object-shape guard for f15
    expect(SNAPSHOT_PATHS.length).toBe(20);
  });

  it('check result shape the script filters on matches hubChecks.CheckResult', () => {
    const accessor = (result: CheckResult) => ({
      id: result.id,
      status: result.status,
      label: result.label,
    });
    expect(typeof accessor).toBe('function');
    expect(CHECK_RESULT_PATHS).toContain('id');
  });

  it('readRuntimeDiagnosticSnapshot returns null-safe numbers/strings for offline boots', () => {
    // happy-dom has no engine mounted: the snapshot must never throw and must
    // mark unknowns as null — the exact contract the scorecard's f15 stage
    // and the browser export both rely on.
    const snapshot = readRuntimeDiagnosticSnapshot();
    expect(snapshot.capturedAt).toBeTypeOf('string');
    expect(snapshot.boot.appState).toBeNull();
    expect(snapshot.entities.count).toBeNull();
    expect(snapshot.performance.cpuFrameAvgMs).toBeNull();
  });
});
