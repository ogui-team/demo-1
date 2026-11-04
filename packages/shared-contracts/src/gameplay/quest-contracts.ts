/**
 * QuestContracts — the data shapes a quest system needs, and nothing else.
 *
 * WHY THIS LIVES IN SHARED-CONTRACTS (moved 2026-10-02 from the client)
 * -------------------------------------------------------------------
 * Quests became SERVER-AUTHORITATIVE. The server owns the rules, the progress and
 * the payout, so it needs the shapes; the client renders what the server says and
 * needs the same shapes. A file that both sides import is what stops the two
 * copies of a rule from disagreeing, and this is the same move that already
 * brought `aurelia-zones` and `aurelia-terrain` here: authored data the server
 * has to READ.
 *
 * The alternative was to leave this in the client and let the server grow its own
 * definitions, which is the duplication this project keeps paying for elsewhere —
 * two `FRONTIER_PLUS_BANDS` tables, two item catalogs, two gold vocabularies.
 *
 * WHAT IS HERE VS WHAT STAYED
 * --------------------------
 * Here: the shapes, the pure arithmetic (`questDayIndex`), and the objective
 * vocabulary. This file imports NOTHING — no engine, no THREE, no clock — which
 * is what made it safe to move in one piece.
 *
 * Still in the client (`client/src/2-systems/gameplay/systems/quests/`): the
 * `QuestSystem` STATE MACHINE. It reads the engine clock through the time shim
 * and registers with the system context, so it cannot move here. That is a real
 * asymmetry: after the move the server's copy of the rules is the authoritative
 * one and the client's is the singleplayer path.
 *
 * The client import path is preserved as a re-export shell, so no existing
 * importer had to change.
 */

/** Stable id of a quest. Content-owned; the system treats it as opaque. */
export type QuestId = string;

/** Stable id of the NPC that offers a quest. */
export type QuestNpcId = string;

/**
 * The daily reset period, in milliseconds.
 *
 * 24 h from the epoch, NOT local midnight. A calendar-midnight reset needs a
 * timezone, and a timezone is a per-player setting that the server would have to
 * agree on — which is precisely the problem a server-authoritative quest has to
 * solve rather than defer. A fixed period keeps the reset identical for every
 * client and leaves the "when does a player's day start" question open as one
 * explicit decision instead of being smeared through the arithmetic.
 */
export const QUEST_DAILY_PERIOD_MS = 24 * 60 * 60 * 1000;

/**
 * The wall-clock day index a timestamp falls in.
 *
 * Exported because the HUD shows "resets in 4 h 12 m" and the panel must compute
 * the same boundary the system will roll over on. Two implementations of this
 * arithmetic is how a panel ends up promising a reset the system then ignores.
 */
export function questDayIndex(nowMs: number): number {
  return Math.floor(nowMs / QUEST_DAILY_PERIOD_MS);
}

/** Milliseconds until the current day ends. Zero once the day has rolled. */
export function questMillisUntilDailyReset(nowMs: number): number {
  const elapsed = ((nowMs % QUEST_DAILY_PERIOD_MS) + QUEST_DAILY_PERIOD_MS) % QUEST_DAILY_PERIOD_MS;
  return QUEST_DAILY_PERIOD_MS - elapsed;
}

/**
 * How often a quest may be completed.
 *
 * `once` is a permanent ladder rung. `daily` resets its progress and its claimed
 * flag every `QUEST_DAILY_PERIOD_MS`.
 */
export type QuestCadence = 'once' | 'daily';

/**
 * Count N kills of a family.
 *
 * `enemyFamily: null` counts anything, which is what the low rungs of a kill
 * ladder want: a player who has not learned the rosters yet should not be
 * blocked by a filter they cannot see. The filter exists for the top rungs, where
 * "1000 stalkers" is a different promise from "1000 of anything".
 */
export interface KillObjective {
  readonly kind: 'kill';
  readonly enemyFamily: string | null;
  readonly required: number;
}

