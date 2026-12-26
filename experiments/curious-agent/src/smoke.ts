/**
 * SMOKE — the one gate that can fail.
 *
 * A typecheck cannot tell a working falsification engine from a decorative one.
 * This asserts the Logos core actually discriminates: the Inquisition really
 * picks the weakest theorem, a falsified verdict really lowers confidence and
 * flips status, deltaSatisfied really returns false when the world disagrees,
 * the phase clock really moves at its boundaries, the census scanner really
 * flags a threshold crossing, the portfolio parser really degrades
 * gracefully, the phase-driven selection really picks per the phase rules,
 * the prediction error threshold really separates surprises from satisfied
 * predictions, no-prediction candidates really log a null-residual entry,
 * and a director that rejects (e.g. 429) propagates so the runner
 * stabilizes.
 *
 * Runs under node after tsconfig.build.json emits CommonJS. No DOM, no engine.
 */

import { TheoremStore, deltaSatisfied } from './logos';
import { detectDefects, DEFAULT_THRESHOLDS } from './artifacts';
import { filterFresh, collectNewDefects } from './census';
import { phaseForElapsed } from './phases';
import {
  checkPrediction,
  parsePortfolio,
  selectCandidateForPhase,
  SpeculativeDirector,
  type PortfolioCandidate,
} from './speculative';
import type { LlmClient } from './director';
import type { DefectRecord, StateDelta, Theorem, TelemetrySample } from './types';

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
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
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

function specCandidate(id: string, predict?: StateDelta): PortfolioCandidate {
  return {
    id,
    strategy: 'consolidate',
    horizon: {
      objective: id,
      durationMs: 1000,
      subroutines: [{ input: { durationMs: 1000 }, until: { kind: 'timeout' } }],
    },
    predict,
  };
}

function baseSnapshot() {
  return {
    epoch: 1,
    tick: 0,
    timeSeconds: 0,
    player: {
      id: 'p',
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      health: 100,
      grounded: true,
      inventoryCount: 0,
    },
    objects: [],
    metrics: { correctionDistance: 0, frameMs: 5, drawCalls: 1 },
  };
}

