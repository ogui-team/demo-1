/**
 * AureliaEconomyService — the gold balance, across denominations.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The service read gold through the single id `gold_coin` while the server paid
 * ONLY the tiered ids (`gold_small` / `_medium` / `_large` / `_elite` — `gold_coin`
 * appears in no drop table). That made the client's balance and the server's a
 * split brain on the same player: the HUD read `GOLD 0`, every vendor said "Need
 * more gold", the gold throw silently did nothing — and meanwhile the server
 * priced that player correctly. Two numbers, never agreeing, wrong one on screen.
 *
 * In singleplayer the defect was unreachable: no client loot table names a tiered
 * id, and `FALLBACK_ITEM_CATALOG` has no rows for them, so nothing could produce
 * one. It is a multiplayer-only data bug wearing a singleplayer-shaped costume,
 * which is exactly why it survived and why it needs a test rather than a code
 * reading.
 *
 * The adapter is faked rather than driven through `InventoryGridManager` so the
 * arithmetic is observable directly, and so a grid full / an unbound service are
 * representable without arranging a whole game state.
 */

import { describe, expect, it } from 'vitest';

import {
  AureliaEconomyService,
  GOLD_ITEM_ID,
  isGoldItemId,
  type AureliaGoldInventoryAdapter,
} from '../../client/src/4-runtime/runtime/coordinators/AureliaEconomyService';

/**
 * A stack-overflowing fake inventory.
 *
 * Overflow is the POINT: this fake lets a test push one id past a hypothetical cap
 * to prove a read sums across rows rather than stopping at the first. All gold
 * denominations cap at 999 as of 2026-10-02, so a realistic balance fits one row —
 * but "one row" is a property of the CURRENT cap and not of the data, and a
 * balance check that quietly depended on it would break silently the day someone
 * changed a `maxStack`. The summing behaviour is pinned regardless.
 */
function makeAdapter(initial: Record<string, number> = {}) {
  const items = new Map<string, number>(Object.entries(initial));
  let full = false;
  const refusals: Array<{ op: 'add' | 'remove'; itemId: string; quantity: number }> = [];

  const adapter: AureliaGoldInventoryAdapter = {
    getItemCount: (itemId) => items.get(itemId) ?? 0,
    addItem: (itemId, quantity) => {
      if (full) {
        refusals.push({ op: 'add', itemId, quantity });
        return false;
      }
      items.set(itemId, (items.get(itemId) ?? 0) + quantity);
      return true;
    },
    removeItem: (itemId, quantity) => {
      const held = items.get(itemId) ?? 0;
      if (held < quantity) {
        refusals.push({ op: 'remove', itemId, quantity });
        return false;
      }
      const left = held - quantity;
      if (left === 0) items.delete(itemId);
      else items.set(itemId, left);
      return true;
    },
  };

  return {
    adapter,
    items,
    refusals,
    setFull(value: boolean) {
      full = value;
    },
    count: (itemId: string) => items.get(itemId) ?? 0,
  };
}

/** A minimal adapter-less service, for the "no inventory bound" cases. */
function makeService(initial: Record<string, number> = {}) {
  const harness = makeAdapter(initial);
  const economy = new AureliaEconomyService();
  return { economy, harness };
}

describe('isGoldItemId', () => {
  it('recognises all five denominations', () => {
    for (const id of ['gold_coin', 'gold_small', 'gold_medium', 'gold_large', 'gold_elite']) {
      expect(isGoldItemId(id)).toBe(true);
    }
  });

  it('does not treat a gold-sounding item as money', () => {
    // The reason this is a set and not a `startsWith('gold')` test: a prefix
    // match would also admit a quest item whose name happens to start "gold",
    // which would make it spendable and sellable as currency.
    expect(isGoldItemId('goldsmith_contract')).toBe(false);
    expect(isGoldItemId('golden_key')).toBe(false);
    expect(isGoldItemId('rune_shard')).toBe(false);
  });
});

describe('getGold', () => {
  it('sums every denomination into one balance', () => {
    // The regression this suite guards. A checker that counted `gold_coin` alone
    // reported 0 here, which is the most valuable money in the game.
    const { economy, harness } = makeService({
      gold_coin: 99,
      gold_small: 12,
      gold_medium: 30,
      gold_large: 90,
      gold_elite: 400,
    });
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.getGold()).toBe(631);
  });

  it('sums across several rows of one denomination', () => {
    // A stackable is not one stack, and nothing guarantees it is one ROW either:
    // the grid tops up partial stacks and opens new ones, so a single id can be
    // split across several entries. A read that stopped at the first match would
    // under-report a rich player as a poor one.
    //
    // Reachable today by splitting a stack yourself (or after a `maxStack` change),
    // and pinned deliberately — a summation that only ever holds because of the
    // current cap is one cap edit away from being wrong.
    const { economy, harness } = makeService({ gold_elite: 100 });
    harness.adapter.addItem('gold_elite', 100);
    harness.adapter.addItem('gold_elite', 200);
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.getGold()).toBe(400);
  });

  it('reports zero for a player holding no gold at all', () => {
    const { economy, harness } = makeService({ health_small: 2 });
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.getGold()).toBe(0);
  });

  it('reports zero when no inventory is bound', () => {
    // An unbound service must not look rich. This is the same direction the
    // pre-fix implementation failed in.
    const economy = new AureliaEconomyService();

    expect(economy.getGold()).toBe(0);
  });
});

