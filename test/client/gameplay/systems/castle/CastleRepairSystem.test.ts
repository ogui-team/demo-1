/**
 * CastleRepairSystem — fliegende rote Turmfragmente, eingesammelt für das
 * Castle-Repair-Quest (`castle_stone` gather objective).
 */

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

describe('CastleRepairSystem fragments', () => {
  it('spawns flying fragments and counts them', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);

    expect(system.getFlyingCount()).toBe(1);
    const frag = system.getFragment(id);
    expect(frag).toMatchObject({ id, x: 4, y: 6, z: 20, state: 'flying' });
    expect(system.getFragments()).toHaveLength(1);
  });

  it('getFragment returns null for an unknown id', () => {
    const { system } = makeHarness();
    expect(system.getFragment('no_such_fragment')).toBeNull();
  });
});

describe('CastleRepairSystem collection', () => {
  it('collects a flying fragment and credits castle_stone to the gather quest', () => {
    const { system, granted } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);

    const result = system.collectFragment(id, PLAYER);
    expect(result).toMatchObject({ ok: true, fragmentId: id });
    expect(granted).toEqual([{ playerId: PLAYER, resourceId: 'castle_stone', amount: 1 }]);

    const frag = system.getFragment(id);
    expect(frag!.state).toBe('collected');
    expect(system.getFlyingCount()).toBe(0);
  });

  it('refuses to collect an unknown fragment', () => {
    const { system, granted } = makeHarness();
    expect(system.collectFragment('no_such', PLAYER)).toMatchObject({
      ok: false,
      reason: 'unknown-fragment',
    });
    expect(granted).toHaveLength(0);
  });

  it('refuses to collect an already-collected fragment', () => {
    const { system, granted } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    system.collectFragment(id, PLAYER);
    expect(system.collectFragment(id, PLAYER)).toMatchObject({
      ok: false,
      reason: 'already-collected',
    });
    expect(granted).toHaveLength(1);
  });

  it('refuses to collect a repaired fragment', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    system.collectFragment(id, PLAYER);
    system.repairFragment(id);
    expect(system.collectFragment(id, PLAYER)).toMatchObject({
      ok: false,
      reason: 'not-flying',
    });
  });

  it('repairFragment marks collected as repaired and removeFragment deletes it', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    system.collectFragment(id, PLAYER);
    expect(system.repairFragment(id)).toBe(true);
    expect(system.getFragment(id)!.state).toBe('repaired');
    expect(system.removeFragment(id)).toBe(true);
    expect(system.getFragment(id)).toBeNull();
    expect(system.removeFragment(id)).toBe(false);
  });

  it('repairFragment returns false for non-collected fragments', () => {
    const { system } = makeHarness();
    const id = system.spawnFragment(4, 6, 20);
    expect(system.repairFragment(id)).toBe(false); // still flying
  });
});

describe('CASTLE_REPAIR_RESOURCE_ID', () => {
  it('is the castle stone resource id', () => {
    expect(CASTLE_REPAIR_RESOURCE_ID).toBe('castle_stone');
  });
});
