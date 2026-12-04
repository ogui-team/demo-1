/**
 * GoldBalance — the server's answer to "what is this player worth".
 *
 * WHY THE FAKE INVENTORY
 * ----------------------
 * `GoldBalancePorts` is a port precisely so this can be tested without the
 * disk-backed `InventoryManager`. The behaviour under test is arithmetic over a
 * grid and a drain order; both are observable through a fake, and both would be
 * obscured by a real manager's caching and disk writes.
 *
 * THE THREE THINGS THAT MATTER
 * -----------------------------
 * 1. Five denominations are ONE balance. A checker that counted `gold_coin`
 *    alone would report zero for a player holding only elite gold — the exact bug
 *    that made the tiered loot rows unspendable.
 * 2. A stackable is not one stack. `giveItem` creates a second `GridItem` past
 *    `maxStack`, so a rich player has several gold rows and every read must sum
 *    across them.
 * 3. An unknown player is NOT a broke player. `canAfford` fails closed, because
 *    treating "could not read the inventory" as "affordable" is a free-items bug.
 */

import { describe, expect, it } from 'vitest';

import {
  canAfford,
  getGoldBalance,
  spendGold,
  type GoldBalancePorts,
} from '../../server/src/gameplay/GoldBalance';
import type { GridInventory, GridItem } from '../../server/src/system/InventoryManager';

const PLAYER = 'player_under_test';

function makeItem(itemId: string, quantity: number): GridItem {
  return {
    instanceId: `inst_${itemId}_${quantity}`,
    itemId,
    gridX: 0,
    gridY: 0,
    quantity,
    equipped: false,
  };
}

function makeInventory(items: GridItem[]): GridInventory {
  return {
    playerId: PLAYER,
    cols: 10,
    rows: 6,
    items,
    equipment: {},
    equippedWeapon: null,
    equippedArmor: null,
    toolbarPins: {},
    version: 1,
  };
}

/** A port over a mutable grid, with a debit that behaves like the real one. */
function makePorts(initial: GridItem[] | null) {
  const items = initial === null ? null : [...initial];
  const debits: Array<{ itemId: string; quantity: number }> = [];
  let refuseDebits = false;

  const ports: GoldBalancePorts = {
    getInventory: () => (items === null ? null : makeInventory(items)),
    removeItem: (_playerId, itemId, quantity) => {
      if (refuseDebits) return false;
      const stack = items?.find((i) => i.itemId === itemId && i.quantity > 0);
      if (!stack || stack.quantity < quantity) return false;
      debits.push({ itemId, quantity });
      stack.quantity -= quantity;
      if (stack.quantity === 0 && items) {
        const idx = items.indexOf(stack);
        if (idx !== -1) items.splice(idx, 1);
      }
      return true;
    },
  };

  return {
    ports,
    debits,
    setRefusing(value: boolean) {
      refuseDebits = value;
    },
    has: (itemId: string) => items?.some((i) => i.itemId === itemId) ?? false,
  };
}

describe('getGoldBalance', () => {
  it('sums every gold denomination into one balance', () => {
    const harness = makePorts([
      makeItem('gold_coin', 99),
      makeItem('gold_small', 12),
      makeItem('gold_elite', 340),
      makeItem('health_small', 2),
      makeItem('weapon_pistol', 1),
    ]);

    const balance = getGoldBalance(PLAYER, harness.ports);

    expect(balance.known).toBe(true);
    // 99 + 12 + 340. The `health_small` and the pistol are not money and must not
    // appear in the total.
    expect(balance.total).toBe(451);
    expect(balance.byItemId).toEqual({
      gold_coin: 99,
      gold_small: 12,
      gold_elite: 340,
    });
  });

  it('sums across several stacks of the same denomination', () => {
    // `giveItem` pushes a second row past `maxStack`, so a player over 99 gold
    // has more than one `gold_coin` row. Reading only the first would under-report
    // a rich player as a poor one.
    const harness = makePorts([
      makeItem('gold_coin', 99),
      makeItem('gold_coin', 99),
      makeItem('gold_coin', 40),
    ]);

    expect(getGoldBalance(PLAYER, harness.ports).total).toBe(238);
  });

  it('reports an unloaded player as unknown rather than as zero', () => {
    const harness = makePorts(null);

    const balance = getGoldBalance(PLAYER, harness.ports);

    // `known: false` is the whole point. Zero would be a lie that reads as
    // "broke", and a quest turn-in would then charge a player nobody can price.
    expect(balance.known).toBe(false);
    expect(balance.total).toBe(0);
  });

  it('ignores a corrupt quantity rather than pricing a player below zero', () => {
    const harness = makePorts([
      makeItem('gold_coin', Number.NaN),
      makeItem('gold_small', -50),
      makeItem('gold_elite', 10),
    ]);

    // 10, not NaN and not -40. A persisted grid with a bad number must not make
    // the balance unspendable and unpriceable.
    expect(getGoldBalance(PLAYER, harness.ports).total).toBe(10);
  });
});

