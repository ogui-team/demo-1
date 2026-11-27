// @vitest-environment happy-dom
// Milestone 20 — world partition cells, streaming, HLOD error.

import { describe, expect, it } from 'vitest';
import { applyStreaming, cellKey, cellsInBounds, qemError, type StreamCell } from '@engine/1-kernel/core/public-api';

describe('WorldPartition', () => {
  it('computes cells overlapping bounds', () => {
    const cells = cellsInBounds({ x: 0, y: 0, z: 0 }, { x: 65, y: 0, z: 65 }, 64);
    expect(cells.length).toBe(4); // 2×2
  });

  it('streams cells by bounds without destroying others', () => {
    const cells: StreamCell[] = [
      { key: cellKey({ cx: 0, cz: 0 }), loaded: false },
      { key: cellKey({ cx: 5, cz: 5 }), loaded: false },
    ];
    applyStreaming(cells, { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 10 }, 64);
    expect(cells[0]!.loaded).toBe(true);
    expect(cells[1]!.loaded).toBe(false);
  });

  it('qem error is squared distance', () => {
    expect(qemError({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 })).toBe(25);
  });
});