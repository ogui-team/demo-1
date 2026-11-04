/**
 * World progression — abilities, quests, collected items, and player level
 * for the world layer.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * One ledger per player for the four progression concerns the world systems
 * need to agree on: which abilities are unlocked, which quests are complete,
 * which items have been collected, and what level the player is. Gates and
 * composite gates are checked against this ledger so a quest gate, an act
 * lock, and an ability requirement all answer from the same numbers.
 *
 * Follows the same `Map<playerId, Set<...>>` idiom as
 * `WaypointDiscoveryState` and `WorldMapState`, with the same in-place
 * mutation + boolean-return convention.
 *
 * Zero engine imports. Pure state + pure helpers.
 */

export interface WorldProgressionState {
  /** playerId -> set of unlocked ability ids. */
  readonly abilities: Map<string, Set<string>>;
  /** playerId -> map of questId -> completion state ('in-progress' | 'completed' | 'failed'). */
  readonly quests: Map<string, Map<string, 'in-progress' | 'completed' | 'failed'>>;
  /** playerId -> map of itemId -> collected count. */
  readonly collectedItems: Map<string, Map<string, number>>;
  /** playerId -> player level (>= 1). */
  readonly playerLevels: Map<string, number>;
}

/** WorldProgressionLedger — the serialisable projection of WorldProgressionState. */
export interface WorldProgressionLedger {
  readonly abilities: readonly [string, readonly string[]][];
  readonly quests: readonly [string, readonly [string, 'in-progress' | 'completed' | 'failed'][]][];
  readonly collectedItems: readonly [string, readonly [string, number][]][];
  readonly playerLevels: readonly [string, number][];
}

/** An empty progression state. No player has unlocked anything yet. */
export function createWorldProgressionState(): WorldProgressionState {
  return {
    abilities: new Map(),
    quests: new Map(),
    collectedItems: new Map(),
    playerLevels: new Map(),
  };
}

/** Serialise WorldProgressionState to a ledger for persistence / sync. */
export function marshalWorldProgressionState(state: WorldProgressionState): WorldProgressionLedger {
  const toLedgerAbilities = (map: Map<string, Set<string>>): [string, readonly string[]][] =>
    Array.from(map.entries()).map(([playerId, ids]) => [playerId, [...ids]]);
  const toLedgerQuests = (
    map: Map<string, Map<string, 'in-progress' | 'completed' | 'failed'>>,
  ): [string, readonly [string, 'in-progress' | 'completed' | 'failed'][]][] =>
    Array.from(map.entries()).map(([playerId, quests]) => [
      playerId,
      Array.from(quests.entries()),
    ]);
  const toLedgerItems = (map: Map<string, Map<string, number>>): [string, readonly [string, number][]][] =>
    Array.from(map.entries()).map(([playerId, items]) => [playerId, Array.from(items.entries())]);
  const toLedgerLevels = (map: Map<string, number>): [string, number][] =>
    Array.from(map.entries());
  return {
    abilities: toLedgerAbilities(state.abilities),
    quests: toLedgerQuests(state.quests),
    collectedItems: toLedgerItems(state.collectedItems),
    playerLevels: toLedgerLevels(state.playerLevels),
  };
}

/** Rehydrate a WorldProgressionState from a ledger. */
export function unmarshalWorldProgressionState(
  ledger: WorldProgressionLedger,
): WorldProgressionState {
  const fromLedgerStrings = (
    entries: readonly [string, readonly string[]][],
  ): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>();
    for (const [playerId, ids] of entries) {
      map.set(playerId, new Set(ids));
    }
    return map;
  };
  const fromLedgerQuests = (
    entries: readonly [string, readonly [string, 'in-progress' | 'completed' | 'failed'][]][],
  ): Map<string, Map<string, 'in-progress' | 'completed' | 'failed'>> => {
    const map = new Map<string, Map<string, 'in-progress' | 'completed' | 'failed'>>();
    for (const [playerId, quests] of entries) {
      map.set(playerId, new Map(quests));
    }
    return map;
  };
  const fromLedgerItems = (
    entries: readonly [string, readonly [string, number][]][],
  ): Map<string, Map<string, number>> => {
    const map = new Map<string, Map<string, number>>();
    for (const [playerId, items] of entries) {
      map.set(playerId, new Map(items));
    }
    return map;
  };
  const fromLedgerLevels = (entries: readonly [string, number][]): Map<string, number> => {
    const map = new Map<string, number>();
    for (const [playerId, level] of entries) {
      map.set(playerId, level);
    }
    return map;
  };
  return {
    abilities: fromLedgerStrings(ledger.abilities),
    quests: fromLedgerQuests(ledger.quests),
    collectedItems: fromLedgerItems(ledger.collectedItems),
    playerLevels: fromLedgerLevels(ledger.playerLevels),
  };
}

/** A gate — a requirement that must hold before something is unlocked. */
export type GateId = string;

/** True when a player meets a single gate. */
export type GateCheck = (state: WorldProgressionState, playerId: string, gateId: string) => boolean;

/** True when a player meets every gate in a composite set. */
export type CompositeGateCheck = (state: WorldProgressionState, playerId: string, gateIds: readonly string[]) => boolean;

/** Get a player's level, defaulting to 1. */
export function getPlayerLevel(state: WorldProgressionState, playerId: string): number {
  return state.playerLevels.get(playerId) ?? 1;
}

/** Get a player's ability set (empty when none). */
export function getPlayerAbilities(state: WorldProgressionState, playerId: string): readonly string[] {
  return Array.from(state.abilities.get(playerId) ?? []);
}

