import { describe, expect, it } from 'vitest';
import {
  PredictionHistoryRingbuffer,
  checkReconciliation,
  applyReconciliation,
  RttTracker,
  type PredictionEntry,
} from '../../../client/src/1-kernel/netcode/ClientPredictionMath';
import { Vec3 } from '../../../client/src/1-kernel/core/runtime';

function makeEntry(tick: number, x: number, y = 0, z = 0): PredictionEntry {
  return {
    tick,
    input: { forward: 1 },
    predictedPosition: new Vec3(x, y, z),
    predictedVelocity: new Vec3(0, 0, 0),
  };
}

describe('PredictionHistoryRingbuffer', () => {
  it('starts empty', () => {
    const h = new PredictionHistoryRingbuffer(10);
    expect(h.size).toBe(0);
    expect(h.peek()).toBeNull();
    expect(h.entriesAfter(0)).toHaveLength(0);
  });

  it('pushes and peeks in LIFO order', () => {
    const h = new PredictionHistoryRingbuffer(10);
    h.push(makeEntry(1, 1));
    h.push(makeEntry(2, 2));
    h.push(makeEntry(3, 3));
    expect(h.size).toBe(3);
    expect(h.peek()!.tick).toBe(3);
    expect(h.peek()!.predictedPosition.x).toBe(3);
  });

  it('entriesAfter returns unconfirmed entries in tick order', () => {
    const h = new PredictionHistoryRingbuffer(10);
    h.push(makeEntry(1, 1));
    h.push(makeEntry(2, 2));
    h.push(makeEntry(3, 3));
    const after = h.entriesAfter(1);
    expect(after.map((e) => e.tick)).toEqual([2, 3]);
  });

  it('dropConfirmed removes acknowledged entries', () => {
    const h = new PredictionHistoryRingbuffer(10);
    h.push(makeEntry(1, 1));
    h.push(makeEntry(2, 2));
    h.push(makeEntry(3, 3));
    const dropped = h.dropConfirmed(2);
    expect(dropped).toBe(2);
    expect(h.size).toBe(1);
    expect(h.peek()!.tick).toBe(3);
    // entriesAfter(3) returns nothing (all confirmed at or below tick 3).
    expect(h.entriesAfter(3)).toHaveLength(0);
    // entriesAfter(0) still returns the unconfirmed tick 3.
    expect(h.entriesAfter(0)).toHaveLength(1);
  });

  it('overwrites oldest when full (FIFO)', () => {
    const h = new PredictionHistoryRingbuffer(3);
    h.push(makeEntry(1, 1));
    h.push(makeEntry(2, 2));
    h.push(makeEntry(3, 3)); // full
    h.push(makeEntry(4, 4)); // overwrites tick 1
    expect(h.size).toBe(3);
    const ticks = h.entriesAfter(0).map((e) => e.tick);
    expect(ticks).toEqual([2, 3, 4]);
  });

  it('clear empties the buffer', () => {
    const h = new PredictionHistoryRingbuffer(10);
    h.push(makeEntry(1, 1));
    h.clear();
    expect(h.size).toBe(0);
    expect(h.peek()).toBeNull();
  });
});

describe('checkReconciliation', () => {
  it('returns corrected=false when within threshold', () => {
    const r = checkReconciliation(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0.05, y: 0, z: 0 },
      0.1,
    );
    expect(r.corrected).toBe(false);
    expect(r.deviation).toBeCloseTo(0.05, 4);
    expect(r.correctedPosition).toEqual({ x: 0.05, y: 0, z: 0 });
  });

  it('returns corrected=true when beyond threshold', () => {
    const r = checkReconciliation(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0.5, y: 0, z: 0 },
      0.1,
    );
    expect(r.corrected).toBe(true);
    expect(r.deviation).toBeCloseTo(0.5, 4);
    expect(r.correctedPosition).toEqual({ x: 0, y: 0, z: 0 });
    expect(r.correctedVelocity).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('uses 3-D distance', () => {
    const r = checkReconciliation(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0.1, y: 0.1, z: 0 }, // deviation ~0.141
      0.1,
    );
    expect(r.corrected).toBe(true);
    expect(r.deviation).toBeCloseTo(Math.sqrt(0.02), 4);
  });
});

describe('applyReconciliation', () => {
  it('replays unconfirmed inputs after correction', () => {
    const h = new PredictionHistoryRingbuffer(10);
    h.push(makeEntry(1, 1));
    h.push(makeEntry(2, 2));
    h.push(makeEntry(3, 3));

    const result = checkReconciliation(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0.5, y: 0, z: 0 },
      0.1,
    );
    const applied = applyReconciliation(result, h, 1); // server acked tick 1
    expect(applied.corrected).toBe(true);
    expect(applied.inputsReplayed).toBe(2); // ticks 2 and 3 unconfirmed
    expect(h.size).toBe(2); // tick 1 dropped, 2 & 3 remain
  });
});

describe('RttTracker', () => {
  it('starts with null RTT', () => {
    const t = new RttTracker();
    expect(t.rttMs).toBeNull();
    expect(t.jitterBufferMs).toBe(0);
  });

  it('applies EWMA smoothing', () => {
    const t = new RttTracker(0.5, 100);
    expect(t.rttMs).toBe(100);
    t.update(200);
    // 0.5*200 + 0.5*100 = 150
    expect(t.rttMs).toBeCloseTo(150, 4);
  });

  it('first sample sets the estimate directly', () => {
    const t = new RttTracker(0.1);
    t.update(50);
    expect(t.rttMs).toBe(50);
    expect(t.rttVarianceMsValue).toBe(0);
  });

  it('jitter buffer = smoothed + 2*variance', () => {
    const t = new RttTracker(0.5, 100);
    t.update(200); // smoothed 150, deviation 50 -> variance 25
    expect(t.jitterBufferMs).toBeCloseTo(150 + 2 * 25, 4);
  });

  it('ignores invalid samples', () => {
    const t = new RttTracker(0.5, 100);
    t.update(-5);
    t.update(NaN as unknown as number);
    t.update(Infinity);
    expect(t.rttMs).toBe(100);
  });

  it('reset clears the estimate', () => {
    const t = new RttTracker(0.5, 100);
    t.update(200);
    t.reset();
    expect(t.rttMs).toBeNull();
    expect(t.jitterBufferMs).toBe(0);
  });

  it('rejects invalid alpha', () => {
    expect(() => new RttTracker(0)).toThrow();
    expect(() => new RttTracker(1.5)).toThrow();
  });
});
