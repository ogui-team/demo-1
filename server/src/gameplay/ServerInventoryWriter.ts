/**
 * ServerInventoryWriter — the missing switch in the loot chain (Phase 4).
 *
 * WHY THIS EXISTS AS A SEPARATE FILE AND NOT A LINE IN GameSession
 * ----------------------------------------------------------------
 * `creditItem` in `GameSession` was a deliberate `() => false` stub, so every
 * loot drop spawned, replicated, and stayed on the ground forever. That was
 * the right stub: a drop consumed by a writer that silently failed is loot
 * that vanishes, and loot that vanishes is worse than loot nobody can pick up.
 * The chain was complete and one switch was missing. This file is that switch.
 *
 * THE STACKING BUG, WHICH IS THE WHOLE REASON THIS IS CAREFUL
 * -----------------------------------------------------------
 * `InventoryManager.giveItem` STACKS. It scans for an existing item of the
 * same id with room and adds to it, and the pushed record has no `metadata`.
 *
 * So crediting a +12 sword into an inventory that already holds three +0
 * swords produces ONE sword of quantity 4 with no enhancement level. The
 * roll happened, the drop was consumed, and the smith's result is gone — with
 * no error anywhere. That is a silent economy bug, and it is the kind that
 * survives a playtest because the player sees "I got the sword".
 *
 * So this writer does not call `giveItem` for anything that carries metadata.
 * It calls `giveItem` for plain bulk, and a metadata-preserving path for the
 * rest.
 */

import type { OpResult } from '../system/InventoryManager';

/** The metadata a server-credited item may carry. */
export interface CreditedItemMetadata {
  /**
   * Smith enhancement level, 0-12.
   *
   * SERVER-DERIVED. Never read from a client payload — a client that could
   * send this would be a client that could send `12` for a scrap weapon. The
   * roll that produces it is `attemptSmithRoll`, and it runs before this.
   */
  enhancementLevel?: number;
  /** Set by the corruption path; blocks the item at the gate until cleansed. */
  isCorrupted?: boolean;
  /** Rolled affixes, opaque to the inventory and evaluated by the smith. */
  affixes?: string[];
  /** Which drop table produced this, for analytics and for a rebuild. */
  sourceTableId?: string;
}

/** The maximum enhancement level the smith can produce. */
export const MAX_ENHANCEMENT_LEVEL = 12;

/**
 * A credit request, as the loot chain knows it.
 *
 * `enhancementLevel` is here because the loot chain legitimately KNOWS it —
 * `attemptSmithRoll` already ran server-side and returned the outcome. The
 * writer's job is to persist that decision, not to make it. The thing that
 * must never happen is this arriving from a network payload, and that is
 * enforced at the transport layer, not here.
 */
export interface CreditItemRequest {
  playerId: string;
  itemId: string;
  quantity: number;
  metadata?: CreditedItemMetadata;
}

/** What the inventory writer port must provide. */
export interface ServerInventoryWriterPorts {
  /**
   * Credits a plain, metadata-free item. May stack.
   *
   * This is the only path that may merge quantities, and only because a
   * metadata-free item has nothing per-instance to lose.
   */
  givePlain(playerId: string, itemId: string, quantity: number): OpResult;
  /**
   * Credits a DISTINCT item instance, never stacked.
   *
   * Returns false if the item is not in the catalog or the grid is full — in
   * which case the caller must NOT consume the drop.
   */
  giveInstance(
    playerId: string,
    itemId: string,
    quantity: number,
    metadata: CreditedItemMetadata,
  ): OpResult;
}

/**
 * Does this item carry anything that stacking would destroy?
 *
 * An explicit whitelist rather than `Object.keys(metadata).length > 0`, because
 * a caller passing `{}` should still get a distinct instance: the cost of a
 * non-stacked drop is one grid cell, and the cost of a silently merged +12 is
 * an item that no longer exists.
 */
function hasPerInstanceState(metadata: CreditedItemMetadata | undefined): boolean {
  if (!metadata) return false;
  return (
    metadata.enhancementLevel !== undefined
    || metadata.isCorrupted !== undefined
    || (metadata.affixes !== undefined && metadata.affixes.length > 0)
    || metadata.sourceTableId !== undefined
  );
}

/**
 * Credit one item into a player's inventory.
 *
 * Returns whether the item was actually credited. **The caller must not
 * consume the loot drop unless this returns true** — that ordering is the
 * whole reason the drop is still on the ground today, and losing it now would
 * be a regression rather than a fix.
 */
export function creditItem(request: CreditItemRequest, ports: ServerInventoryWriterPorts): boolean {
  const quantity = Math.max(1, Math.floor(request.quantity));
  if (!Number.isFinite(quantity)) return false;

  if (!hasPerInstanceState(request.metadata)) {
    return ports.givePlain(request.playerId, request.itemId, quantity).ok;
  }

  // Reject an out-of-range enhancement level rather than clamping it.
  //
  // Clamping is right for a movement delta (the player already moved the
  // object locally) and wrong for a value that decides a reward. A +99 request
  // clamped to +12 would hide a bug; a +99 request rejected fails loudly, and
  // the drop stays on the ground where it can be re-rolled.
  const level = request.metadata?.enhancementLevel;
  if (
    level !== undefined
    && (!Number.isInteger(level) || level < 0 || level > MAX_ENHANCEMENT_LEVEL)
  ) {
    return false;
  }

  const result = ports.giveInstance(
    request.playerId,
    request.itemId,
    quantity,
    request.metadata as CreditedItemMetadata,
  );
  return result.ok;
}
