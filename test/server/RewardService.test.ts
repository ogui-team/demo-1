import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { grantReward } from '../../server/src/gameplay/RewardService';
import { inventoryManager, setInventoryPersistence, type InventoryPersistencePort } from '../../server/src/system/InventoryManager';

function memPersistence(): InventoryPersistencePort & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    load: (p) => store.get(p) ?? null,
    save: (p, json) => { store.set(p, json); },
  };
}

describe('RewardService (E25/E16 durable delivery)', () => {
  let mem: ReturnType<typeof memPersistence>;
  beforeEach(() => {
    mem = memPersistence();
    setInventoryPersistence(mem);
  });
  afterEach(() => {
    setInventoryPersistence(null);
  });

  it('grants gold as gold_coin and an item into the real inventory', () => {
    const r = grantReward('p1', { gold: 100, itemId: 'sunroot' });
    expect(r.ok).toBe(true);
    expect(r.goldGranted).toBe(100);
    expect(r.itemGranted).toBe('sunroot');
    const inv = inventoryManager.getOrCreate('p1');
    const goldTotal = (inv.items ?? [])
      .filter((i) => i.itemId === 'gold_coin')
      .reduce((s, i) => s + (i.quantity ?? 0), 0);
    expect(goldTotal).toBe(100);
    expect(inv.items?.some((i) => i.itemId === 'sunroot')).toBe(true);
  });

  it('persists the granted reward through the port (survives reload)', () => {
    grantReward('p2', { gold: 50 });
    // Simulate a restart: new manager instance reads the same persisted store.
    setInventoryPersistence(mem);
    const inv = inventoryManager.getOrCreate('p2');
    expect(inv.items?.some((i) => i.itemId === 'gold_coin' && i.quantity >= 50)).toBe(true);
  });

  it('grants the easter-egg item (tide_toast) that the catalog defines', () => {
    // E25: egg_drowned_boathook rewards tide_toast; it must be a real catalog id
    // or the egg would pay out an item the client cannot resolve.
    const r = grantReward('p4', { itemId: 'tide_toast' });
    expect(r.ok).toBe(true);
    expect(r.itemGranted).toBe('tide_toast');
  });

  it('is additive across multiple grants (no overwrite)', () => {
    grantReward('p3', { gold: 10 });
    grantReward('p3', { gold: 20 });
    const inv = inventoryManager.getOrCreate('p3');
    const totalGold = (inv.items ?? [])
      .filter((i) => i.itemId === 'gold_coin')
      .reduce((s, i) => s + (i.quantity ?? 0), 0);
    expect(totalGold).toBe(30);
  });
});
