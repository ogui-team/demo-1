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

describe('GatherSystem disposed and port guards', () => {
  it('gatherFoliage returns no-port after dispose', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    system.dispose();
    expect(system.gatherFoliage(PLAYER, 'node_1')).toMatchObject({ ok: false, reason: 'no-port' });
  });

  it('gatherFoliage returns no-port when port is null', () => {
    const system = new GatherSystem({ recordGather: null as unknown as (() => void) });
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    expect(system.gatherFoliage(PLAYER, 'node_1')).toMatchObject({ ok: false, reason: 'no-port' });
  });

  it('gatherFoliage refuses an unknown node as not-in-range', () => {
    const { system, granted } = makeHarness();
    expect(system.gatherFoliage(PLAYER, 'missing')).toMatchObject({ ok: false, reason: 'not-in-range' });
    expect(granted).toHaveLength(0);
  });

  it('creditKillAsGather returns no-port after dispose', () => {
    const { system } = makeHarness();
    system.dispose();
    expect(system.creditKillAsGather(PLAYER)).toMatchObject({ ok: false, reason: 'no-port' });
  });

  it('nodes list is empty after dispose', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    system.dispose();
    expect(system.getNodes()).toHaveLength(0);
    expect(system.getNode('node_1')).toBeNull();
  });

  it('removeNode is idempotent', () => {
    const { system } = makeHarness();
    system.registerNode({ id: 'node_1', resourceId: 'plant_x', x: 10, z: 20, interactRange: 2.4 });
    system.removeNode('node_1');
    system.removeNode('node_1');
    expect(system.getNodes()).toHaveLength(0);
  });

  it('credits the shared PLANT_X_RESOURCE_ID on success', () => {
    const { system } = makeHarness();
    const result = system.creditKillAsGather(PLAYER);
    expect(result).toMatchObject({ ok: true, resourceId: PLANT_X_RESOURCE_ID, amount: 1 });
  });
});
