import { describe, expect, it } from 'vitest';
import { DynamicBVH, type EntityId } from '../../../client/src/1-kernel/spatial/DynamicBVH';
import { Vec3 } from '../../../client/src/1-kernel/core/runtime';

const v = (x: number, y: number, z: number): Vec3 => new Vec3(x, y, z);

describe('DynamicBVH', () => {
  it('inserts and reports count / has / isEmpty', () => {
    const bvh = new DynamicBVH();
    expect(bvh.isEmpty).toBe(true);
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    bvh.insert('b', v(10, 10, 10), v(14, 14, 14));
    expect(bvh.isEmpty).toBe(false);
    expect(bvh.entityCount).toBe(2);
    expect(bvh.has('a')).toBe(true);
    expect(bvh.has('c')).toBe(false);
  });

  it('queryAABB finds overlapping entities', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(10, 10, 10));
    bvh.insert('b', v(100, 0, 0), v(110, 10, 10));
    const scratch: EntityId[] = [];
    const found = bvh.queryAABB(v(0, 0, 0), v(20, 20, 20), scratch);
    expect(found).toContain('a');
    expect(found).not.toContain('b');
  });

  it('queryRay finds entities along the ray', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(2, 2, 2)); // on the ray from origin along +X
    bvh.insert('b', v(100, 10, 10), v(102, 12, 12)); // off the ray (y,z = 10..12)
    const scratch: EntityId[] = [];
    const found = bvh.queryRay(v(0, 0, 0), v(1, 0, 0), scratch);
    expect(found).toContain('a');
    expect(found).not.toContain('b');
  });

  it('queryRay returns empty for ray missing everything', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(10, 10, 10), v(12, 12, 12));
    const scratch: EntityId[] = [];
    const found = bvh.queryRay(v(0, 0, 0), v(1, 0, 0), scratch);
    expect(found).toHaveLength(0);
  });

  it('update moves an entity and queries track it', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    bvh.update('a', v(100, 0, 0), v(104, 4, 4));
    const scratch: EntityId[] = [];
    expect(bvh.queryAABB(v(0, 0, 0), v(20, 20, 20), scratch)).not.toContain('a');
    expect(bvh.queryAABB(v(100, 0, 0), v(110, 10, 10), scratch)).toContain('a');
  });

  it('remove removes an entity', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    expect(bvh.remove('a')).toBe(true);
    expect(bvh.has('a')).toBe(false);
    expect(bvh.entityCount).toBe(0);
    expect(bvh.remove('a')).toBe(false);
    expect(bvh.isEmpty).toBe(true);
  });

  it('reinsert after remove works', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    bvh.remove('a');
    bvh.insert('a', v(50, 50, 50), v(54, 54, 54));
    expect(bvh.has('a')).toBe(true);
    expect(bvh.entityCount).toBe(1);
    const scratch: EntityId[] = [];
    expect(bvh.queryAABB(v(50, 50, 50), v(60, 60, 60), scratch)).toContain('a');
  });

  it('refit recomputes root bounds', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    bvh.insert('b', v(10, 10, 10), v(14, 14, 14));
    const bounds = bvh.getBounds();
    expect(bounds).toBeDefined();
    expect(bounds!.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(bounds!.max).toEqual({ x: 14, y: 14, z: 14 });
  });

  it('getBounds is null when empty', () => {
    const bvh = new DynamicBVH();
    expect(bvh.getBounds()).toBeNull();
  });

  it('empty queries return empty', () => {
    const bvh = new DynamicBVH();
    const scratch: EntityId[] = [];
    expect(bvh.queryAABB(v(0, 0, 0), v(10, 10, 10), scratch)).toHaveLength(0);
    expect(bvh.queryRay(v(0, 0, 0), v(1, 0, 0), scratch)).toHaveLength(0);
  });

  it('nodeCount reflects allocated nodes', () => {
    const bvh = new DynamicBVH();
    bvh.insert('a', v(0, 0, 0), v(4, 4, 4));
    expect(bvh.nodeCount).toBeGreaterThan(0);
  });
});
