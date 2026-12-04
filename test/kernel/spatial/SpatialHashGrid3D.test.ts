import { describe, expect, it } from 'vitest';
import {
  SpatialHashGrid3D,
  type EntityId,
} from '../../../client/src/1-kernel/spatial/SpatialHashGrid3D';
import { Vec3 } from '../../../client/src/1-kernel/core/runtime';

const v = (x: number, y: number, z: number): Vec3 => new Vec3(x, y, z);

describe('SpatialHashGrid3D', () => {
  it('inserts and reports count / has', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4));
    grid.insert('b', v(10, 10, 10), v(14, 14, 14));
    expect(grid.count).toBe(2);
    expect(grid.has('a')).toBe(true);
    expect(grid.has('c')).toBe(false);
  });

  it('queryPoint finds entities in the cell', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4)); // cell (0,0,0)
    grid.insert('b', v(32, 0, 0), v(36, 4, 4)); // cell (2,0,0)
    const scratch: EntityId[] = [];
    const found = grid.queryPoint(v(2, 2, 2), scratch);
    expect(found).toContain('a');
    expect(found).not.toContain('b');
  });

  it('queryRadius finds entities near center (broadphase)', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4));
    grid.insert('b', v(100, 0, 0), v(104, 4, 4));
    const scratch: EntityId[] = [];
    const found = grid.queryRadius(v(2, 2, 2), 10, scratch);
    expect(found).toContain('a');
    expect(found).not.toContain('b');
  });

  it('queryAABB finds overlapping entities', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(10, 10, 10));
    grid.insert('b', v(100, 0, 0), v(110, 10, 10));
    const scratch: EntityId[] = [];
    const found = grid.queryAABB(v(0, 0, 0), v(20, 20, 20), scratch);
    expect(found).toContain('a');
    expect(found).not.toContain('b');
  });

  it('removes entities', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4));
    expect(grid.remove('a')).toBe(true);
    expect(grid.has('a')).toBe(false);
    expect(grid.count).toBe(0);
    expect(grid.remove('a')).toBe(false); // already gone
  });

  it('update moves an entity to new bounds', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4));
    grid.update('a', v(100, 0, 0), v(104, 4, 4));
    const scratch: EntityId[] = [];
    expect(grid.queryPoint(v(2, 2, 2), scratch)).not.toContain('a');
    expect(grid.queryPoint(v(102, 2, 2), scratch)).toContain('a');
  });

  it('dedupes entities spanning multiple cells', () => {
    const grid = new SpatialHashGrid3D(4); // small cells -> entity spans many
    grid.insert('big', v(0, 0, 0), v(20, 20, 20));
    const scratch: EntityId[] = [];
    const found = grid.queryAABB(v(0, 0, 0), v(20, 20, 20), scratch);
    const bigCount = found.filter((id) => id === 'big').length;
    expect(bigCount).toBe(1); // deduped
    expect(found).toHaveLength(1);
  });

  it('queryPoint returns empty for empty grid', () => {
    const grid = new SpatialHashGrid3D(16);
    const scratch: EntityId[] = [];
    expect(grid.queryPoint(v(0, 0, 0), scratch)).toHaveLength(0);
  });

  it('clear empties the grid', () => {
    const grid = new SpatialHashGrid3D(16);
    grid.insert('a', v(0, 0, 0), v(4, 4, 4));
    grid.clear();
    expect(grid.count).toBe(0);
    expect(grid.has('a')).toBe(false);
  });

  it('rejects non-positive cellSize', () => {
    expect(() => new SpatialHashGrid3D(0)).toThrow(/cellSize/);
    expect(() => new SpatialHashGrid3D(-1)).toThrow(/cellSize/);
  });
});
