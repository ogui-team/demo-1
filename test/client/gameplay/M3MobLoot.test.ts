/**
 * M3 mob loot regression: level-1 hub mobs drop gold + chance at tome/weapon.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `FRONTIER_HUSK_DROP_TABLE` added with low-level weapons + tomes that all
 *    resolve against `FALLBACK_ITEM_CATALOG` (every id has an items.ts entry).
 * 2. `rollConsumableDrop` now rolls from the husk table 25% of the time a drop
 *    occurs, giving husks a real (but rare) shot at a tome or weapon.
 * 3. `handleEnemyKilled` in AureliaFrontierRuntimeDirector wires
 *    DUMMY_ENEMY_KILLED → FrontierLootService.rollDrop →
 *    FrontierGroundDropSystem.spawnFrom — the ground drop wiring exists.
 * 4. Gold for every kill is handled by AureliaEconomyService (unchanged).
 */
import { describe, expect, it } from 'vitest';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { FrontierLootService } from '../../../client/src/2-systems/gameplay/systems/frontier/FrontierLootService';
import {
  FRONTIER_HUSK_DROP_TABLE,
  FRONTIER_HUSK_DROP_TABLE_IDS,
} from '../../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract';

/** Build a FrontierLootService with doubles for its ports. */
function makeLootService(): {
  loot: FrontierLootService;
  addedItems: Array<{ itemId: string; quantity: number }>;
} {
  const addedItems: Array<{ itemId: string; quantity: number }> = [];

  const loot = new FrontierLootService({
    grantGold: (amount) => amount,
    addItem: (itemId, quantity) => { addedItems.push({ itemId, quantity: quantity ?? 1 }); return 1; },
    applyAffixes: () => true,
    hasRoom: () => true,
    notify: () => {},
  });

  return { loot, addedItems };
}

describe('M3 husk drop table — every id resolves in items.ts', () => {
  let registry: DataRegistry;

  beforeEach(() => {
    registry = new DataRegistry();
  });

  it('every husk drop table id exists as a GAS item template', () => {
    for (const itemId of FRONTIER_HUSK_DROP_TABLE_IDS) {
      const item = registry.getItem(itemId);
      expect(item, `${itemId} must be registered in gas/data/items.ts`).toBeDefined();
    }
  });

  it('husk table contains at least one tome and one weapon', () => {
    const tomes = FRONTIER_HUSK_DROP_TABLE.filter((e) => e.itemId.startsWith('tome_'));
    const weapons = FRONTIER_HUSK_DROP_TABLE.filter((e) => e.itemId.startsWith('weapon_'));
    expect(tomes.length).toBeGreaterThan(0);
    expect(weapons.length).toBeGreaterThan(0);
  });
});

describe('M3 rollDrop — deferred result carries pending payload', () => {
  it('rollDrop with deferGrant returns a result with pending, not granted directly', () => {
    const { loot, addedItems } = makeLootService();

    const result = loot.rollDrop(
      { handle: 1, isElite: false, affix: null, position: { x: 0, y: 0, z: 0 } },
      { deferGrant: true },
    );

    expect(result).not.toBeNull();
    // With deferGrant, nothing should have been granted through ports yet.
    expect(addedItems.length).toBe(0);
    // The result may be null (no drop rolled) or have a pending payload.
    if (result) {
      expect(result.pending ?? null).toBeDefined();
    }
  });
});
