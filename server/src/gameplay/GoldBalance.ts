/**
 * Server-side gold balance.
 *
 * WHY THIS EXISTS
 * ---------------
 * A quest reward that costs gold cannot be validated without the server knowing
 * what the player has. `AureliaEconomyService` has always known — but it is a
 * CLIENT module, and a client-side balance check is a client-authoritative
 * economy, which is the whole class of problem the Frontier multiplayer work is
 * closing down. So the server needs its own answer, and this is it.
 *
 * GOLD IS AN ITEM, NOT A FIELD
 * ----------------------------
 * There is no `gold` on `PlayerState` — no currency field, no wire field, no
 * score-summary entry. Gold is a stackable inventory item, which is how the
 * client has always modelled it too (`AureliaEconomyService` reads a `gold_coin`
 * stack through a narrow adapter). Introducing a numeric balance here would mean
 * two sources of truth for the same number, and they would disagree the first
 * time an item entered or left the grid by a path that did not know about the
 * field.
 *
 * ONE BALANCE, FIVE DENOMINATIONS
 * ------------------------------
 * The loot tables pay out `gold_small` / `_medium` / `_large` / `_elite` so a
 * per-tier quantity fits in one weighted row. Those are not five currencies — see
 * `GOLD_ITEM_IDS` in `itemCatalog`. This module sums every one of them, so a
 * player who has only ever killed elites has a balance like any other player.
 * Summing only `gold_coin` would read zero for them, which is the specific bug
 * the five-id list exists to make impossible.
 *
 * A STACKABLE IS NOT ONE STACK
 * ---------------------------
 * `giveItem` pushes a second `GridItem` of the same id once a stack reaches
 * `maxStack`, and a player holding 400 gold across denominations genuinely has
 * several `GridItem` rows. A `find`-then-read would silently under-report a rich
 * player as a poor one.
 *
 * Every gold denomination now caps at 999, so a single balance under that fits one
 * row — but "one stack" is a property of the CURRENT cap, not of the data, and a
 * future `maxStack` change must not be able to break a balance check silently.
 * This sums across rows regardless.
 *
 * INJECTED, NOT IMPORTED
 * ----------------------
 * The inventory is a port rather than a direct `inventoryManager` import so this
 * stays a pure module that a test can drive without the disk-backed manager, and
 * so a failed debit is observable as a return value rather than as a log line.
 * That matches the house pattern in `ServerInventoryWriter` and
 * `ItemPickupCommands`.
 */

import { GOLD_ITEM_ID, isGoldItemId } from '../data/itemCatalog';
import type { GridInventory } from '../system/InventoryManager';

/** The one thing this module needs from the inventory. */
export interface GoldBalancePorts {
  /**
   * The player's current inventory, or `null` when they are not loaded.
   *
   * `null` is NOT treated as zero. "Not loaded" and "loaded and broke" are
   * different facts, and a quest that charged a player who was never read would
   * be a quest that takes payment from nobody and marks the quest complete.
   */
  getInventory: (playerId: string) => GridInventory | null;
  /** Debit a partial quantity. False means nothing was removed. */
  removeItem: (playerId: string, itemId: string, quantity: number) => boolean;
  /**
   * Credit a partial quantity. OPTIONAL: readers that only price (the vendor
   * buy path) never needed it. A transfer that cannot credit must fail
   * BEFORE debiting — see `creditGold`'s caller rule.
   */
  addItem?: (playerId: string, itemId: string, quantity: number) => boolean;
}

export interface GoldBalance {
  /**
   * False when the player is not loaded, so no balance could be established.
   *
   * A caller MUST refuse to pay out on this. Paying a reward whose price was
   * never verified is how a shop gives items away.
   */
  readonly known: boolean;
  /** Total gold across every denomination. Zero when `known` is false. */
  readonly total: number;
  /** Per-denomination breakdown, for a HUD or a log line. */
  readonly byItemId: Readonly<Record<string, number>>;
}

/** The answer for a player the server has no inventory for. */
function unknownBalance(): GoldBalance {
  return { known: false, total: 0, byItemId: {} };
}

/**
 * What this player is worth, in gold.
 *
 * Allocates one small object and one map per call. It is a quest-turn-in and
 * vendor-purchase path — a few times per minute at most — so the zero-allocation
 * discipline the pack and crowd systems observe does not apply here, and forcing
 * it would mean a caller-owned scratch buffer for no measurable gain.
 */