/** Get a player's collected items (empty map when none). */
export function getPlayerCollectedItems(state: WorldProgressionState, playerId: string): readonly [string, number][] {
  return Array.from(state.collectedItems.get(playerId) ?? []);
}

/** Get a player's quest states (empty map when none). */
export function getPlayerQuests(state: WorldProgressionState, playerId: string): readonly [string, 'in-progress' | 'completed' | 'failed'][] {
  return Array.from(state.quests.get(playerId) ?? []);
}

/**
 * Unlock an ability for a player.
 *
 * Returns true when this was a NEW unlock, false if already unlocked.
 */
export function unlockAbility(
  state: WorldProgressionState,
  playerId: string,
  abilityId: string,
): boolean {
  let set = state.abilities.get(playerId);
  if (!set) {
    set = new Set();
    state.abilities.set(playerId, set);
  }
  if (set.has(abilityId)) return false;
  set.add(abilityId);
  return true;
}

/**
 * Record a quest outcome for a player.
 *
 * Returns true when the quest state was newly set or changed, false when it
 * was already in the requested state.
 */
export function completeQuest(
  state: WorldProgressionState,
  playerId: string,
  questId: string,
  outcome: 'completed' | 'failed' | 'in-progress' = 'completed',
): boolean {
  let quests = state.quests.get(playerId);
  if (!quests) {
    quests = new Map();
    state.quests.set(playerId, quests);
  }
  const current = quests.get(questId);
  if (current === outcome) return false;
  quests.set(questId, outcome);
  return true;
}

/** Mark a quest as in-progress for a player. Returns true when newly set or changed. */
export function startQuest(
  state: WorldProgressionState,
  playerId: string,
  questId: string,
): boolean {
  return completeQuest(state, playerId, questId, 'in-progress');
}

/**
 * Collect items for a player.
 *
 * `count` defaults to 1 and must be >= 1. Returns the new total count for the
 * item after adding `count`.
 */
export function collectItem(
  state: WorldProgressionState,
  playerId: string,
  itemId: string,
  count: number = 1,
): number {
  if (count < 1) {
    return state.collectedItems.get(playerId)?.get(itemId) ?? 0;
  }
  let items = state.collectedItems.get(playerId);
  if (!items) {
    items = new Map();
    state.collectedItems.set(playerId, items);
  }
  const current = items.get(itemId) ?? 0;
  const next = current + count;
  items.set(itemId, next);
  return next;
}

/** Remove `count` of an item from a player's collection. Returns the new total (clamped at 0). */
export function spendItem(
  state: WorldProgressionState,
  playerId: string,
  itemId: string,
  count: number = 1,
): number {
  if (count < 1) {
    return state.collectedItems.get(playerId)?.get(itemId) ?? 0;
  }
  const items = state.collectedItems.get(playerId);
  if (!items) return 0;
  const current = items.get(itemId) ?? 0;
  const next = Math.max(0, current - count);
  if (next === 0) {
    items.delete(itemId);
  } else {
    items.set(itemId, next);
  }
  return next;
}

/** How many of an item a player has collected. */
export function getItemCount(
  state: WorldProgressionState,
  playerId: string,
  itemId: string,
): number {
  return state.collectedItems.get(playerId)?.get(itemId) ?? 0;
}

/**
 * Set a player's level.
 *
 * Clamped to >= 1. Returns the level actually set. Returns false-ish (the
 * same level) when the level was already that value.
 */
export function setPlayerLevel(
  state: WorldProgressionState,
  playerId: string,
  level: number,
): number {
  const clamped = Math.max(1, Math.floor(level));
  const current = state.playerLevels.get(playerId) ?? 1;
  if (current === clamped) return current;
  state.playerLevels.set(playerId, clamped);
  return clamped;
}

/**
 * Check whether a player meets a single gate.
 *
 * The gate id is opaque here — the concrete gate logic (ability requirement,
 * quest completion, item threshold, level floor) lives in the gate's owner
 * module and is passed in via `gateCheck`. This helper is the single place
 * that reads the ledger for a gate, so there is one owner of "does this
 * player pass this gate".
 */
export function checkGate(
  state: WorldProgressionState,
  playerId: string,
  gateId: string,
  gateCheck: GateCheck,
): boolean {
  return gateCheck(state, playerId, gateId);
}

/**
 * Check whether a player meets every gate in a composite set.
 *
 * Returns true only when every gate passes. An empty set passes (vacuous
 * truth) — a composite gate with no requirements is always satisfied.
 */
export function checkCompositeGate(
  state: WorldProgressionState,
  playerId: string,
  gateIds: readonly string[],
  gateCheck: GateCheck,
): boolean {
  for (const gateId of gateIds) {
    if (!checkGate(state, playerId, gateId, gateCheck)) return false;
  }
  return true;
}

/** Default gate check: ability must be unlocked. */
export function gateRequiresAbility(state: WorldProgressionState, playerId: string, abilityId: string): boolean {
  return state.abilities.get(playerId)?.has(abilityId) ?? false;
}

/** Default gate check: quest must be completed. */
export function gateRequiresQuestCompleted(
  state: WorldProgressionState,
  playerId: string,
  questId: string,
): boolean {
  return state.quests.get(playerId)?.get(questId) === 'completed';
}

/** Default gate check: item count must meet threshold. */
export function gateRequiresItemCount(
  state: WorldProgressionState,
  playerId: string,
  itemId: string,
  threshold: number,
): boolean {
  return (state.collectedItems.get(playerId)?.get(itemId) ?? 0) >= threshold;
}

/** Default gate check: player level must meet floor. */
export function gateRequiresLevel(
  state: WorldProgressionState,
  playerId: string,
  levelFloor: number,
): boolean {
  return getPlayerLevel(state, playerId) >= levelFloor;
}
