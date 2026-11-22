/**
 * Bank <-> inventory transfers.
 *
 * WHY THIS EXISTS
 * ---------------
 * The bank state is a PURE, immutable value: `deposit` / `withdraw` return a
 * NEW `BankState` and never mutate the one passed in. The GameSession handlers
 * used to "revert" a failed inventory move by calling the OPPOSITE bank op on
 * `this.bankState` — but that field was still the PRE-action state, because the
 * bank op had not been committed yet. The result was not a no-op, it was a
 * second wrong change:
 *
 *   - deposit whose inventory removal failed: `withdraw()` ran against the old
 *     state and DELETED pre-existing bank items of the same id;
 *   - withdraw whose inventory grant failed: `deposit()` ran against the old
 *     state and DUPLICATED the stack.
 *
 * A revert of a change that never happened is not a no-op. These functions make
 * the ordering explicit: validate the bank, perform the inventory move, and
 * commit the bank ONLY on success — on failure the ORIGINAL state is returned
 * unchanged, so there is nothing to revert.
 */
import { deposit, withdraw, type BankState, type BankSlot } from '@shared/contracts';

/** The slice of the inventory manager a transfer needs. */
export interface InventoryMovePort {
  removeItem(playerId: string, itemId: string, quantity: number): { ok: boolean };
  giveItem(playerId: string, itemId: string, quantity: number): { ok: boolean };
}

export interface BankTransferResult {
  ok: boolean;
  reason?: string;
  /** The bank state to adopt. Identical to the input on failure. */
  bankState: BankState;
  /** The affected slot after the transfer, present on success. */
  slot?: BankSlot;
}

/**
 * Move `count` of `itemId` from the inventory into the bank.
 *
 * `invId` is the inventory key (which may differ from the bank's `playerId`);
 * `playerId` is the bank account key.
 */
export function depositFromInventory(
  bank: BankState,
  inv: InventoryMovePort,
  invId: string,
  playerId: string,
  itemId: string,
  count: number,
): BankTransferResult {
  const outcome = deposit(bank, playerId, itemId, count);
  if (!outcome.result.ok) return { ok: false, reason: outcome.result.reason, bankState: bank };
  if (!inv.removeItem(invId, itemId, count).ok) {
    // Bank NOT committed: the items never left the inventory.
    return { ok: false, reason: 'insufficient', bankState: bank };
  }
  return { ok: true, bankState: outcome.nextState, slot: outcome.result.slot };
}

/** Move `count` of `itemId` from the bank into the inventory. */
export function withdrawToInventory(
  bank: BankState,
  inv: InventoryMovePort,
  invId: string,
  playerId: string,
  itemId: string,
  count: number,
): BankTransferResult {
  const outcome = withdraw(bank, playerId, itemId, count);
  if (!outcome.result.ok) return { ok: false, reason: outcome.result.reason, bankState: bank };
  if (!inv.giveItem(invId, itemId, count).ok) {
    // Bank NOT committed: the items are still in the bank.
    return { ok: false, reason: 'capacity-full', bankState: bank };
  }
  return { ok: true, bankState: outcome.nextState, slot: outcome.result.slot };
}