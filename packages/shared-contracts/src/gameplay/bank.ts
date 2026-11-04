/**
 * Player bank: deposit / withdraw / shared storage.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Items live only in inventory; there was no bank contract, no
 * deposit/withdraw, and no shared storage. This module owns the bank
 * arithmetic: one bank per `playerId`, a fixed slot capacity, and
 * atomic-ish deposit/withdraw that refuse over-withdraw, over-capacity,
 * and unknown item ids.
 *
 * Import-free: no engine, no THREE, no clock. The item catalog is not
 * imported here — the caller supplies the ids it will accept
 * (`knownItemIds`), which is how the server validates against its catalog
 * and the client validates against its own, without either importing the
 * other. Identity stays one place; the bank only moves stacks.
 */

export interface BankSlot {
  readonly itemId: string;
  readonly count: number;
}

/** Why a bank action was refused. Returned rather than thrown. */
export type BankRejection =
  | 'unknown-item'
  | 'invalid-count'
  | 'insufficient'
  | 'capacity-full';

export interface BankActionResult {
  readonly ok: boolean;
  readonly reason?: BankRejection;
  /** The slot after the action, present on success. */
  readonly slot?: BankSlot;
}

/**
 * One player's bank: the slots they hold, the capacity cap, and the set of
 * item ids the bank will accept. Anything not in `knownItemIds` is
 * refused as `unknown-item` — the caller (server or client) decides what
 * counts as known, so the bank never imports a catalog.
 */
export interface BankState {
  readonly capacity: number;
  readonly knownItemIds: ReadonlySet<string>;
  /** playerId -> that player's slots. One bank per player, not per account. */
  readonly accounts: Map<string, readonly BankSlot[]>;
}

/** Fresh bank state. */
export function createBankState({
  capacity,
  knownItemIds,
}: {
  readonly capacity: number;
  readonly knownItemIds: ReadonlySet<string>;
}): BankState {
  return { capacity, knownItemIds: new Set(knownItemIds), accounts: new Map() };
}

/** A player's slots, or an empty array when they have no bank yet. */
export function getSlots(state: BankState, playerId: string): readonly BankSlot[] {
  return state.accounts.get(playerId) ?? [];
}

/** Total slots occupied by a player (one slot per distinct item id). */
export function capacityUsed(state: BankState, playerId: string): number {
  return getSlots(state, playerId).length;
}

/** True when `count` more slots would fit inside the player's capacity. */
export function capacityCheck(
  state: BankState,
  playerId: string,
  count: number,
): boolean {
  return capacityUsed(state, playerId) + count <= state.capacity;
}

function slotIndex(slots: readonly BankSlot[], itemId: string): number {
  return slots.findIndex((slot) => slot.itemId === itemId);
}

/**
 * Deposit `count` of `itemId` into the player's bank.
 *
 * Stacks with an existing slot of the same id; otherwise opens a new slot.
 * Refuses `unknown-item` for ids outside `knownItemIds`, `invalid-count`
 * for a non-positive count, and `capacity-full` when a new slot would not
 * fit. Returns the next state (immutable) regardless of outcome.
 */
export function deposit(
  state: BankState,
  playerId: string,
  itemId: string,
  count: number,
): { result: BankActionResult; nextState: BankState } {
  if (!state.knownItemIds.has(itemId)) {
    return { result: { ok: false, reason: 'unknown-item' }, nextState: state };
  }
  if (!Number.isFinite(count) || count <= 0 || Math.floor(count) !== count) {
    return { result: { ok: false, reason: 'invalid-count' }, nextState: state };
  }

  const slots = getSlots(state, playerId);
  const index = slotIndex(slots, itemId);

  if (index >= 0) {
    // Stacks onto the existing slot: no new slot, so capacity is untouched.
    const nextSlot = { itemId, count: slots[index].count + count };
    const nextSlots = slots.map((slot, i) => (i === index ? nextSlot : slot));
    return commit(state, playerId, nextSlots, { ok: true, slot: nextSlot });
  }

  // New slot: needs capacity.
  if (!capacityCheck(state, playerId, 1)) {
    return { result: { ok: false, reason: 'capacity-full' }, nextState: state };
  }
  const nextSlots = [...slots, { itemId, count }];
  return commit(state, playerId, nextSlots, { ok: true, slot: { itemId, count } });
}

/**
 * Withdraw `count` of `itemId` from the player's bank.
 *
 * Refuses `unknown-item`, `invalid-count`, and `insufficient` when the
 * player holds fewer than `count`. Removes the slot entirely when the
 * stack hits zero. Returns the next state (immutable).
 */
export function withdraw(
  state: BankState,
  playerId: string,
  itemId: string,
  count: number,
): { result: BankActionResult; nextState: BankState } {
  if (!state.knownItemIds.has(itemId)) {
    return { result: { ok: false, reason: 'unknown-item' }, nextState: state };
  }
  if (!Number.isFinite(count) || count <= 0 || Math.floor(count) !== count) {
    return { result: { ok: false, reason: 'invalid-count' }, nextState: state };
  }

  const slots = getSlots(state, playerId);
  const index = slotIndex(slots, itemId);
  if (index < 0 || slots[index].count < count) {
    return { result: { ok: false, reason: 'insufficient' }, nextState: state };
  }

  const remaining = slots[index].count - count;
  const nextSlots =
    remaining === 0
      ? slots.filter((_, i) => i !== index)
      : slots.map((slot, i) => (i === index ? { ...slot, count: remaining } : slot));
  return commit(state, playerId, nextSlots, { ok: true, slot: { itemId, count: remaining } });
}

function commit(
  state: BankState,
  playerId: string,
  nextSlots: readonly BankSlot[],
  result: BankActionResult,
): { result: BankActionResult; nextState: BankState } {
  const nextAccounts = new Map(state.accounts);
  nextAccounts.set(playerId, nextSlots);
  return {
    result,
    nextState: { ...state, accounts: nextAccounts },
  };
}
