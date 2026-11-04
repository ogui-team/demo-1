/**
 * Player-to-player trading state machine.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * A trade request creates a pending state; accepting completes both
 * inventory deltas atomically (both or neither); declining/cancelling
 * leaves inventories untouched; an offer the sender cannot cover is
 * refused; and accepting a completed trade a second time is idempotent.
 * The inventory itself is injected — the module owns only the state
 * machine and the atomicity check.
 */

import { describe, expect, it } from 'vitest';
import {
  acceptTrade,
  cancelTrade,
  createTrade,
  createTradeState,
  declineTrade,
  getPending,
  type TradeOfferedItem,
  type TradePorts,
} from '@shared/contracts';

type Inventory = Map<string, Map<string, number>>;

function makeInventory(): Inventory {
  return new Map();
}

function set(inv: Inventory, playerId: string, itemId: string, count: number): void {
  let byItem = inv.get(playerId);
  if (!byItem) {
    byItem = new Map();
    inv.set(playerId, byItem);
  }
  byItem.set(itemId, count);
}

function get(inv: Inventory, playerId: string, itemId: string): number {
  return inv.get(playerId)?.get(itemId) ?? 0;
}

function makePorts(inv: Inventory): TradePorts {
  return {
    hasItems: (playerId, items) =>
      items.every((item) => get(inv, playerId, item.itemId) >= item.count),
    applyDelta: (playerId, delta) => {
      // All-or-nothing: check every entry can be honoured before touching anything.
      const byItem = inv.get(playerId);
      for (const entry of delta) {
        const have = byItem?.get(entry.itemId) ?? 0;
        if (have + entry.count < 0) return false;
      }
      for (const entry of delta) {
        let byItem = inv.get(playerId);
        if (!byItem) {
          byItem = new Map();
          inv.set(playerId, byItem);
        }
        const next = (byItem.get(entry.itemId) ?? 0) + entry.count;
        if (next === 0) byItem.delete(entry.itemId);
        else byItem.set(entry.itemId, next);
      }
      return true;
    },
  };
}

const FROM = 'player_alice';
const TO = 'player_bob';
const OFFERED: readonly TradeOfferedItem[] = [{ itemId: 'material_tempering_shard', count: 2 }];
const REQUESTED: readonly TradeOfferedItem[] = [{ itemId: 'material_wardstone', count: 1 }];

describe('trade lifecycle', () => {
  it('a request creates a pending state visible to both parties', () => {
    const state = createTradeState();
    const result = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);
    expect(result.result.ok).toBe(true);
    expect(result.result.trade?.state).toBe('pending');

    const next = result.nextState;
    expect(getPending(next, FROM)).toHaveLength(1);
    expect(getPending(next, TO)).toHaveLength(1);
    expect(getPending(next, 'nobody')).toHaveLength(0);
  });

  it('accept completes both inventory deltas and marks the trade completed', () => {
    const inv = makeInventory();
    set(inv, FROM, 'material_tempering_shard', 2);
    set(inv, TO, 'material_wardstone', 1);
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const accepted = acceptTrade(created.nextState, 't1', makePorts(inv));
    expect(accepted.result.ok).toBe(true);
    expect(accepted.result.trade?.state).toBe('completed');

    // Alice gave 2 tempering, received 1 wardstone.
    expect(get(inv, FROM, 'material_tempering_shard')).toBe(0);
    expect(get(inv, FROM, 'material_wardstone')).toBe(1);
    // Bob gave 1 wardstone, received 2 tempering.
    expect(get(inv, TO, 'material_wardstone')).toBe(0);
    expect(get(inv, TO, 'material_tempering_shard')).toBe(2);

    // Pending index cleared.
    expect(getPending(accepted.nextState, FROM)).toHaveLength(0);
    expect(getPending(accepted.nextState, TO)).toHaveLength(0);
  });

  it('decline cancels and leaves inventories untouched', () => {
    const inv = makeInventory();
    set(inv, FROM, 'material_tempering_shard', 2);
    set(inv, TO, 'material_wardstone', 1);
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const declined = declineTrade(created.nextState, 't1');
    expect(declined.result.ok).toBe(true);
    expect(declined.result.trade?.state).toBe('declined');
    expect(get(inv, FROM, 'material_tempering_shard')).toBe(2);
    expect(get(inv, TO, 'material_wardstone')).toBe(1);
    expect(getPending(declined.nextState, FROM)).toHaveLength(0);
  });

  it('cancel removes the pending trade without moving items', () => {
    const inv = makeInventory();
    set(inv, FROM, 'material_tempering_shard', 2);
    set(inv, TO, 'material_wardstone', 1);
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const cancelled = cancelTrade(created.nextState, 't1');
    expect(cancelled.result.ok).toBe(true);
    expect(cancelled.result.trade?.state).toBe('cancelled');
    expect(get(inv, FROM, 'material_tempering_shard')).toBe(2);
    expect(getPending(cancelled.nextState, TO)).toHaveLength(0);
  });
});

describe('validation', () => {
  it('refuses when the sender cannot cover the offer', () => {
    const inv = makeInventory(); // Alice has nothing
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const accepted = acceptTrade(created.nextState, 't1', makePorts(inv));
    expect(accepted.result.ok).toBe(false);
    expect(accepted.result.reason).toBe('insufficient-items');
    // Still pending, inventories untouched.
    expect(created.nextState.trades.get('t1')?.state).toBe('pending');
    expect(get(inv, FROM, 'material_tempering_shard')).toBe(0);
  });

  it('refuses when the receiver cannot cover the request', () => {
    const inv = makeInventory();
    set(inv, FROM, 'material_tempering_shard', 2); // Bob has nothing
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const accepted = acceptTrade(created.nextState, 't1', makePorts(inv));
    expect(accepted.result.ok).toBe(false);
    expect(accepted.result.reason).toBe('insufficient-items');
    expect(created.nextState.trades.get('t1')?.state).toBe('pending');
  });

  it('double-accept is idempotent and does not re-apply deltas', () => {
    const inv = makeInventory();
    set(inv, FROM, 'material_tempering_shard', 2);
    set(inv, TO, 'material_wardstone', 1);
    const state = createTradeState();
    const created = createTrade(state, 't1', FROM, TO, OFFERED, REQUESTED);

    const first = acceptTrade(created.nextState, 't1', makePorts(inv));
    expect(first.result.ok).toBe(true);

    const second = acceptTrade(first.nextState, 't1', makePorts(inv));
    expect(second.result.ok).toBe(false);
    expect(second.result.reason).toBe('not-pending');

    // No second transfer: Alice still has 1 wardstone, Bob still has 2 tempering.
    expect(get(inv, FROM, 'material_wardstone')).toBe(1);
    expect(get(inv, TO, 'material_tempering_shard')).toBe(2);
  });

  it('refuses a self-trade and an empty offer', () => {
    const state = createTradeState();
    expect(createTrade(state, 't1', FROM, FROM, OFFERED, REQUESTED).result.reason).toBe(
      'self-trade',
    );
    expect(createTrade(state, 't2', FROM, TO, [], []).result.reason).toBe('invalid-offer');
  });

  it('refuses unknown and non-pending trades', () => {
    const state = createTradeState();
    expect(acceptTrade(state, 'nope', makePorts(makeInventory())).result.reason).toBe(
      'unknown-trade',
    );
    expect(declineTrade(state, 'nope').result.reason).toBe('unknown-trade');
  });
});
