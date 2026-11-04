/**
 * PokeEmerald Quest Flags and Vars — shared side of pokeemerald Phase 1.
 *
 * PokeEmerald's save block carries two kinds of persistent truth: FLAGS
 * (booleans addressed by a u16 id) and VARS (u16 values addressed by a u16 id).
 * The server adjudicates quest progress and the client renders it, so both
 * sides must agree on what a flag id means, what a var id means, and how a
 * delta changes the state. A second copy of this on either side is how the
 * frontier's quests and the client's quest log disagree about whether a flag
 * is set.
 *
 * ONE NAMESPACE
 * -------------
 * Flags and vars live in ONE `QuestFlagsState`. There is one state, one
 * mutator (`applyQuestFlagsDelta`), and one rejection path for unknown ids.
 * A second map on either side is how two owners of one mapping drift apart
 * without either copy breaking.
 *
 * UNKNOWN ID REJECTION
 * --------------------
 * `applyQuestFlagsDelta` rejects any flag or var id that is not in the known
 * registry. An unknown id is never silently inserted as "clear" or zero:
 * that is the black-hole classifier (a default that swallows the unknown),
 * and it is how a typo'd flag id becomes a permanent "never triggers" quest.
 *
 * This file imports nothing — no engine, no THREE, no clock — which is what
 * makes it safe for both the server and the client to import in one piece.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Ids
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A pokeemerald flag id, a u16 bit index into the save block's flag array.
 *
 * Branded so a flag id can never be passed where a var id is expected — the
 * two address spaces are disjoint and mixing them is a silent bug, not a type
 * error if both are plain `number`.
 */
export type QuestFlagId = number & { readonly __brand: 'QuestFlagId' };

/**
 * A pokeemerald var id, a u16 index into the save block's var array.
 */
export type QuestVarId = number & { readonly __brand: 'QuestVarId' };

/** Builds a flag id from a raw u16. Returns null when out of range. */
export function makeQuestFlagId(raw: number): QuestFlagId | null {
  if (!Number.isFinite(raw) || raw < 0 || raw > 0xffff || raw % 1 !== 0) {
    return null;
  }
  return raw as QuestFlagId;
}

/** Builds a var id from a raw u16. Returns null when out of range. */
export function makeQuestVarId(raw: number): QuestVarId | null {
  if (!Number.isFinite(raw) || raw < 0 || raw > 0xffff || raw % 1 !== 0) {
    return null;
  }
  return raw as QuestVarId;
}

// ─────────────────────────────────────────────────────────────────────────────
// State shapes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The state of one flag. `set` and `clear` are the only two states — there is
 * no "unknown" state in stored state. An id absent from the map means "never
 * observed", which reads as `clear` everywhere that matters.
 */
export type QuestFlagState = 'set' | 'clear';

/**
 * The state of one var: its current u16 value.
 */
export type QuestVarState = number;

/**
 * The complete flag/var state for one player or one session. ONE namespace:
 * flags and vars share this single object, not two side-by-side maps that can
 * drift out of step. All reads go through `getFlagState` / `getVarState`;
 * all writes go through `applyQuestFlagsDelta`.
 */
export interface QuestFlagsState {
  readonly flags: ReadonlyMap<QuestFlagId, QuestFlagState>;
  readonly vars: ReadonlyMap<QuestVarId, QuestVarState>;
}

/**
 * Empty state: no flag observed (all clear), no var assigned (all zero).
 */
export const EMPTY_QUEST_FLAGS_STATE: QuestFlagsState = {
  flags: new Map<QuestFlagId, QuestFlagState>(),
  vars: new Map<QuestVarId, QuestVarState>(),
};

// ─────────────────────────────────────────────────────────────────────────────
// Delta (changeset)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A changeset of flags and vars. Only ids named here are touched; everything
 * else in the state is carried forward unchanged.
 */
export interface QuestFlagsDelta {
  /** Flag ids to set. */
  readonly setFlags: readonly QuestFlagId[];
  /** Flag ids to clear. */
  readonly clearFlags: readonly QuestFlagId[];
  /** Var ids to assign, with their new values. */
  readonly setVars: readonly { readonly id: QuestVarId; readonly value: QuestVarState }[];
}

/**
 * The result of applying a delta. `ok` is false exactly when the delta names
 * an id that is not in the known registry — the delta is rejected wholesale,
 * and the state is untouched.
 */
