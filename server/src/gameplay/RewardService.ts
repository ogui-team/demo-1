/**
 * E25/E16: durable reward delivery (server).
 *
 * Rewards (easter-egg gold/items, future contract payouts) are delivered through
 * the real inventory store, not an in-memory stand-in: gold goes in as the gold
 * item id, an item reward by its catalog id. The inventory manager persists on
 * mutation, so a granted reward survives a restart and is visible to the owner.
 *
 * Fails closed: if the player has no inventory (not loaded) nothing is granted.
 */

import { inventoryManager } from '../system/InventoryManager';
import { GOLD_ITEM_ID } from '@shared/contracts';

export interface GrantResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly goldGranted: number;
  readonly itemGranted?: string;
}

/**
 * Grant gold (as the gold coin item) and optionally a single item to a player's
 * real inventory. Both are no-ops-with-reason when the inventory is unavailable.
 */
export function grantReward(
  playerId: string,
  opts: { gold?: number; itemId?: string; quantity?: number } = {},
): GrantResult {
  const gold = Math.max(0, Math.floor(opts.gold ?? 0));
  const itemId = opts.itemId;
  const qty = Math.max(1, Math.floor(opts.quantity ?? 1));

  // Gold first, so a failing item credit never leaves a partial gold-only reward
  // the caller cannot detect; we report per-line and let the caller decide.
  let goldGranted = 0;
  if (gold > 0) {
    const goldRes = inventoryManager.giveItem(playerId, GOLD_ITEM_ID, gold);
    if (goldRes.ok) goldGranted = gold;
  }

  let itemGranted: string | undefined;
  if (itemId) {
    const itemRes = inventoryManager.giveItem(playerId, itemId, qty);
    if (itemRes.ok) itemGranted = itemId;
  }

  const ok = (gold === 0 || goldGranted > 0) && (!itemId || itemGranted !== undefined);
  return {
    ok,
    reason: ok ? undefined : (goldGranted < gold || (itemId && itemGranted === undefined) ? 'inventory_unavailable' : undefined),
    goldGranted,
    itemGranted,
  };
}