/**
 * Reach, and speak to, a named NPC.
 *
 * The daily-quest shape, and the reason this kind exists at all. A daily is
 * usually NOT a kill count — the ladder already measures that — it is "go and see
 * this person", which is a different promise, a different destination and a
 * different piece of feedback. Expressing it as `kill: 1` would have made the
 * daily lie about what it wanted and would have required the player to find a
 * mob before the smith would talk to them.
 *
 * `required` exists for uniformity but is always 1: a quest that wanted the same
 * NPC three times has nothing left to describe, so it should be three objectives.
 */
export interface VisitObjective {
  readonly kind: 'visit';
  readonly npcId: QuestNpcId;
  readonly required: number;
}

/**
 * Gather N units of a resource.
 *
 * Dual-path gather: foliage melee and kill-enemy both credit the same gather
 * objective, so a "collect 50 plant X" quest can be finished by chopping plants
 * OR by killing mobs that drop plant X. The `resourceId` is what both paths pay
 * into — the quest does not care how the resource was acquired, only that it
 * was.
 */
export interface GatherObjective {
  readonly kind: 'gather';
  readonly resourceId: string;
  readonly required: number;
}

/**
 * Reach a zone.
 *
 * Credited when the player enters the zone — the same discovery boundary
 * waypoints use, so a quest that says "find the northern pass" shares its
 * arrival test with the compass rather than inventing a second boundary.
 *
 * `required` is the number of distinct arrivals that count; it is normally 1.
 */
export interface ReachZoneObjective {
  readonly kind: 'reach-zone';
  readonly zoneId: string;
  readonly required: number;
}

/**
 * Carry N units of an item at claim time.
 *
 * Gathering an item earlier and dropping it again does not count: the
 * inventory must hold `count` copies when the quest turns in. The payout
 * path credits items, so this kind pairs naturally with `have-item`
 * objectives in a single quest line.
 */
export interface HaveItemObjective {
  readonly kind: 'have-item';
  readonly itemId: string;
  readonly count: number;
}

/**
 * The objective vocabulary.
 *
 * A union, not a bag of optional fields. An objective with `required: 0` and no
 * `kind` is unrepresentable, which is the point: an objective that cannot be
 * satisfied must be a compile error at the content site rather than a quest that
 * silently completes itself.
 */
export type QuestObjective =
  KillObjective
  | VisitObjective
  | GatherObjective
  | ReachZoneObjective
  | HaveItemObjective;

/** An item granted on completion. */
export interface QuestRewardItem {
  readonly itemId: string;
  readonly count: number;
}

export interface QuestReward {
  readonly gold: number;
  readonly items: readonly QuestRewardItem[];
  /**
   * Plus-tier steps granted to the held weapon, if any.
   *
   * A NUMBER OF STEPS, not a target tier, so the same field serves the daily
   * stone (a step) and a ladder boss (several) without a second meaning. The
   * weapon system already owns the plus ladder — see
   * `__previewEnhancementTier` and `WEAPON_EMISSIVE_TIERS` — so this is a step
   * REQUEST and the weapon system decides what it means.
   */
  readonly weaponPlusTierSteps: number;
  /**
   * XP granted to the claiming player's session character on turn-in.
   *
   * Paid through the same award path as mob kills (shared curve, credits, level-up
   * broadcast), so quest XP and kill XP are one progression rather than two.
   */
  readonly xp: number;
}

/** An authored quest. Immutable; progress lives in `QuestProgress`. */
export interface QuestDefinition {
  readonly id: QuestId;
  readonly title: string;
  readonly summary: string;
  /** The NPC who offers and turns in this quest. */
  readonly giverNpcId: QuestNpcId;
  readonly cadence: QuestCadence;
  readonly objectives: readonly QuestObjective[];
  readonly rewards: QuestReward;
  /**
   * Position in a progression chain. A quest whose `tier` is `n` becomes
   * available once a quest of tier `n - 1` has been CLAIMED, not merely started.
   *
   * Claimed, not started, on purpose: a player who abandons tier 3 halfway and
   * comes back should not find tier 4 already open behind it.
   */
  readonly tier: number;
  /**
   * Whether the quest needs a tier at all. A daily is never gated by a ladder —
   * it is the thing you do when the ladder is on cooldown.
   */
  readonly chains: boolean;
}

