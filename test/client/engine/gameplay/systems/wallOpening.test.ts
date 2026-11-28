import { describe, expect, it } from 'vitest';
import { computeWallSegments } from '@engine/2-systems/gameplay/systems/world/wallOpening';

const WALL = { width: 4, height: 3, depth: 0.2 };

describe('computeWallSegments', () => {
  it('splits a doorway (sill 0) into left, right and lintel — no bottom', () => {
    const segs = computeWallSegments(WALL, { x: 1.5, width: 1, height: 2, sill: 0 });
    expect(segs.map((s) => s.name)).toEqual(['wall_left', 'wall_right', 'wall_top']);
    const byName = Object.fromEntries(segs.map((s) => [s.name, s]));
    // Left: 0..1.5 (width 1.5), centre x = 0.75 - 2 = -1.25.
    expect(byName.wall_left.size.width).toBeCloseTo(1.5);
    expect(byName.wall_left.position.x).toBeCloseTo(-1.25);
    expect(byName.wall_left.position.y).toBeCloseTo(1.5);
    // Right: 2.5..4 (width 1.5), centre x = 3.25 - 2 = 1.25.
    expect(byName.wall_right.size.width).toBeCloseTo(1.5);
    expect(byName.wall_right.position.x).toBeCloseTo(1.25);
    // Lintel over the opening: 1.5..2.5, y 2..3.
    expect(byName.wall_top.size.width).toBeCloseTo(1);
    expect(byName.wall_top.size.height).toBeCloseTo(1);
    expect(byName.wall_top.position.x).toBeCloseTo(0);
    expect(byName.wall_top.position.y).toBeCloseTo(2.5);
  });

  it('adds a bottom segment when the opening has a sill (a window)', () => {
    const segs = computeWallSegments(WALL, { x: 1.5, width: 1, height: 1, sill: 1 });
    expect(segs.map((s) => s.name)).toEqual(['wall_left', 'wall_right', 'wall_top', 'wall_bottom']);
    const bottom = segs.find((s) => s.name === 'wall_bottom')!;
    expect(bottom.size.height).toBeCloseTo(1);
    expect(bottom.position.y).toBeCloseTo(0.5);
  });

  it('a full-width opening leaves only the lintel (and sill)', () => {
    const segs = computeWallSegments(WALL, { x: 0, width: 4, height: 2, sill: 0 });
    expect(segs.map((s) => s.name)).toEqual(['wall_top']);
  });

  it('segments never have zero/negative size', () => {
    const segs = computeWallSegments(WALL, { x: 1, width: 2, height: 2, sill: 0 });
    for (const s of segs) {
      expect(s.size.width).toBeGreaterThan(0);
      expect(s.size.height).toBeGreaterThan(0);
    }
  });
});