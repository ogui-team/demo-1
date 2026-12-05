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
 * A faithful double of the GRID's gold contract, not of the old row-per-denomination
 * storage.
 *
 * Gold is a counter, so a fake that keeps five buckets cannot model it: reading
 * `getItemCount('gold_elite')` and `getItemCount('gold_coin')` must give the same
 * number, exactly as `InventoryGridManager` does, because the whole point of the
 * change is that those five ids are one currency. The first version of this suite
 * kept the five buckets and then asserted they were summed — a model of the world
 * that no longer exists, and a suite that passes while the real adapter fails.
 *
 * Non-gold ITEMS are still rows, because that half did not change: a vendor sells
 * items, and the buy and sell tests read them back by id.
 */
function makeAdapter(initial: Record<string, number> = {}) {
  const items = new Map<string, number>(Object.entries(initial));
  let balance = 0;
  for (const [itemId, quantity] of items) {
    if (isGoldItemId(itemId)) balance += quantity;
  }
  // The gold ids above are not rows any more; dropping them keeps the two storage
  // models from being able to disagree about what is money.
  for (const itemId of [...items.keys()]) {
    if (isGoldItemId(itemId)) items.delete(itemId);
  }
  let full = false;
  const refusals: Array<{ op: 'add' | 'remove'; itemId: string; quantity: number }> = [];

  const adapter: AureliaGoldInventoryAdapter = {
    getItemCount: (itemId) => (isGoldItemId(itemId) ? balance : (items.get(itemId) ?? 0)),
    addItem: (itemId, quantity) => {
      if (full) {
        refusals.push({ op: 'add', itemId, quantity });
        return false;
      }
      if (isGoldItemId(itemId)) {
        balance += quantity;
        return true;
      }
      items.set(itemId, (items.get(itemId) ?? 0) + quantity);
      return true;
    },
    removeItem: (itemId, quantity) => {
      if (isGoldItemId(itemId)) {
        if (balance < quantity) {
          refusals.push({ op: 'remove', itemId, quantity });
          return false;
        }
        balance -= quantity;
        return true;
      }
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
    balance: () => balance,
    setFull(value: boolean) {
      full = value;
    },
    count: (itemId: string) => (isGoldItemId(itemId) ? balance : (items.get(itemId) ?? 0)),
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
  it('reads ONE balance, whatever denomination is asked for', () => {
    // The regression this suite used to guard is gone, and saying so is part of
    // the fix: the service summed five ids because gold was five rows. Gold is a
    // counter now, so a checker that still summed would report a player with 100
    // coins as holding 500 and bill them accordingly.
    //
    // What replaces the summation is stronger and cheaper: every gold id answers
    // with the same number, which is the statement that they are one currency.
    const { economy, harness } = makeService();
    economy.setInventoryAdapter(harness.adapter);
    economy.grantGold(100);

    for (const id of ['gold_coin', 'gold_small', 'gold_medium', 'gold_large', 'gold_elite']) {
      expect(harness.count(id)).toBe(100);
    }
    expect(economy.getGold()).toBe(100);
  });

  it('holds one balance across every route that pays into it', () => {
    // A kill reward, a deferred ground drop settling, a vendor payout and the
    // gold bag all pay through `grantGold` / `addItem`. One number, so a payout
    // arriving in any of those forms is visible in all of them.
    const { economy, harness } = makeService();
    economy.setInventoryAdapter(harness.adapter);

    economy.grantKillReward('decay-husk');       // 8
    harness.adapter.addItem('gold_elite', 40);   // a server-paid tier, swept into the counter
    economy.grantGold(2);                        // a coin bag

    expect(harness.balance()).toBe(50);
    expect(economy.getGold()).toBe(50);
    // And nothing was written as a row: a counter has no shape to check, which is
    // why the empty row set below is the assertion that matters.
    expect([...harness.items.keys()]).toEqual([]);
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

  it('spends the balance whatever denomination is named', () => {
    // A balance the server built must still be spendable by the client, so a
    // player holding only elite gold can buy something without the shop decoding
    // which coin they paid with.
    //
    // WHAT IS DELIBERATELY NOT ASSERTED ANY MORE: a DRAIN ORDER. There used to be
    // one — `gold_coin` first, "the space-hungry one" — because the denominations
    // were rows and emptying the wrong one left cells occupied. Gold is a single
    // balance, so there is no order to get right and no way to get it wrong. That
    // is the point of asserting nothing: a schedule over one container is a stage
    // direction for a play that has no cast.
    const { economy, harness } = makeService();
    economy.setInventoryAdapter(harness.adapter);
    economy.grantGold(439);

    expect(economy.grantGold(-250)).toBe(-250);
    expect(harness.balance()).toBe(189);
    expect(economy.getGold()).toBe(189);
    // The refusal log is empty, i.e. nothing tried to take from a coin that
    // was not there — the five-bucket version of this recorded a refusal per
    // denomination it found short.
    expect(harness.refusals).toEqual([]);
  });
});

describe('sellItem guards', () => {
  it('refuses to sell ANY gold denomination', () => {
    // The exploit the multi-denomination fix would otherwise have opened: a vendor
    // that "buys" `gold_elite` removes it and pays out gold, so a player could
    // sell 400 elite gold, receive gold for it, and repeat. The old guard tested
    // `itemId === 'gold_coin'` and would have waved this through.
    const { economy, harness } = makeService({ health_small: 2 });
    economy.setInventoryAdapter(harness.adapter);
    economy.grantGold(499);

    // No vendor sells gold, so this asserts the guard directly rather than
    // depending on a vendor row that does not exist.
    for (const id of ['gold_coin', 'gold_elite']) {
      expect(isGoldItemId(id)).toBe(true);
      expect(economy.sellItem(id, 1 as never).success).toBe(false);
    }
    // And the balance is untouched by a refused sale — the exploit above is that a
    // refused sale still pays, and a 499-coin player who "sold" gold for gold
    // would be 998 coins rich.
    expect(harness.balance()).toBe(499);
    expect(harness.count('health_small')).toBe(2);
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