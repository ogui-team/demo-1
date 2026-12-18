import { describe, expect, it } from 'vitest';
import { InstancedPropBatcher } from '../../client/src/2-systems/render/InstancedPropBatcher';

describe('InstancedPropBatcher (P3.2)', () => {
  it('counts per signature and caps at maxPerBatch', () => {
    const b = new InstancedPropBatcher({ maxPerBatch: 3 });
    const slots = [0, 1, 2].map(() => b.submit('tree'));
    expect(slots).toEqual([0, 1, 2]);
    expect(b.getCount('tree')).toBe(3);
    expect(b.batchCount).toBe(1);
    expect(b.total).toBe(3);
    // 4th submit with no free pooled slot returns -1 (caller backs off)
    expect(b.submit('tree')).toBe(-1);
  });

  it('releases and reuses a slot', () => {
    const b = new InstancedPropBatcher({ maxPerBatch: 2 });
    b.submit('rock');
    b.submit('rock');
    expect(b.getCount('rock')).toBe(2);
    b.release('rock');
    expect(b.getCount('rock')).toBe(1);
    expect(b.total).toBe(1);
  });

  it('tracks multiple signatures independently', () => {
    const b = new InstancedPropBatcher({ maxPerBatch: 4 });
    b.submit('tree');
    b.submit('rock');
    b.submit('tree');
    expect(b.getCount('tree')).toBe(2);
    expect(b.getCount('rock')).toBe(1);
    expect(b.batchCount).toBe(2);
    expect(b.total).toBe(3);
  });

  it('dispose clears all batches', () => {
    const b = new InstancedPropBatcher();
    b.submit('tree');
    b.submit('rock');
    expect(b.total).toBe(2);
    b.dispose();
    expect(b.total).toBe(0);
    expect(b.batchCount).toBe(0);
  });
});
