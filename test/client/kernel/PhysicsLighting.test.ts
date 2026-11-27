// @vitest-environment happy-dom
//
// Milestone 9 (collision matrix / joints) + 8 (lighting).

import { describe, expect, it } from 'vitest';
import { LayerCollisionMatrix, clampJoint, probeLattice, resolvePostVolume } from '@engine/1-kernel/core/public-api';

describe('CollisionMatrix', () => {
  it('stores symmetric interactions and answers collides/overlaps', () => {
    const m = new LayerCollisionMatrix(['ground', 'player', 'trigger']);
    expect(m.collides('ground', 'player')).toBe(true); // default block
    m.set('player', 'trigger', 'overlap');
    expect(m.overlaps('player', 'trigger')).toBe(true);
    expect(m.overlaps('trigger', 'player')).toBe(true); // symmetric
    m.set('ground', 'trigger', 'ignore');
    expect(m.collides('ground', 'trigger')).toBe(false);
  });

  it('clamps joint angles to limits', () => {
    expect(clampJoint(2, -1, 1)).toBe(1);
    expect(clampJoint(-2, -1, 1)).toBe(-1);
    expect(clampJoint(0.5, -1, 1)).toBe(0.5);
  });
});

describe('Lighting', () => {
  it('places a probe lattice at the given spacing', () => {
    const probes = probeLattice({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 0 } }, 0.5);
    expect(probes.length).toBe(3); // x = 0, 0.5, 1.0
  });

  it('resolves the highest-priority active post volume', () => {
    const active = resolvePostVolume([
      { id: 'a', priority: 1, weight: 1 },
      { id: 'b', priority: 5, weight: 0.5 },
      { id: 'c', priority: 9, weight: 0 },
    ]);
    expect(active?.id).toBe('b');
  });
});