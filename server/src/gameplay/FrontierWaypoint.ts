/**
 * FrontierWaypoint — the server-side waypoint rules.
 *
 * WHAT THIS OWNS
 * ---------------
 * Two things, both pure over injected state:
 *
 *   1. THE DISCOVERY LEDGER — which player has discovered which
 *      waypoint. Discovery is the pacing mechanic: you must walk to
 *      a waypoint once before you can teleport to it. The ledger is
 *      SERVER state so a client cannot fake discoveries.
 *
 *   2. THE TELEPORT RULE — validates that the player is at a
 *      discovered waypoint, the target is discovered, and they're
 *      not in combat. The actual position write is done by the
 *      caller (the action handler) after this validates.
 *
 * WHAT THIS DOES NOT OWN
 * ------------------------
 * The actual position change. That's a write the action handler
 * performs after validation, same as the smith roll / soulstone
 * pattern: validate here, write there.
 *
 * INTEGRATION POINT
 * ------------------
 * Like `tryUseSoulstoneStation`, these are complete, tested rules
 * whose endpoint wiring is the next step: the action that carries
 * "player teleports to waypoint X" has to validate position, check
 * the ledger, and write the new position in one server-side handler.
 */

import {
  FRONTIER_WAYPOINTS,
  FRONTIER_WAYPOINT_IDS,
  isWaypointId,
  nearestWaypoint,
  type FrontierWaypoint,
  type WaypointDiscoveryState,
  createWaypointDiscoveryState,
  discoverWaypoint,
  getDiscoveredWaypoints,
  getDiscoveredWaypointDefs,
  validateWaypointTeleport,
  type WaypointTeleportResult,
} from '@shared/contracts';

/** Per-player discovered waypoint sets. */
export interface WaypointDiscoveryLedger {
  readonly discovered: Map<string, Set<string>>;
}

/** An empty ledger. */
export function createWaypointLedger(): WaypointDiscoveryLedger {
  return { discovered: new Map() };
}

/** Re-export shared types for the endpoint. */
export type {
  WaypointDiscoveryState,
  WaypointTeleportResult,
  FrontierWaypoint,
};

/** Re-export shared functions. */
export {
  FRONTIER_WAYPOINTS,
  FRONTIER_WAYPOINT_IDS,
  isWaypointId,
  nearestWaypoint,
  createWaypointDiscoveryState,
  discoverWaypoint,
  getDiscoveredWaypoints,
  getDiscoveredWaypointDefs,
  validateWaypointTeleport,
};

/**
 * Record a player's discovery of a waypoint, or no-op if already known.
 *
 * Returns true if this was a NEW discovery.
 */
export function tryDiscoverWaypoint(
  ledger: WaypointDiscoveryLedger,
  playerId: string,
  waypointId: string,
): boolean {
  if (!isWaypointId(waypointId)) return false;
  let set = ledger.discovered.get(playerId);
  if (!set) {
    set = new Set();
    ledger.discovered.set(playerId, set);
  }
  if (set.has(waypointId)) return false;
  set.add(waypointId);
  return true;
}

/**
 * Check if a player has discovered a waypoint.
 */
export function hasPlayerDiscoveredWaypoint(
  ledger: WaypointDiscoveryLedger,
  playerId: string,
  waypointId: string,
): boolean {
  return ledger.discovered.get(playerId)?.has(waypointId) ?? false;
}

/**
 * Get all discovered waypoint definitions for a player.
 */
export function getPlayerDiscoveredWaypoints(
  ledger: WaypointDiscoveryLedger,
  playerId: string,
): readonly FrontierWaypoint[] {
  const ids = Array.from(ledger.discovered.get(playerId) ?? []);
  return FRONTIER_WAYPOINTS.filter((wp) => ids.includes(wp.id));
}