/**
 * InventorySessionGuard
 *
 * Refuses REST inventory mutations for a player who already has a live socket.
 *
 * THE PROBLEM
 * -----------
 * `POST /inventory/:playerId/move|equip|drop` takes the player id from the URL and
 * compares it to nothing. Any anonymous HTTP caller could move, equip, or DELETE
 * any connected player's items by guessing an id. The server has handled the same
 * four operations over the WebSocket since the beginning with the id taken from the
 * connection — those handlers were simply never sent to, so the insecure route was
 * the only one in use, and `docs/INVENTORY_AUTHORITY_PLAN.md` records the rest of
 * that story.
 *
 * WHY "IS CONNECTED" AND NOT "IS AUTHENTICATED"
 * --------------------------------------------
 * A connected player does not need REST inventory access at all: their socket is
 * the authoritative transport and `InventoryGridManager` now prefers it. So for
 * that population the unauthenticated path is pure attack surface, and refusing it
 * breaks nothing a legitimate client does.
 *
 * A player with NO socket — single-player against a local server — still needs REST
 * and keeps it. That is why the predicate is "connected" and not "known": there is
 * no request identity to check, and pretending otherwise would have meant inventing
 * an authentication scheme this file should not own.
 *
 * WHAT THIS DOES NOT FIX
 * ---------------------
 * It closes the WRITE exposure for the population that is exposed, which is what
 * it can honestly do with the state available. It is not request authentication.
 * The read route is deliberately unguarded, because
 * `InventoryGridManager._fetchInventory` GETs its own inventory during `init`,
 * which happens while the socket is open.
 */

import type { WebSocket } from 'ws';
import type { Response } from 'express';

/** The response shape this guard touches. Narrower than Express's full type. */
interface GuardableResponse {
  status(code: number): GuardableResponse;
  json(body: unknown): unknown;
}

/**
 * Which player each live socket belongs to.
 *
 * KEYED BY SOCKET, NOT BY PLAYER, which is the whole reason this is a class and not
 * a `Map<string, number>`: a player with two tabs must occupy two entries, and a
 * re-join must OVERWRITE its own row rather than accumulate a second one. A count
 * keyed by player would leak upward on every re-join, so "is this player
 * connected" would stay true after their last socket closed.
 */
export class InventorySessionGuard {
  private readonly bySocket = new Map<WebSocket, { playerId: string; inventoryId: string }>();

  /** Records the account and selected inventory for `ws`. Re-binding overwrites. */
  bind(ws: WebSocket, playerId: string, inventoryId: string = playerId): void {
    if (playerId.length === 0) return;
    this.bySocket.set(ws, { playerId, inventoryId });
  }

  /**
   * Drops `ws`.
   *
   * By socket, never by player: a second tab for the same player must not unguard
   * the first one. Getting this wrong would fail CLOSED for the legitimate client
   * (its own mutations refused) rather than open, which is the better of the two to
   * get wrong — but it would still be a bug.
   */
  unbind(ws: WebSocket): void {
    this.bySocket.delete(ws);
  }

  /** Does this player currently hold at least one live socket? */
  isConnected(playerId: string): boolean {
    if (playerId.length === 0) return false;
    for (const binding of this.bySocket.values()) {
      if (binding.playerId === playerId || binding.inventoryId === playerId) return true;
    }
    return false;
  }

  /** Inventory key for a socket, or null before its character has been resolved. */
  inventoryIdForSocket(ws: WebSocket): string | null {
    return this.bySocket.get(ws)?.inventoryId ?? null;
  }

  /**
   * Refuses the mutation when the player is connected. Returns true when it did.
   *
   * 409 rather than 401 or 403: the caller is not forbidden from inventory access in
   * general, this particular route is not the one they should be using, and the
   * client's REST path already treats any non-2xx as a rejection and reverts its
   * optimistic write.
   */
  guardMutation(res: GuardableResponse, playerId: string): boolean {
    if (!this.isConnected(playerId)) return false;
    res.status(409).json({
      error: 'INVENTORY_OWNED_BY_LIVE_SESSION',
      reason: 'inventory_mutations_go_over_the_socket',
    });
    return true;
  }

  /** Test and teardown seam. */
  clear(): void {
    this.bySocket.clear();
  }

  get size(): number {
    return this.bySocket.size;
  }
}

/** Process-wide instance, matching `webSocketIdentityTunnel`'s shape. */
export const inventorySessionGuard = new InventorySessionGuard();