export interface QuestFlagsDeltaResult {
  readonly ok: boolean;
  /** Present only when `ok` is true: the state after applying the delta. */
  readonly state?: QuestFlagsState;
  /** Present only when `ok` is false: flag ids that were not recognized. */
  readonly rejectedFlagIds?: readonly QuestFlagId[];
  /** Present only when `ok` is false: var ids that were not recognized. */
  readonly rejectedVarIds?: readonly QuestVarId[];
  /** Human-readable reason for the refusal. */
  readonly reason?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Known registries — the single source of truth for which ids exist.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Flag ids known to the system. Anything applied through
 * `applyQuestFlagsDelta` that is not in this list is rejected.
 *
 * Phase 1 content. These ids mirror pokeemerald's flag constants so that a
 * server-side quest and a client-side render path can both name the same
 * flag without a second copy of the table.
 */
export const KNOWN_QUEST_FLAGS: readonly QuestFlagId[] = [
  // Gym badges (pokeemerald FLAG_BADGE01_GET … FLAG_BADGE08_GET)
  0x283 as QuestFlagId,
  0x284 as QuestFlagId,
  0x285 as QuestFlagId,
  0x286 as QuestFlagId,
  0x287 as QuestFlagId,
  0x288 as QuestFlagId,
  0x289 as QuestFlagId,
  0x28a as QuestFlagId,
  // Story flags
  0x291 as QuestFlagId, // met Professor Birch
  0x292 as QuestFlagId, // chose starter
  0x293 as QuestFlagId, // received Pokédex
  0x294 as QuestFlagId, // delivered the Devon Goods
  0x295 as QuestFlagId, // defeated Team Magma/Aqua at Mt. Pyre
  0x296 as QuestFlagId, // obtained the Meteorite
  // System flags
  0x82d as QuestFlagId, // player has used Cut outside battle
  0x82e as QuestFlagId, // player has used Fly outside battle
  0x82f as QuestFlagId, // player has used Surf outside battle
  // Map/encounter flags
  0x300 as QuestFlagId, // Route 101 explored
  0x301 as QuestFlagId, // Route 102 explored
  0x302 as QuestFlagId, // Petalburg City visited
];

/**
 * Var ids known to the system. Anything applied through
 * `applyQuestFlagsDelta` that is not in this list is rejected.
 *
 * Phase 1 content. Game vars live in the 0x4000–0x4FFF band; special vars
 * live at 0x8000 and above.
 */
export const KNOWN_QUEST_VARS: readonly QuestVarId[] = [
  // Game vars (pokeemerald 0x4000 band)
  0x4000 as QuestVarId, // starter choice
  0x4001 as QuestVarId, // player's gender
  0x4002 as QuestVarId, // player's trainer id (low)
  0x4003 as QuestVarId, // player's trainer id (high)
  0x4004 as QuestVarId, // current map group
  0x4005 as QuestVarId, // current map number
  0x4006 as QuestVarId, // weather
  0x4007 as QuestVarId, // time of day
  // Special vars (pokeemerald 0x8000 band)
  0x8000 as QuestVarId, // LASTRESULT — result of the last script command
  0x8001 as QuestVarId, // player's money (low)
  0x8002 as QuestVarId, // player's money (high)
  0x8003 as QuestVarId, // player's money (top)
  0x8004 as QuestVarId, // item found / used
  0x8005 as QuestVarId, // Pokémon in party count
];

/** Fast membership test for flag ids. */
function isKnownFlagId(id: QuestFlagId): boolean {
  return KNOWN_QUEST_FLAGS.includes(id);
}

/** Fast membership test for var ids. */
function isKnownVarId(id: QuestVarId): boolean {
  return KNOWN_QUEST_VARS.includes(id);
}

// ─────────────────────────────────────────────────────────────────────────────
// applyQuestFlagsDelta
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Applies a flag/var delta to a state, immutably.
 *
 * Every flag id and var id in the delta must be in the known registry.
 * Unknown ids are rejected wholesale: the state is returned untouched, `ok`
 * is false, and the rejected ids are named so the caller can distinguish a
 * typo from a genuine gap in the registry.
 *
 * This is the ONLY writer of `QuestFlagsState`. Both the server (multiplayer)
 * and the client (singleplayer) call it, so there is one rule for how a flag
 * becomes set or a var changes value — never two copies that can disagree.
 *
 * @param state the current state (never mutated)
 * @param delta the changeset to apply
 * @returns `{ ok: true, state }` on success, or `{ ok: false, rejectedFlagIds,
 *   rejectedVarIds, reason }` on rejection
 */
export function applyQuestFlagsDelta(
  state: QuestFlagsState,
  delta: QuestFlagsDelta,
): QuestFlagsDeltaResult {
  const rejectedFlagIds: QuestFlagId[] = [];
  const rejectedVarIds: QuestVarId[] = [];

  for (const id of delta.setFlags) {
    if (!isKnownFlagId(id)) rejectedFlagIds.push(id);
  }
  for (const id of delta.clearFlags) {
    if (!isKnownFlagId(id)) rejectedFlagIds.push(id);
  }
  for (const entry of delta.setVars) {
    if (!isKnownVarId(entry.id)) rejectedVarIds.push(entry.id);
  }

  if (rejectedFlagIds.length > 0 || rejectedVarIds.length > 0) {
    return {
      ok: false,
      rejectedFlagIds,
      rejectedVarIds,
      reason:
        'Unknown flag or var id in delta; rejected wholesale so no silent '
        + 'default can swallow a typo. Rejected flag ids: '
        + JSON.stringify(rejectedFlagIds)
        + ', rejected var ids: ' + JSON.stringify(rejectedVarIds),
    };
  }

  const nextFlags = new Map<QuestFlagId, QuestFlagState>(state.flags);
  for (const id of delta.setFlags) nextFlags.set(id, 'set');
  for (const id of delta.clearFlags) nextFlags.set(id, 'clear');

  const nextVars = new Map<QuestVarId, QuestVarState>(state.vars);
  for (const entry of delta.setVars) nextVars.set(entry.id, entry.value);

  return {
    ok: true,
    state: { flags: nextFlags, vars: nextVars },
  };
}

/**
 * Reads a flag's state, defaulting to `'clear'` when the id has never been
 * observed. Absence is `clear`, never `unknown`.
 */
export function getFlagState(state: QuestFlagsState, id: QuestFlagId): QuestFlagState {
  return state.flags.get(id) ?? 'clear';
}

/**
 * Reads a var's value, defaulting to `0` when the id has never been assigned.
 * Absence is `0`, never `undefined`.
 */
export function getVarState(state: QuestFlagsState, id: QuestVarId): QuestVarState {
  return state.vars.get(id) ?? 0;
}

/** Builds an empty delta: touches nothing. */
export function emptyQuestFlagsDelta(): QuestFlagsDelta {
  return { setFlags: [], clearFlags: [], setVars: [] };
}
