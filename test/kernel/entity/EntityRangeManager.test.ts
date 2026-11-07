import { describe, expect, it } from 'vitest';
import {
  EntityRangeManager,
  type StaticEntityId,
  type DynamicEntityId,
} from '../../../client/src/1-kernel/entity/EntityRangeManager';

describe('EntityRangeManager', () => {
  const manager = new EntityRangeManager(4, 6);

  it('exposes the partition layout', () => {
    const layout = manager.layoutValue;
    expect(layout.staticStart).toBe(0);
    expect(layout.staticEnd).toBe(4);
    expect(layout.dynamicStart).toBe(4);
    expect(layout.dynamicEnd).toBe(10);
  });

  it('rangeOf classifies ids correctly', () => {
    expect(manager.rangeOf(0)).toBe('static');
    expect(manager.rangeOf(3)).toBe('static');
    expect(manager.rangeOf(4)).toBe('dynamic');
    expect(manager.rangeOf(9)).toBe('dynamic');
    expect(manager.rangeOf(10)).toBeNull();
    expect(manager.rangeOf(-1)).toBeNull();
  });

  it('allocates static ids monotonically from 0', () => {
    const m = new EntityRangeManager(3, 3);
    const a = m.allocateStatic() as StaticEntityId;
    const b = m.allocateStatic() as StaticEntityId;
    const c = m.allocateStatic() as StaticEntityId;
    expect(a).toBe(0);
    expect(b).toBe(1);
    expect(c).toBe(2);
    expect(m.staticSlice).toEqual(new Uint32Array([0, 1, 2]));
    expect(m.allocateStatic()).toBeNull(); // full
  });

  it('allocates dynamic ids from the dynamic start', () => {
    const m = new EntityRangeManager(4, 6);
    const a = m.allocateDynamic() as DynamicEntityId;
    const b = m.allocateDynamic() as DynamicEntityId;
    expect(a).toBe(4);
    expect(b).toBe(5);
    expect(m.dynamicCount).toBe(2);
  });

  it('frees dynamic ids and recycles them', () => {
    const m = new EntityRangeManager(4, 6);
    const a = m.allocateDynamic() as DynamicEntityId; // 4
    const b = m.allocateDynamic() as DynamicEntityId; // 5
    expect(m.freeDynamic(a)).toBe(true);
    expect(m.has(a)).toBe(false);
    const c = m.allocateDynamic() as DynamicEntityId; // recycles 4
    expect(c).toBe(4);
    expect(m.has(b)).toBe(true);
    expect(m.has(a)).toBe(true); // id 4 is live again (held by c)
    expect(m.freeDynamic(c)).toBe(true);
    expect(m.freeDynamic(c)).toBe(false); // already freed
    expect(m.freeDynamic(999)).toBe(false); // out of range
  });

  it('compactDynamic packs live ids contiguously', () => {
    const m = new EntityRangeManager(4, 6);
    m.allocateDynamic(); // 4
    const b = m.allocateDynamic() as DynamicEntityId; // 5
    const c = m.allocateDynamic() as DynamicEntityId; // 6
    m.freeDynamic(b); // free 5
    const scratch = new Uint32Array(6);
    const n = m.compactDynamic(scratch);
    expect(n).toBe(2);
    expect(scratch.subarray(0, n)).toEqual(new Uint32Array([4, 6]));
  });

  it('staticSlice reflects allocated static ids', () => {
    const m = new EntityRangeManager(5, 5);
    m.allocateStatic();
    m.allocateStatic();
    expect(m.staticSlice).toEqual(new Uint32Array([0, 1]));
    expect(m.staticCount).toBe(2);
  });

  it('totalCount is static + dynamic', () => {
    const m = new EntityRangeManager(4, 6);
    m.allocateStatic();
    m.allocateDynamic();
    expect(m.totalCount).toBe(2);
  });
});
