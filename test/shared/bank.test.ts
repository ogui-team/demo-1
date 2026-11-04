/**
 * Player bank: deposit / withdraw / shared storage.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * One bank per playerId, a fixed slot capacity, deposit/withdraw that
 * refuse over-withdraw, over-capacity and unknown item ids, and a
 * deposit->withdraw round trip that preserves the stack. The bank never
 * imports a catalog; the caller supplies the ids it accepts.
 */

import { describe, expect, it } from 'vitest';
import {
  createBankState,
  deposit,
  withdraw,
  capacityCheck,
  getSlots,
  type BankState,
} from '@shared/contracts';
import { ITEM_CATALOG } from '../../server/src/data/itemCatalog';

const KNOWN_IDS = new Set(ITEM_CATALOG.map((item) => item.id));
const TEMPERING = 'material_tempering_shard';
const WARDSTONE = 'material_wardstone';

function makeBank(capacity = 8): BankState {
  return createBankState({ capacity, knownItemIds: KNOWN_IDS });
}

describe('deposit then withdraw round-trip', () => {
  it('preserves the stack across deposit and withdraw', () => {
    const state = makeBank();
    const a = deposit(state, 'p1', TEMPERING, 5);
    expect(a.result.ok).toBe(true);
    expect(a.result.slot).toEqual({ itemId: TEMPERING, count: 5 });

    const b = withdraw(a.nextState, 'p1', TEMPERING, 3);
    expect(b.result.ok).toBe(true);
    expect(b.result.slot).toEqual({ itemId: TEMPERING, count: 2 });

    const c = withdraw(b.nextState, 'p1', TEMPERING, 2);
    expect(c.result.ok).toBe(true);
    // Stack hits zero: the slot is removed, not left at zero.
    expect(getSlots(c.nextState, 'p1')).toHaveLength(0);
  });

  it('stacks multiple deposits of the same id in one slot', () => {
    const state = makeBank();
    const a = deposit(state, 'p1', TEMPERING, 3);
    const b = deposit(a.nextState, 'p1', TEMPERING, 4);
    expect(b.result.slot).toEqual({ itemId: TEMPERING, count: 7 });
    expect(getSlots(b.nextState, 'p1')).toHaveLength(1);
  });
});

describe('refusals', () => {
  it('refuses an over-withdraw and leaves the bank untouched', () => {
    const state = makeBank();
    const a = deposit(state, 'p1', TEMPERING, 2);
    const b = withdraw(a.nextState, 'p1', TEMPERING, 5);
    expect(b.result.ok).toBe(false);
    expect(b.result.reason).toBe('insufficient');
    // State unchanged: the slot is still 2.
    expect(getSlots(b.nextState, 'p1')).toEqual([{ itemId: TEMPERING, count: 2 }]);
  });

  it('refuses an unknown item id', () => {
    const state = makeBank();
    const a = deposit(state, 'p1', 'item_that_does_not_exist', 1);
    expect(a.result.ok).toBe(false);
    expect(a.result.reason).toBe('unknown-item');
    const b = withdraw(state, 'p1', 'item_that_does_not_exist', 1);
    expect(b.result.ok).toBe(false);
    expect(b.result.reason).toBe('unknown-item');
  });

  it('refuses a non-positive count', () => {
    const state = makeBank();
    expect(deposit(state, 'p1', TEMPERING, 0).result.reason).toBe('invalid-count');
    expect(deposit(state, 'p1', TEMPERING, -1).result.reason).toBe('invalid-count');
    expect(withdraw(state, 'p1', TEMPERING, 0).result.reason).toBe('invalid-count');
  });
});

describe('capacity', () => {
  it('enforces the slot capacity and reports remaining room', () => {
    const state = makeBank(2);
    expect(capacityCheck(state, 'p1', 1)).toBe(true);

    const a = deposit(state, 'p1', TEMPERING, 1);
    const b = deposit(a.nextState, 'p1', WARDSTONE, 1);
    expect(b.result.ok).toBe(true);
    expect(capacityCheck(b.nextState, 'p1', 1)).toBe(false); // full

    const c = deposit(b.nextState, 'p1', TEMPERING, 1);
    expect(c.result.ok).toBe(true); // stacks onto existing slot, no new slot

    const d = deposit(c.nextState, 'p1', WARDSTONE, 1);
    expect(d.result.ok).toBe(true); // stacks

    const e = deposit(d.nextState, 'p1', 'material_purification_seal', 1);
    expect(e.result.ok).toBe(false);
    expect(e.result.reason).toBe('capacity-full');
  });
});
