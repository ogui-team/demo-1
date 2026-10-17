/**
 * GatherSystem — dual-path gather (foliage melee OR kill enemy).
 *
 * Deterministic because the 600 ms cooldown is measured against the real clock
 * and two direct calls always land inside it; no clock-faking needed here.
 */

import { describe, expect, it } from 'vitest';

import { GatherSystem } from '@engine/2-systems/gameplay/systems/gather/GatherSystem';
import { PLANT_X_RESOURCE_ID } from '@shared/contracts';

const PLAYER = 'player_under_test';

function makeHarness() {
  const granted: Array<{ playerId: string; resourceId: string; amount: number }> = [];
  const system = new GatherSystem({
    recordGather: (_playerId, resourceId, amount) => {
      granted.push({ playerId: PLAYER, resourceId, amount: amount ?? 1 });
    },
  });
  return { system, granted };
}

describe('GatherSystem nodes', () => {
  it('registers and lists gather nodes', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });

    expect(system.getNodes()).toHaveLength(1);
    expect(system.getNode('node_1')!.resourceId).toBe('plant_x');
    expect(system.getNode('missing')).toBeNull();
  });

  it('removes a node', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    system.removeNode('node_1');
    expect(system.getNodes()).toHaveLength(0);
    expect(system.getNode('node_1')).toBeNull();
  });
});

describe('GatherSystem foliage path', () => {
  it('credits plant X on the first gather and refuses the second while on cooldown', () => {
    const { system, granted } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });

    const first = system.gatherFoliage(PLAYER, 'node_1');
    expect(first).toMatchObject({ ok: true, resourceId: 'plant_x', amount: 1 });
    expect(granted).toEqual([{ playerId: PLAYER, resourceId: 'plant_x', amount: 1 }]);

    const second = system.gatherFoliage(PLAYER, 'node_1');
    expect(second).toMatchObject({ ok: false, reason: 'on-cooldown' });
    expect(granted).toHaveLength(1);
  });

  it('refuses an unknown node', () => {
    const { system, granted } = makeHarness();
    const result = system.gatherFoliage(PLAYER, 'no_such_node');
    expect(result).toMatchObject({ ok: false, reason: 'not-in-range' });
    expect(granted).toHaveLength(0);
  });

  it('isOnCooldown is true right after a gather', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    expect(system.isOnCooldown(PLAYER)).toBe(false);
    system.gatherFoliage(PLAYER, 'node_1');
    expect(system.isOnCooldown(PLAYER)).toBe(true);
  });
});

describe('GatherSystem kill-enemy path (dual path)', () => {
  it('credits plant X when a kill pays into gather', () => {
    const { system, granted } = makeHarness();
    const result = system.creditKillAsGather(PLAYER);
    expect(result).toMatchObject({ ok: true, resourceId: 'plant_x', amount: 1 });
    expect(granted).toEqual([{ playerId: PLAYER, resourceId: 'plant_x', amount: 1 }]);
  });

  it('respects the same cooldown as foliage gathering', () => {
    const { system, granted } = makeHarness();
    system.creditKillAsGather(PLAYER);
    expect(system.creditKillAsGather(PLAYER)).toMatchObject({ ok: false, reason: 'on-cooldown' });
    expect(granted).toHaveLength(1);
  });

  it('refuses when no quest port is bound', () => {
    const system = new GatherSystem({ recordGather: null as unknown as (() => void) });
    expect(system.creditKillAsGather(PLAYER)).toMatchObject({ ok: false, reason: 'no-port' });
  });
});

describe('PLANT_X_RESOURCE_ID', () => {
  it('is the shared resource id both paths pay into', () => {
    expect(PLANT_X_RESOURCE_ID).toBe('plant_x');
  });
});