async function main(): Promise<void> {
  console.log('curious-agent smoke:');

  await check('Inquisition picks the lowest-confidence theorem first', () => {
    const store = new TheoremStore([theorem('a', 0.9), theorem('b', 0.1), theorem('c', 0.5)]);
    assertEqual(store.inquisitionOrder()[0]?.id, 'b');
  });

  await check('a falsified verdict lowers confidence and flips status', () => {
    const store = new TheoremStore([theorem('a', 0.6)]);
    const updated = store.recordVerdict('a', 'falsified', 2);
    assertEqual(updated?.status, 'falsified');
    assertOk((updated?.confidenceScore ?? 1) < 0.6);
    assertEqual(store.falsifiedCount(), 1);
  });

  await check('a proven verdict raises confidence toward 1', () => {
    const store = new TheoremStore([theorem('a', 0.6)]);
    const updated = store.recordVerdict('a', 'proven', 2);
    assertOk((updated?.confidenceScore ?? 0) > 0.6);
  });

  await check('deltaSatisfied is false when the world disagrees (it can fail)', () => {
    const before = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0, flags: new Set<string>() };
    const after = { position: { x: 1, y: 0, z: 0 }, inventoryCount: 0, flags: new Set<string>() };
    assertEqual(deltaSatisfied({ positionDelta: { x: 1, y: 0, z: 0 } }, before, after), true);
    assertEqual(deltaSatisfied({ positionDelta: { x: 2, y: 0, z: 0 } }, before, after), false);
    assertEqual(deltaSatisfied({ inventoryDelta: 1 }, before, after), false);
  });

  await check('phase clock moves at its boundaries', () => {
    assertEqual(phaseForElapsed(0).id, 'cartography');
    assertEqual(phaseForElapsed(20 * 60_000).id, 'boundary-stress');
    assertEqual(phaseForElapsed(45 * 60_000).id, 'testament');
    assertEqual(phaseForElapsed(999 * 60_000).id, 'testament');
  });

  await check('census flags correction, frame and teleport crossings', () => {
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

  await check('a clean ring produces no defects (no false positives)', () => {
    const samples: TelemetrySample[] = [
      { tick: 1, t: 0.1, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 0, frameMs: 5 },
      { tick: 2, t: 0.2, position: { x: 0.1, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, correctionDistance: 0, frameMs: 6 },
    ];
    assertEqual(detectDefects(samples, 1, DEFAULT_THRESHOLDS).length, 0);
  });

  await check('filterFresh drops samples at or below the cursor', () => {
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

  await check('collectNewDefects is idempotent over the same window (no re-count)', () => {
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

  await check('collectNewDefects accumulates distinct crossings across advancing windows', () => {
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

  await check('parsePortfolio falls back to a single candidate on malformed JSON', () => {
    const parsed = parsePortfolio('not json at all {{{');
    assertEqual(parsed.candidates.length, 1);
    assertEqual(parsed.hasPredictions, false);
    assertEqual(parsed.candidates[0]?.id, 'pad-0');
  });

  await check('parsePortfolio parses valid three-candidate JSON and reports hasPredictions', () => {
    const raw = JSON.stringify({
      candidates: [
        {
          id: 'c1',
          strategy: 'consolidate',
          horizon: {
            objective: 'walk north',
            durationMs: 2000,
            subroutines: [{ input: { move: { x: 0, z: 1 }, durationMs: 2000 }, until: { kind: 'timeout' } }],
          },
          predict: { positionDelta: { x: 2, y: 0, z: 0 } },
        },
        {
          id: 'c2',
          strategy: 'push_edge',
          horizon: {
            objective: 'jump',
            durationMs: 1000,
            subroutines: [{ input: { buttons: ['jump'], durationMs: 1000 }, until: { kind: 'timeout' } }],
          },
          predict: undefined,
        },
        {
          id: 'c3',
          strategy: 'falsify',
          horizon: {
            objective: 'look around',
            durationMs: 1500,
            subroutines: [{ input: { look: { yaw: 6.28, pitch: 0 }, durationMs: 1500 }, until: { kind: 'timeout' } }],
          },
        },
      ],
    });
    const parsed = parsePortfolio(raw);
    assertEqual(parsed.candidates.length, 3);
    assertEqual(parsed.hasPredictions, true);
    assertEqual(parsed.candidates[0]?.id, 'c1');
    assertEqual(parsed.candidates[1]?.id, 'c2');
    assertEqual(parsed.candidates[2]?.id, 'c3');
    assertEqual(parsed.candidates[1]?.predict, undefined);
  });

  await check('parsePortfolio pads a short candidate list with dummy consolidate candidates', () => {
    const raw = JSON.stringify({
      candidates: [
        {
          id: 'only',
          strategy: 'consolidate',
          horizon: { objective: 'stay', durationMs: 500, subroutines: [{ input: { durationMs: 500 }, until: { kind: 'timeout' } }] },
        },
      ],
    });
    const parsed = parsePortfolio(raw);
    assertEqual(parsed.candidates.length, 3);
    assertEqual(parsed.hasPredictions, false);
    assertEqual(parsed.candidates[0]?.id, 'only');
    assertEqual(parsed.candidates[1]?.id, 'pad-1');
    assertEqual(parsed.candidates[2]?.id, 'pad-2');
  });

  const plainList = [
    specCandidate('a'),
    specCandidate('b'),
    specCandidate('c'),
  ];

  await check('cartography phase selection always returns candidate zero', () => {
    assertEqual(selectCandidateForPhase('cartography', plainList).id, 'a');
  });

  await check('boundary-stress phase selection returns the candidate furthest from the mean', () => {
    const stressed = [
      specCandidate('one', { positionDelta: { x: 1, y: 0, z: 0 } }),
      specCandidate('two', { positionDelta: { x: 2, y: 0, z: 0 } }),
      specCandidate('three', { positionDelta: { x: 3, y: 0, z: 0 } }),
    ];
    assertEqual(selectCandidateForPhase('boundary-stress', stressed).id, 'three');
  });

  await check('testament phase selection always returns candidate zero', () => {
    assertEqual(selectCandidateForPhase('testament', plainList).id, 'a');
  });

  await check('a prediction within epsilon is not a surprise', () => {
    const candidate = specCandidate('p1', { positionDelta: { x: 0.8, y: 0, z: 0 } });
    const before = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0 };
    const after = { position: { x: 1.3, y: 0, z: 0 }, inventoryCount: 0 };
    const result = checkPrediction(candidate, before, after, 1);
    assertEqual(result.kind, 'satisfied');
  });

  await check('a prediction beyond epsilon is a surprise with residual above 0.5', () => {
    const candidate = specCandidate('p1', { positionDelta: { x: 0.8, y: 0, z: 0 } });
    const before = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0 };
    const after = { position: { x: 1.4, y: 0, z: 0 }, inventoryCount: 0 };
    const result = checkPrediction(candidate, before, after, 1);
    if (result.kind !== 'surprise') throw new Error('expected a surprise');
    assertEqual(result.record.residualM, 0.6);
    assertEqual(result.record.candidateId, 'p1');
  });

  await check('a candidate without predict logs a no-prediction entry with null residual', () => {
    const candidate = specCandidate('n1');
    const before = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0 };
    const after = { position: { x: 0, y: 0, z: 0 }, inventoryCount: 0 };
    const result = checkPrediction(candidate, before, after, 1);
    if (result.kind !== 'no-prediction') throw new Error('expected no-prediction');
    assertEqual(result.record.residualM, null);
    assertEqual(result.record.predictedPositionDelta, null);
    assertEqual(result.record.actualPositionDelta, null);
  });

  await check('a director that rejects (429) propagates so the runner stabilizes', async () => {
    const failingClient = {
      complete: () => Promise.reject(new Error('model endpoint 429 Too Many Requests: quota exceeded')),
    } as unknown as LlmClient;
    const director = new SpeculativeDirector(failingClient);
    const snapshot = baseSnapshot();
    let threw = false;
    try {
      await director.nextHorizon(snapshot, { epoch: 1, phase: 'cartography', codex: [] });
    } catch {
      threw = true;
    }
    assertOk(threw, 'expected the director to reject on 429');
  });

  console.log(`\ncurious-agent smoke: ${passed} passed.\n`);
}

main().catch((error: unknown) => {
  console.error(`curious-agent smoke FAILED: ${String(error)}`);
  throw error;
});
