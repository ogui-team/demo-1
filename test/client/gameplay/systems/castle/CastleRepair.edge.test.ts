import { describe, expect, it } from 'vitest';

import { CastleRepairSystem } from '@engine/2-systems/gameplay/systems/castle/CastleRepairSystem';
import { CASTLE_REPAIR_RESOURCE_ID } from '@shared/contracts';

const PLAYER = 'player_under_test';

function makeHarness() {
  const granted: Array<{ playerId: string; resourceId: string; amount: number }> = [];
  const system = new CastleRepairSystem({
    recordGather: (_playerId, resourceId, amount) => {
      granted.push({ playerId: PLAYER, resourceId, amount: amount ?? 1 });
    },
  });
  return { system, granted };
}

describe('CastleRepairSystem disposed and edge guards', () => {
  it('collectFragment returns no-port after dispose', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    system.dispose();
    expect(system.collectFragment(id, PLAYER)).toMatchObject({ ok: false, reason: 'no-port' });
  });

  it('spawnFragment produces unique ids', () => {
    const { system } = makeHarness();
    const a = system.spawnFragment(1, 2, 3);
    const b = system.spawnFragment(1, 2, 3);
    expect(a).not.toBe(b);
  });

  it('repairFragment returns false for an unknown fragment', () => {
    const { system } = makeHarness();
    expect(system.repairFragment('no_such')).toBe(false);
  });

  it('repairFragment returns false for a flying fragment', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    expect(system.repairFragment(id)).toBe(false);
  });

  it('removeFragment returns false for an unknown fragment', () => {
    const { system } = makeHarness();
    expect(system.removeFragment('no_such')).toBe(false);
  });

  it('getFlyingCount drops to zero after collection', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    expect(system.getFlyingCount()).toBe(1);
    system.collectFragment(id, PLAYER);
    expect(system.getFlyingCount()).toBe(0);
  });

  it('fragments list is empty after dispose', () => {
    const { system } = makeHarness();
    system.spawnFragment(4, 6, 20);
    system.dispose();
    expect(system.getFragments()).toHaveLength(0);
    expect(system.getFragment('any')).toBeNull();
  });

  it('CASTLE_REPAIR_RESOURCE_ID is castle_stone', () => {
    expect(CASTLE_REPAIR_RESOURCE_ID).toBe('castle_stone');
  });
});