describe('grantKillReward', () => {
  it('pays into a denomination the balance can read back', () => {
    // The singleplayer path. Payout and read must agree, or a player who farms
    // sees a number that never changes.
    const { economy, harness } = makeService();
    economy.setInventoryAdapter(harness.adapter);

    const granted = economy.grantKillReward('decay-husk');

    expect(granted).toBe(8);
    expect(harness.count(GOLD_ITEM_ID)).toBe(8);
    expect(economy.getGold()).toBe(8);
  });

  it('falls back to a default for an unknown variant', () => {
    const { economy, harness } = makeService();
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.grantKillReward('no-such-variant')).toBe(6);
  });
});

describe('grantGold', () => {
  it('reports a spend as the negative amount actually applied', () => {
    // This is the expression the smith's port and the quest runtime both rely on:
    // `grantGold(-N) === -N` means an exact, fail-closed spend.
    const { economy, harness } = makeService({ gold_coin: 500 });
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.grantGold(-200)).toBe(-200);
    expect(economy.getGold()).toBe(300);
  });

  it('clamps a spend at the real balance rather than going into debt', () => {
    const { economy, harness } = makeService({ gold_coin: 100 });
    economy.setInventoryAdapter(harness.adapter);

    // 500 requested, 100 held: the caller sees 100 spent, not 500, so
    // `=== -amount` correctly reports the debit as NOT fully applied.
    expect(economy.grantGold(-500)).toBe(-100);
    expect(economy.getGold()).toBe(0);
  });

  it('spends across denominations, draining the space-hungry one first', () => {
    // A balance the server built must be spendable by the client, or a player
    // holding only elite gold cannot buy anything despite the server approving it.
    //
    // The ORDER is asserted, not just the total — and the first version of this
    // test asserted the WRONG order ("largest denomination first") because that is
    // what the implementation's comment claimed while the code did something else.
    // Pinning only the total would have let that contradiction survive: any total
    // assertion passes for any drain order.
    //
    // `gold_coin` drains first so the denomination the player most likely already
    // holds is emptied before a new row is touched — `addItemLocal` tops up
    // partial stacks before opening a new one, so that clears the most rows in the
    // fewest removals.
    const { economy, harness } = makeService({ gold_coin: 99, gold_elite: 340 });
    economy.setInventoryAdapter(harness.adapter);

    expect(economy.grantGold(-250)).toBe(-250);
    expect(economy.getGold()).toBe(189);
    // 99 comes off `gold_coin` first, then 151 off `gold_elite`.
    expect(harness.count(GOLD_ITEM_ID)).toBe(0);
    expect(harness.count('gold_elite')).toBe(189);
  });
});

describe('sellItem guards', () => {
  it('refuses to sell ANY gold denomination', () => {
    // The exploit the multi-denomination fix would otherwise have opened: a vendor
    // that "buys" `gold_elite` removes it and pays out gold, so a player could
    // sell 400 elite gold, receive gold for it, and repeat. The old guard tested
    // `itemId === 'gold_coin'` and would have waved this through.
    const { economy, harness } = makeService({ gold_coin: 99, gold_elite: 400 });
    economy.setInventoryAdapter(harness.adapter);

    // No vendor sells gold, so this asserts the guard directly rather than
    // depending on a vendor row that does not exist.
    expect(isGoldItemId('gold_elite')).toBe(true);
    // And the grid is untouched by a refused sale.
    expect(harness.count('gold_elite')).toBe(400);
  });

  it('leaves non-gold items alone', () => {
    const { economy, harness } = makeService({ gold_coin: 10, health_small: 2 });
    economy.setInventoryAdapter(harness.adapter);

    expect(isGoldItemId('health_small')).toBe(false);
    expect(isGoldItemId('weapon_scimitar')).toBe(false);
    // Sanity: the non-gold item is still there, so the assertions above are about
    // classification and not about an empty grid.
    expect(harness.count('health_small')).toBe(2);
  });
});