/**
 * World map state — the player's discovered regions, completed acts, walked
 * connections, and unlocked gates.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Follows the `WaypointDiscoveryState` pattern in `gameplay/frontier-waypoints.ts`:
 * one `Map<playerId, Set<...>>` per tracked concern, helpers that mutate in
 * place and return a boolean for "was this new information", and id validation
 * against the authored table so a typo never silently creates a new region.
 *
 * Immutable at the state-object level: the helpers never replace the outer
 * state object's references, but they do mutate the inner maps/sets — exactly
 * like `discoverWaypoint` in `frontier-waypoints.ts`. Callers that need a
 * snapshot spread the maps themselves.
 *
 * Zero engine imports. Pure state + pure helpers.
 */

import { WORLD_REGION_TABLE } from './world-regions';

/** Player's map progress. One entry per tracked concern, keyed by player id. */
export interface WorldMapState {
  /** playerId -> set of discovered region ids. */
  readonly discoveredRegions: Map<string, Set<string>>;
  /** playerId -> set of completed act ids. */
  readonly completedActs: Map<string, Set<string>>;
  /** playerId -> set of walked connection ids. */
  readonly walkedConnections: Map<string, Set<string>>;
  /** playerId -> set of unlocked gate ids. */
  readonly unlockedGates: Map<string, Set<string>>;
}

/** An empty map state. No player has discovered anything yet. */
export function createWorldMapState(): WorldMapState {
  return {
    discoveredRegions: new Map(),
    completedActs: new Map(),
    walkedConnections: new Map(),
    unlockedGates: new Map(),
  };
}

/** WorldMapLedger — the serialisable projection of WorldMapState. */
export interface WorldMapLedger {
  readonly discoveredRegions: readonly [string, readonly string[]][];
  readonly completedActs: readonly [string, readonly string[]][];
  readonly walkedConnections: readonly [string, readonly string[]][];
  readonly unlockedGates: readonly [string, readonly string[]][];
}

/** Serialise WorldMapState to a ledger for persistence / sync. */
export function marshalWorldMapState(state: WorldMapState): WorldMapLedger {
  const toLedger = (map: Map<string, Set<string>>): [string, readonly string[]][] =>
    Array.from(map.entries()).map(([playerId, ids]) => [playerId, [...ids]]);
  return {
    discoveredRegions: toLedger(state.discoveredRegions),
    completedActs: toLedger(state.completedActs),
    walkedConnections: toLedger(state.walkedConnections),
    unlockedGates: toLedger(state.unlockedGates),
  };
}

/** Rehydrate a WorldMapState from a ledger. */
export function unmarshalWorldMapState(ledger: WorldMapLedger): WorldMapState {
  const fromLedger = (entries: readonly [string, readonly string[]][]): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>();
    for (const [playerId, ids] of entries) {
      map.set(playerId, new Set(ids));
    }
    return map;
  };
  return {
    discoveredRegions: fromLedger(ledger.discoveredRegions),
    completedActs: fromLedger(ledger.completedActs),
    walkedConnections: fromLedger(ledger.walkedConnections),
    unlockedGates: fromLedger(ledger.unlockedGates),
  };
}

/** True when a player has discovered a region. */
export function isRegionDiscovered(
  state: WorldMapState,
  playerId: string,
  regionId: string,
): boolean {
  return state.discoveredRegions.get(playerId)?.has(regionId) ?? false;
}

/** True when a player has completed an act. */
export function isActCompleted(
  state: WorldMapState,
  playerId: string,
  actId: string,
): boolean {
  return state.completedActs.get(playerId)?.has(actId) ?? false;
}

/** True when a player has walked a connection. */
export function isConnectionWalked(
  state: WorldMapState,
  playerId: string,
  connectionId: string,
): boolean {
  return state.walkedConnections.get(playerId)?.has(connectionId) ?? false;
}

/** True when a player has unlocked a gate. */
export function isGateUnlocked(
  state: WorldMapState,
  playerId: string,
  gateId: string,
): boolean {
  return state.unlockedGates.get(playerId)?.has(gateId) ?? false;
}

/**
 * Mark a region as discovered for a player.
 *
 * Returns true when this was a NEW discovery, false if already known.
 * Returns false when `regionId` is not a known region id.
 */
export function discoverRegion(
  state: WorldMapState,
  playerId: string,
  regionId: string,
): boolean {
  if (!isRegionId(regionId)) return false;
  let set = state.discoveredRegions.get(playerId);
  if (!set) {
    set = new Set();
    state.discoveredRegions.set(playerId, set);
  }
  if (set.has(regionId)) return false;
  set.add(regionId);
  return true;
}

/**
 * Record that a player has walked a connection.
 *
 * Returns true when this was a NEW walk, false if already recorded.
 * Returns false when `connectionId` is not a known connection id.
 */
export function walkConnection(
  state: WorldMapState,
  playerId: string,
  connectionId: string,
): boolean {
  if (!isConnectionId(connectionId)) return false;
  let set = state.walkedConnections.get(playerId);
  if (!set) {
    set = new Set();
    state.walkedConnections.set(playerId, set);
  }
  if (set.has(connectionId)) return false;
  set.add(connectionId);
  return true;
}

/**
 * Mark an act as completed for a player.
 *
 * Returns true when this was a NEW completion, false if already completed.
 * Returns false when `actId` is not a known act id.
 */
export function completeAct(
  state: WorldMapState,
  playerId: string,
  actId: string,
): boolean {
  if (!isActId(actId)) return false;
  let set = state.completedActs.get(playerId);
  if (!set) {
    set = new Set();
    state.completedActs.set(playerId, set);
  }
  if (set.has(actId)) return false;
  set.add(actId);
  return true;
}

/**
 * Unlock a gate for a player.
 *
 * Returns true when this was a NEW unlock, false if already unlocked.
 * `gateId` is any opaque string — gates are named by quests and acts, not by
 * this table — so no id validation is performed here.
 */
export function unlockGate(state: WorldMapState, playerId: string, gateId: string): boolean {
  let set = state.unlockedGates.get(playerId);
  if (!set) {
    set = new Set();
    state.unlockedGates.set(playerId, set);
  }
  if (set.has(gateId)) return false;
  set.add(gateId);
  return true;
}

/** All discovered region ids for a player. */
export function getDiscoveredRegions(state: WorldMapState, playerId: string): readonly string[] {
  return Array.from(state.discoveredRegions.get(playerId) ?? []);
}

/** All completed act ids for a player. */
export function getCompletedActs(state: WorldMapState, playerId: string): readonly string[] {
  return Array.from(state.completedActs.get(playerId) ?? []);
}

/** All walked connection ids for a player. */
export function getWalkedConnections(state: WorldMapState, playerId: string): readonly string[] {
  return Array.from(state.walkedConnections.get(playerId) ?? []);
}

/** All unlocked gate ids for a player. */
export function getUnlockedGates(state: WorldMapState, playerId: string): readonly string[] {
  return Array.from(state.unlockedGates.get(playerId) ?? []);
}

function isRegionId(id: string): id is string {
  return WORLD_REGION_TABLE.regions.some((region) => region.id === id);
}

function isActId(id: string): id is string {
  return WORLD_REGION_TABLE.acts.some((act) => act.id === id);
}

function isConnectionId(id: string): id is string {
  return WORLD_REGION_TABLE.connections.some((conn) => conn.id === id);
}