describe('canAfford', () => {
  it('is true only when the balance covers the price', () => {
    const harness = makePorts([makeItem('gold_elite', 400)]);

    // Exactly affordable is affordable: the comparison is `>=`, and a strict `>`
    // here would make a price that a balance precisely covers unpayable — which
    // is a rounding-shaped bug that only shows up at the boundary nobody tests.
    expect(canAfford(PLAYER, 400, harness.ports)).toBe(true);
    expect(canAfford(PLAYER, 401, harness.ports)).toBe(false);
    // And the elite-only balance really is the whole balance: a checker that
    // counted `gold_coin` alone would have refused all three of these.
    expect(canAfford(PLAYER, 1_500, harness.ports)).toBe(false);
  });

  it('fails closed for an unloaded player', () => {
    const harness = makePorts(null);

    // The load-bearing case. "Could not read the player" must not be treated as
    // "the player can afford it".
    expect(canAfford(PLAYER, 0, harness.ports)).toBe(false);
  });
});

describe('spendGold', () => {
  it('refuses a price that spans denominations the player does not hold enough of', () => {
    const harness = makePorts([makeItem('gold_coin', 99), makeItem('gold_elite', 340)]);

    const result = spendGold(PLAYER, 1_500, harness.ports);

    // 99 + 340 is 439. The refusal path is asserted here rather than a happy
    // path, because a refusal is where a partial debit would hide.
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insufficient-gold');
  });

  it('debits a price that spans several stacks', () => {
    const harness = makePorts([makeItem('gold_coin', 99), makeItem('gold_small', 200)]);

    const result = spendGold(PLAYER, 250, harness.ports);

    expect(result.ok).toBe(true);
    expect(result.remaining).toBe(49);
    expect(harness.has('gold_coin')).toBe(false);
  });

  it('changes nothing when the player cannot afford it', () => {
    const harness = makePorts([makeItem('gold_coin', 40)]);

    const result = spendGold(PLAYER, 1_500, harness.ports);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('insufficient-gold');
    // All-or-nothing: the stack is untouched, so a refused price never leaves the
    // player short of a charge they did not receive.
    expect(harness.debits).toEqual([]);
    expect(harness.has('gold_coin')).toBe(true);
  });

  it('refuses for an unloaded player without touching anything', () => {
    const harness = makePorts(null);

    expect(spendGold(PLAYER, 10, harness.ports)).toEqual({
      ok: false,
      reason: 'unknown-player',
    });
  });

  it('reports an inventory refusal instead of silently half-charging', () => {
    const harness = makePorts([makeItem('gold_coin', 99), makeItem('gold_small', 200)]);
    harness.setRefusing(true);

    // A price that the balance covers, so this is not an affordability failure —
    // the debit itself is refused, which is the case that must not be swallowed.
    const result = spendGold(PLAYER, 50, harness.ports);

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('inventory-refused');
  });

  it('rejects a non-positive amount', () => {
    const harness = makePorts([makeItem('gold_coin', 500)]);

    expect(spendGold(PLAYER, 0, harness.ports).ok).toBe(false);
    expect(spendGold(PLAYER, -10, harness.ports).ok).toBe(false);
  });
});