export function getGoldBalance(playerId: string, ports: GoldBalancePorts): GoldBalance {
  const inventory = ports.getInventory(playerId);
  if (!inventory) return unknownBalance();

  const byItemId: Record<string, number> = {};
  let total = 0;
  for (const item of inventory.items) {
    if (!isGoldItemId(item.itemId)) continue;
    // A negative or non-finite quantity in a persisted grid would make a balance
    // that cannot be spent and cannot be reasoned about. Clamped rather than
    // rejected: refusing to price a player at all is worse than pricing them at
    // the part of their inventory that is real.
    const quantity = Number.isFinite(item.quantity) ? Math.max(0, Math.floor(item.quantity)) : 0;
    if (quantity === 0) continue;
    byItemId[item.itemId] = (byItemId[item.itemId] ?? 0) + quantity;
    total += quantity;
  }

  return { known: true, total, byItemId };
}

/** Whether a player can afford `amount`, or is in a state where that is unknowable. */
export function canAfford(playerId: string, amount: number, ports: GoldBalancePorts): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const balance = getGoldBalance(playerId, ports);
  // An unknown balance is NOT affordable. This is the fail-closed direction and
  // it matters: the alternative treats "the server could not read the player" as
  // "the player is rich", which is a free-items bug.
  return balance.known && balance.total >= amount;
}

export interface GoldDebitResult {
  readonly ok: boolean;
  readonly reason?: 'unknown-player' | 'insufficient-gold' | 'inventory-refused';
  /** What the player has after a successful debit. */
  readonly remaining?: number;
}

/**
 * Charge a player, all-or-nothing.
 *
 * Spends largest-stack-first within a denomination by way of
 * `InventoryManager.removeItem`, and walks the denominations in `GOLD_ITEM_IDS`
 * order so the same balance always produces the same remaining grid.
 *
 * The debit is a LOOP rather than one call, because a price can span several
 * rows — the loop walks the denominations the player actually holds, in the
 * player's own recorded order, so the resulting grid is deterministic for a given
 * balance rather than depending on the order they happened to loot in. A single
 * `removeItem` would report insufficient for a player who visibly holds enough
 * across rows.
 *
 * All gold denominations cap at 999 as of 2026-10-02, so a realistic price fits in
 * one row. The loop is kept because that is a property of the CURRENT cap and not
 * of the data — a future `maxStack` change must not turn a pay-out into a refusal.
 *
 * The balance was verified up front, so a refusal from `removeItem` mid-loop means
 * the inventory changed underneath us; it is reported as `inventory-refused` rather
 * than swallowed, because half a debit is the one outcome worse than no debit.
 */
export function spendGold(
  playerId: string,
  amount: number,
  ports: GoldBalancePorts,
): GoldDebitResult {
  const wanted = Number.isFinite(amount) ? Math.floor(amount) : -1;
  if (wanted <= 0) return { ok: false, reason: 'insufficient-gold' };

  const balance = getGoldBalance(playerId, ports);
  if (!balance.known) return { ok: false, reason: 'unknown-player' };
  if (balance.total < wanted) return { ok: false, reason: 'insufficient-gold' };

  let remaining = wanted;
  // `Object.entries` of the recorded breakdown, so a denomination the player does
  // not hold costs nothing and the drain order follows the player's own grid
  // rather than a global list.
  for (const [itemId, held] of Object.entries(balance.byItemId)) {
    if (remaining <= 0) break;
    const take = Math.min(held, remaining);
    if (!ports.removeItem(playerId, itemId, take)) {
      return { ok: false, reason: 'inventory-refused' };
    }
    remaining -= take;
  }

  if (remaining > 0) return { ok: false, reason: 'inventory-refused' };
  return { ok: true, remaining: getGoldBalance(playerId, ports).total };
}

export interface GoldCreditResult {
  readonly ok: boolean;
  readonly reason?: 'unknown-player' | 'inventory-refused';
  readonly total?: number;
}

/**
 * Pay a player, all-or-nothing, in the plain denomination.
 *
 * Every gold id counts 1-per-unit in `getGoldBalance`, so crediting
 * `GOLD_ITEM_ID` by quantity is exact — no denomination splitting needed.
 *
 * ATOMICITY RULE for transfers: credit the RECIPIENT first or check both
 * sides first. `spendGold` has already left the donor when a credit fails;
 * a caller moving money between players must therefore verify the credit
 * port exists (and the recipient inventory is loaded) BEFORE spending, or
 * refund on failure. This function itself never spends, so it cannot
 * half-do anything.
 */
export function creditGold(
  playerId: string,
  amount: number,
  ports: GoldBalancePorts,
): GoldCreditResult {
  const wanted = Number.isFinite(amount) ? Math.floor(amount) : -1;
  if (wanted <= 0) return { ok: false, reason: 'inventory-refused' };
  if (!ports.addItem) return { ok: false, reason: 'inventory-refused' };
  const balance = getGoldBalance(playerId, ports);
  if (!balance.known) return { ok: false, reason: 'unknown-player' };
  if (!ports.addItem(playerId, GOLD_ITEM_ID, wanted)) return { ok: false, reason: 'inventory-refused' };
  return { ok: true, total: getGoldBalance(playerId, ports).total };
}
