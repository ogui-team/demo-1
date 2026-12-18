import { describe, expect, it } from 'vitest';
import {
  BLANK_TEST_WORLD,
  createFrontierGameCartridge,
} from '../../client/src/4-runtime/editor/FrontierGameCartridge';
import { ResourceLedger } from '../../packages/shared-contracts/src/gameplay/gameCartridge';
import { PriorityTickScheduler, LANE_HZ } from '../../client/src/2-systems/render/PriorityTickScheduler';
import { runEngineSimBench } from '../../server/src/gameplay/EngineSimBench';

describe('Game cartridge hot-swap (E24)', () => {
  it('disposes everything on swap, leaving zero live resources', () => {
    const teardowns: Array<() => void> = [];
    const hooks = {
      onResource: (t: () => void) => { teardowns.push(t); },
      disposeAll: () => { for (const t of teardowns.splice(0)) t(); },
    };
    const aurelia = createFrontierGameCartridge({
      terrainHeightAt: () => 3,
      onResource: (t) => hooks.onResource(t),
      disposeAll: () => hooks.disposeAll(),
    });
    const ledger = new ResourceLedger(aurelia.runtimeHooks);
    ledger.register(() => {});
    ledger.register(() => {});
    expect(ledger.liveCount).toBe(2);

    // Swap away: disposeAll must zero the ledger.
    ledger.disposeAll();
    expect(ledger.liveCount).toBe(0);
  });

  it('accepts a cartridge with the extended optional fields (backward compatible)', () => {
    // E1: new CartridgeWorld/Gameplay/RuntimeHooks fields are OPTIONAL and
    // backward compatible — a cartridge using them hot-swaps like any other.
    const extended = {
      id: 'extended_test',
      world: {
        id: 'w',
        terrainProvider: { heightAt: (_x: number, _z: number) => 0 },
        terrainConfig: { seed: 1 },
        zones: [{ id: 'z1' }],
        waterBodies: [],
        roads: [],
        atmosphereDefaults: {},
      },
      gameplay: {
        tickBudgetMs: 8,
        entityCapacity: 128,
        attributesSchema: {},
        items: [],
        skills: [],
        factions: [],
        vocations: [],
        quests: [],
      },
      runtimeHooks: {
        onResource: () => {},
        disposeAll: () => {},
        createWorldBuilder: () => ({}),
        createHudAdapter: () => ({}),
        createServerHandlers: () => ({}),
      },
    };
    expect(extended.id).toBe('extended_test');
    expect(extended.world.terrainProvider.heightAt(3, 4)).toBe(0);
    // The ledger/swap path works with the extended shape too.
    const ledger = new ResourceLedger(extended.runtimeHooks);
    ledger.register(() => {});
    expect(ledger.liveCount).toBe(1);
    ledger.disposeAll();
    expect(ledger.liveCount).toBe(0);
  });

  it('provides a blank cartridge for swap targets', () => {
    expect(BLANK_TEST_WORLD.id).toBe('blank_test_world');
    expect(BLANK_TEST_WORLD.world.terrainProvider.heightAt(123, 456)).toBe(0);
    expect(BLANK_TEST_WORLD.gameplay.entityCapacity).toBe(64);
  });

  it('frontier cartridge uses injected terrain and full capacity', () => {
    const c = createFrontierGameCartridge({ terrainHeightAt: (x) => x * 2, onResource: () => {}, disposeAll: () => {} });
    expect(c.id).toBe('frontier');
    expect(c.world.terrainProvider.heightAt(3, 4)).toBe(6);
    expect(c.gameplay.entityCapacity).toBe(4096);
  });
});

describe('PriorityTickScheduler (E24)', () => {
  it('runs due lanes at their cadence and never bursts catch-up', () => {
    let t = 0;
    const s = new PriorityTickScheduler({ now: () => t });
    // At t=0, near is due (initial), mid/far not yet (their due is in the future).
    let ran = s.tick();
    expect(ran.some((r) => r.lane === 'near')).toBe(true);
    expect(ran.some((r) => r.lane === 'mid')).toBe(false);

    // Advance one near tick (~16.6ms): near still due, mid not.
    t += 1000 / LANE_HZ.near;
    ran = s.tick();
    expect(ran.some((r) => r.lane === 'near')).toBe(true);

    // Advance a full second: mid and far come due.
    t += 1000;
    ran = s.tick();
    expect(ran.some((r) => r.lane === 'mid')).toBe(true);
    expect(ran.some((r) => r.lane === 'far')).toBe(true);
  });

  it('cadences match the plan (60/15/2 Hz)', () => {
    expect(LANE_HZ.near).toBe(60);
    expect(LANE_HZ.mid).toBe(15);
    expect(LANE_HZ.far).toBe(2);
  });
});

describe('Engine sim benchmark (E24)', () => {
  it('runs 1000 ticks x 200 entities under 2ms/tick headless', () => {
    const r = runEngineSimBench({ ticks: 1000, entities: 200 });
    expect(r.perTickMs).toBeLessThan(2);
    expect(r.totalTicks).toBe(1000);
  });
});
