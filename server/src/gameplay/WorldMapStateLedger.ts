/**
 * WorldMapStateLedger — the server-side owner of per-player world map progress.
 *
 * WHAT THIS OWNS
 * --------------
 * The server-authoritative `WorldMapState` for every player in a session:
 * discovered regions, completed acts, walked connections, unlocked gates. The
 * shared helpers in `@shared/contracts` (world-map-state.ts) already own the
 * mutation rules and id validation; this module owns the *per-session ledger*
 * that holds one `WorldMapState` per player, mirroring the `FrontierWaypoint`
 * / `QuestFlags` pattern.
 *
 * WHY A SERVER LEDGER AND NOT CLIENT STATE
 * ---------------------------------------
 * Discovery, completion and unlocks are pacing/authority decisions. A client
 * that could mark a region discovered or an act completed would skip content.
 * The server records proximity-based discovery and validates player-initiated
 * intents (walk connection, complete act, unlock gate) before mutating.
 *
 * WHAT THIS DOES NOT OWN
 * ----------------------
 * The authored tables (regions, acts, connections). Those live in
 * `@shared/contracts` (world-regions.ts) — one owner.
 * The position write after a teleport / connection walk. That is the action
 * handler's job, after this module validates (same as the waypoint pattern).
 *
 * INTEGRATION POINT
 * -----------------
 * Complete, tested rules. The endpoint wiring (a `GAMEPLAY_COMMAND` /
 * `ACTION` carrying "walk connection X" / "complete act Y" / "unlock gate Z",
 * proximity-based region discovery in the movement tick, and syncing the
 * ledger to the client) is the next step — see the meta-implementation plan
 * W6/W11/W12.
 */

import {
  type WorldMapState,
  createWorldMapState,
  discoverRegion,
  walkConnection,
  completeAct,
  unlockGate,
  isRegionDiscovered,
  isActCompleted,
  isConnectionWalked,
  isGateUnlocked,
  getDiscoveredRegions,
  getCompletedActs,
  getWalkedConnections,
  getUnlockedGates,
  marshalWorldMapState,
  unmarshalWorldMapState,
  type WorldMapLedger,
} from '@shared/contracts';
import { WORLD_REGIONS } from '@shared/contracts';

/** Per-player world map state, held in one WorldMapState object. */
export interface WorldMapLedgerState {
  readonly state: WorldMapState;
}

/** An empty ledger. No player has discovered anything yet. */
export function createWorldMapLedger(): WorldMapLedgerState {
  return { state: createWorldMapState() };
}

/** Rehydrate a ledger from a marshalled ledger (persistence / sync). */
export function loadWorldMapLedger(ledger: WorldMapLedger): WorldMapLedgerState {
  return { state: unmarshalWorldMapState(ledger) };
}

/** Serialise a ledger for persistence / sync to a client. */
export function saveWorldMapLedger(ledger: WorldMapLedgerState): WorldMapLedger {
  return marshalWorldMapState(ledger.state);
}

/** Record a player's discovery of a region (server-side, usually proximity). Returns true if new. */
export function tryDiscoverRegion(
  ledger: WorldMapLedgerState,
  playerId: string,
  regionId: string,
): boolean {
  return discoverRegion(ledger.state, playerId, regionId);
}

/** Record that a player has walked a connection. Returns true if new. */
export function tryWalkConnection(
  ledger: WorldMapLedgerState,
  playerId: string,
  connectionId: string,
): boolean {
  return walkConnection(ledger.state, playerId, connectionId);
}

/** Mark an act as completed for a player. Returns true if new. */
export function tryCompleteAct(
  ledger: WorldMapLedgerState,
  playerId: string,
  actId: string,
): boolean {
  return completeAct(ledger.state, playerId, actId);
}

/** Unlock a gate for a player. Returns true if new. */
export function tryUnlockGate(
  ledger: WorldMapLedgerState,
  playerId: string,
  gateId: string,
): boolean {
  return unlockGate(ledger.state, playerId, gateId);
}

export function hasDiscoveredRegion(
  ledger: WorldMapLedgerState,
  playerId: string,
  regionId: string,
): boolean {
  return isRegionDiscovered(ledger.state, playerId, regionId);
}

export function hasCompletedAct(
  ledger: WorldMapLedgerState,
  playerId: string,
  actId: string,
): boolean {
  return isActCompleted(ledger.state, playerId, actId);
}

export function hasWalkedConnection(
  ledger: WorldMapLedgerState,
  playerId: string,
  connectionId: string,
): boolean {
  return isConnectionWalked(ledger.state, playerId, connectionId);
}

export function hasUnlockedGate(
  ledger: WorldMapLedgerState,
  playerId: string,
  gateId: string,
): boolean {
  return isGateUnlocked(ledger.state, playerId, gateId);
}

export function getPlayerDiscoveredRegions(
  ledger: WorldMapLedgerState,
  playerId: string,
): readonly string[] {
  return getDiscoveredRegions(ledger.state, playerId);
}

export function getPlayerCompletedActs(
  ledger: WorldMapLedgerState,
  playerId: string,
): readonly string[] {
  return getCompletedActs(ledger.state, playerId);
}

export function getPlayerWalkedConnections(
  ledger: WorldMapLedgerState,
  playerId: string,
): readonly string[] {
  return getWalkedConnections(ledger.state, playerId);
}

export function getPlayerUnlockedGates(
  ledger: WorldMapLedgerState,
  playerId: string,
): readonly string[] {
  return getUnlockedGates(ledger.state, playerId);
}
export function discoverRegionsNear(
  ledger: WorldMapLedgerState,
  playerId: string,
  x: number,
  z: number,
): string[] {
  const newlyDiscovered: string[] = [];
  for (const region of WORLD_REGIONS) {
    const dx = x - region.x;
    const dz = z - region.z;
    const distSq = dx * dx + dz * dz;
    const radius = region.discoveryRadius > 0 ? region.discoveryRadius : region.radius;
    if (distSq <= radius * radius) {
      if (tryDiscoverRegion(ledger, playerId, region.id)) {
        newlyDiscovered.push(region.id);
      }
    }
  }
  return newlyDiscovered;
}