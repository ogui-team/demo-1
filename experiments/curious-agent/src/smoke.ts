/**
 * SMOKE — the one gate that can fail.
 *
 * A typecheck cannot tell a working falsification engine from a decorative one.
 * This asserts the Logos core actually discriminates: the Inquisition really
 * picks the weakest theorem, a falsified verdict really lowers confidence and
 * flips status, deltaSatisfied really returns false when the world disagrees,
 * the phase clock really moves at its boundaries, and the census scanner really
 * flags a threshold crossing. If any of these can no longer fail, the harness is
 * lying and this file is the thing that says so.
 *
 * Runs under node after tsconfig.build.json emits CommonJS. No DOM, no engine.
 */

import { TheoremStore, deltaSatisfied } from './logos';
import { detectDefects, DEFAULT_THRESHOLDS } from './artifacts';
import { filterFresh, collectNewDefects } from './census';
import { phaseForElapsed } from './phases';
import type { DefectRecord, Theorem, TelemetrySample } from './types';

// Local assert so the smoke needs no @types/node and runs anywhere node does.
function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(message ?? `expected ${String(expected)}, got ${String(actual)}`);
  }
}
function assertOk(condition: boolean, message?: string): void {
  if (!condition) throw new Error(message ?? 'assertion failed');
}

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ok — ${name}`);
}

function theorem(id: string, confidence: number, epoch = 0): Theorem {
  return {
    id,
    targetAffordance: 'test:affordance',
    claim: `claim ${id}`,
    precondition: { name: 'always' },
    falsificationCondition: { name: 'never' },
    verificationProbe: { actionSequence: [], expectedDelta: {}, timeoutTicks: 10 },
    confidenceScore: confidence,
    lastTestedEpoch: epoch,
    status: confidence >= 1 ? 'proven' : 'unverified',
  };
}

console.log('curious-agent smoke:');

check('Inquisition picks the lowest-confidence theorem first', () => {
  const store = new TheoremStore([theorem('a', 0.9), theorem('b', 0.1), theorem('c', 0.5)]);
  assertEqual(store.inquisitionOrder()[0]?.id, 'b');
});

check('a falsified verdict lowers confidence and flips status', () => {
  const store = new TheoremStore([theorem('a', 0.6)]);
  const updated = store.recordVerdict('a', 'falsified', 2);
  assertEqual(updated?.status, 'falsified');
  assertOk((updated?.confidenceScore ?? 1) < 0.6);
  assertEqual(store.falsifiedCount(), 1);
});

check('a proven verdict raises confidence toward 1', () => {
  const store = new TheoremStore([theorem('a', 0.6)]);
  const updated = store.recordVerdict('a', 'proven', 2);
  assertOk((updated?.confidenceScore ?? 0) > 0.6);
});

check('deltaSatisfied is false when the world disagrees (it can fail)', () => {
  const before = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0, flags: new Set<string>() };
  const after = { position: { x: 1, y: 0, z: 0 }, inventoryCount: 0, flags: new Set<string>() };
  assertEqual(deltaSatisfied({ positionDelta: { x: 1, y: 0, z: 0 } }, before, after), true);
  assertEqual(deltaSatisfied({ positionDelta: { x: 2, y: 0, z: 0 } }, before, after), false);
  assertEqual(deltaSatisfied({ inventoryDelta: 1 }, before, after), false);
});

check('phase clock moves at its boundaries', () => {
  assertEqual(phaseForElapsed(0).id, 'cartography');
  assertEqual(phaseForElapsed(20 * 60_000).id, 'boundary-stress');
  assertEqual(phaseForElapsed(45 * 60_000).id, 'testament');
  assertEqual(phaseForElapsed(999 * 60_000).id, 'testament');
});

check('census flags correction, frame and teleport crossings', () => {
  const samples: TelemetrySample[] = [
    { tick: 1, t: 0.1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 0, frameMs: 5 },
    { tick: 2, t: 0.2, position: { x: 30, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 2, frameMs: 80 },
  ];
  const defects = detectDefects(samples, 1, DEFAULT_THRESHOLDS);
  const categories = new Set(defects.map((d) => d.category));
  assertOk(categories.has('spatial-tear'), 'expected a correctionDistance spatial-tear');
  assertOk(categories.has('perf-hitch'), 'expected a frame hitch');
  assertOk(categories.has('collision-leak'), 'expected a teleport jump');
});

check('a clean ring produces no defects (no false positives)', () => {
  const samples: TelemetrySample[] = [
    { tick: 1, t: 0.1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 0, frameMs: 5 },
    { tick: 2, t: 0.2, position: { x: 0.1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 0, frameMs: 6 },
  ];
  assertEqual(detectDefects(samples, 1, DEFAULT_THRESHOLDS).length, 0);
});

check('filterFresh drops samples at or below the cursor', () => {
  const samples: TelemetrySample[] = [1, 2, 3].map((tick) => ({
    tick,
    t: tick * 0.1,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    correctionDistance: 0,
    frameMs: 5,
  }));
  const fresh = filterFresh(samples, 2);
  assertEqual(fresh.length, 1);
  assertEqual(fresh[0]?.tick, 3);
});

check('collectNewDefects is idempotent over the same window (no re-count)', () => {
  const seen = new Set<string>();
  const out: DefectRecord[] = [];
  const window: TelemetrySample[] = [
    { tick: 1, t: 0.1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 5, frameMs: 5 },
    { tick: 2, t: 0.2, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 5, frameMs: 5 },
  ];
  const first = collectNewDefects(window, 1, seen, out);
  assertOk(first.length > 0, 'expected defects on the first scan');
  const second = collectNewDefects(window, 1, seen, out);
  assertEqual(second.length, 0, 'a second scan of the same window must add nothing');
  assertEqual(out.length, first.length, 'the census must not grow on a re-scan');
});

check('collectNewDefects accumulates distinct crossings across advancing windows', () => {
  const seen = new Set<string>();
  const out: DefectRecord[] = [];
  const w1: TelemetrySample[] = [1, 2].map((tick) => ({
    tick,
    t: tick * 0.1,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    correctionDistance: 5,
    frameMs: 5,
  }));
  const w2: TelemetrySample[] = [3, 4].map((tick) => ({
    tick,
    t: tick * 0.1,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    correctionDistance: 5,
    frameMs: 5,
  }));
  collectNewDefects(w1, 1, seen, out);
  const before = out.length;
  const added = collectNewDefects(w2, 1, seen, out);
  assertOk(added.length > 0, 'a new window must yield new crossings');
  assertEqual(out.length, before + added.length);
});

console.log(`\ncurious-agent smoke: ${passed} passed.\n`);
