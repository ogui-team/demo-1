/**
 * QuestFlags — server-authoritative flag/var state for one session.
 *
 * WHAT THIS OWNS
 * --------------
 * The per-player `QuestFlagsState` ledger. Flags and vars are general game
 * state (doors, switches, cutscene flags, quest progression). The server owns
 * them authoritatively: a client can only send a `QuestFlagsDelta` intent, and
 * this system applies it after validation against the known id registry.
 *
 * WHAT THIS DOES NOT OWN
 * ----------------------
 * The authored meaning of any flag or var. Interpretation lives in the systems
 * that read it (quest gating, dialogue conditions, script triggers).
 *
 * The shared types and the single mutator `applyQuestFlagsDelta`. They live in
 * `@shared/contracts` (pokeemerald-flags.ts); this file imports them rather
 * than duplicating the mapping — one owner of the flag/var namespace.
 */

import {
  type QuestFlagId,
  type QuestVarId,
  type QuestFlagsState,
  type QuestFlagsDelta,
  type QuestFlagsDeltaResult,
  applyQuestFlagsDelta,
  EMPTY_QUEST_FLAGS_STATE,
  getFlagState,
  getVarState,
  KNOWN_QUEST_FLAGS,
  KNOWN_QUEST_VARS,
} from '@shared/contracts';

export interface QuestFlagLedger {
  readonly states: Map<string, QuestFlagsState>;
}

export function createQuestFlagLedger(): QuestFlagLedger {
  return { states: new Map() };
}

/** Detached copy of one player's flag/var state. Mutating the return does not touch the ledger. */
export function getPlayerFlagsState(
  ledger: QuestFlagLedger,
  playerId: string,
): QuestFlagsState {
  const current = ledger.states.get(playerId);
  if (!current) return EMPTY_QUEST_FLAGS_STATE;
  return {
    flags: new Map(current.flags),
    vars: new Map(current.vars),
  };
}

/** Whether a flag is currently set for a player. Absence reads as `clear`. */
export function hasFlag(
  ledger: QuestFlagLedger,
  playerId: string,
  flagId: QuestFlagId,
): boolean {
  return getFlagState(getPlayerFlagsState(ledger, playerId), flagId) === 'set';
}

/** A var's current value for a player. Absence reads as `0`. */
export function getVar(
  ledger: QuestFlagLedger,
  playerId: string,
  varId: QuestVarId,
): number {
  return getVarState(getPlayerFlagsState(ledger, playerId), varId);
}

/**
 * Applies a client's flag/var delta authoritatively.
 *
 * The delta is an intent from the client. Unknown flag/var ids are rejected
 * wholesale by `applyQuestFlagsDelta` and the state is left untouched. Returns
 * the `QuestFlagsDeltaResult` so the caller can distinguish acceptance from
 * rejection and push the resulting snapshot (or the rejection reason) down.
 */
export function applyPlayerDelta(
  ledger: QuestFlagLedger,
  playerId: string,
  delta: QuestFlagsDelta,
): QuestFlagsDeltaResult {
  const base = getPlayerFlagsState(ledger, playerId);
  const result = applyQuestFlagsDelta(base, delta);

  if (result.ok && result.state) {
    ledger.states.set(playerId, result.state);
  }
  return result;
}

export function disposeQuestFlagLedger(ledger: QuestFlagLedger): void {
  ledger.states.clear();
}

export type {
  QuestFlagId,
  QuestVarId,
  QuestFlagsState,
  QuestFlagsDelta,
  QuestFlagsDeltaResult,
};

export {
  EMPTY_QUEST_FLAGS_STATE,
  KNOWN_QUEST_FLAGS,
  KNOWN_QUEST_VARS,
  getFlagState,
  getVarState,
};