/**
 * Where a quest stands for one player.
 *
 * `available` is separate from `locked` only in that `locked` is not a stored
 * state: availability is DERIVED from the chain, so it cannot drift out of sync
 * with the quest that unlocked it. Storing it would mean every completion had to
 * walk back and rewrite its neighbours.
 */
export type QuestState = 'available' | 'active' | 'ready' | 'claimed' | 'locked';

/** Mutable progress for one quest, one player. */
export interface QuestProgress {
  state: Exclude<QuestState, 'locked' | 'available'>;
  /** One counter per objective, index-aligned with `QuestDefinition.objectives`. */
  counts: number[];
  /**
   * The day index this progress belongs to. `-1` for a `once` quest, which never
   * rolls over and so has no day to belong to.
   */
  dayIndex: number;
  /** Day index the quest was last claimed on; guards a single claim per day. */
  claimedOnDay: number;
}

/** JSON-safe quest progress saved with the owning character record. */
export interface QuestProgressRecord {
  readonly questId: QuestId;
  readonly state: QuestProgress['state'];
  readonly counts: readonly number[];
  readonly dayIndex: number;
  readonly claimedOnDay: number;
}

/** A read-only projection for the HUD. Never holds the mutable state object. */
export interface QuestView {
  readonly id: QuestId;
  readonly title: string;
  readonly summary: string;
  readonly giverNpcId: QuestNpcId;
  readonly cadence: QuestCadence;
  readonly state: QuestState;
  readonly objectives: readonly {
    readonly kind: QuestObjective['kind'];
    /** Present for a `visit` objective, so the HUD can say WHERE to go. */
    readonly npcId: QuestNpcId | null;
    readonly required: number;
    readonly current: number;
    readonly complete: boolean;
  }[];
  readonly rewards: QuestReward;
}

/** Why a quest action was refused. Returned rather than thrown. */
export type QuestRejection =
  | 'no-system'
  | 'unknown-quest'
  | 'not-available'
  | 'already-active'
  | 'already-claimed'
  | 'not-complete'
  | 'on-daily-cooldown'
  | 'not-enough-gold'
  | 'item-grant-failed';

export interface QuestActionResult {
  readonly ok: boolean;
  readonly reason?: QuestRejection;
  readonly message?: string;
}

const OK: QuestActionResult = { ok: true };

/** Builds a refusal. Shared so every call site produces the same shape. */
export function questRefusal(reason: QuestRejection, message: string): QuestActionResult {
  return { ok: false, reason, message };
}

export { OK as QUEST_ACTION_OK };

/**
 * Fresh progress for a quest that has never been seen.
 *
 * `dayIndex` is set by the system, not here: this function is called for content
 * that may be created before any clock has been read, and a quest that stamped
 * itself with `Date.now()` at construction would make the whole table
 * time-dependent at module load.
 */
export function createInitialQuestProgress(definition: QuestDefinition): QuestProgress {
  return {
    state: 'active',
    counts: definition.objectives.map(() => 0),
    dayIndex: -1,
    claimedOnDay: -1,
  };
}

/**
 * True when every objective is satisfied.
 *
 * Reads `required` from the DEFINITION, not from a stored total, so retuning a
 * quest's target downward immediately re-satisfies progress a player already
 * made. Clamped at `required` on the way in as well: a counter above its target
 * is never useful, and leaving it there makes the HUD read "1200 / 1000".
 */
export function areObjectivesComplete(
  definition: QuestDefinition,
  counts: readonly number[],
): boolean {
  for (let index = 0; index < definition.objectives.length; index += 1) {
    const objective = definition.objectives[index];
    // `have-item` carries its target in `count`; every other kind uses
    // `required`. Reading the wrong field would make a have-item objective
    // never fail (its `required` is undefined) and silently complete.
    const required = objective.kind === 'have-item' ? objective.count : objective.required;
    const current = counts[index] ?? 0;
    if (current < required) return false;
  }
  return true;
}