/**
 * FrontierTags — the authoritative tag vocabulary for Aurelia Frontier.
 *
 * WHY THIS EXISTS
 * ---------------
 * Milestone 2 introduces job identity, combat lock, and vision masking. Those
 * all need to write to the SAME tag pipeline the GAS ability layer already
 * uses (`AbilitySystem.addConditionTag` / `hasAllTags`), so that an archetype
 * ability can declare `requiredTags: ['Job.Hunter']` and the engine enforces
 * it at fire time with no bespoke check.
 *
 * We deliberately do NOT invent a second tag store. `AbilitySystem` already
 * owns one (`conditionTags: Map<string, Set<string>>`), and the entity
 * attribute store already owns a second (`EntityAttributes.tags`). The
 * frontier systems write into the GAS condition-tag store because that is the
 * one abilities actually read. Entity-level tags remain for editor/debug
 * inspection and are mirrored from the same source of truth.
 *
 * KEPT IN SYNC BY: FrontierJobSystem writes, FrontierCombatLockSystem writes
 * State.InCombat, FrontierVisibilitySystem writes Status.VisionBlocked.
 */

export const FrontierTag = {
  // ── Job identity (Silkroad-inspired: Hunter vs. Thief) ──────────────────
  /** Default state straight out of character creation. No faction, no aggro. */
  JobNeutral: 'Job.Neutral',
  /** Silverguard Guild. Bounty-hunting bandits, attacked by Thieves. */
  JobHunter: 'Job.Hunter',
  /** Shadow Syndicate. Outlaw, can loot contraband caches in the wilds. */
  JobThief: 'Job.Thief',
  /** A Thief currently wearing a hunter's cloak (disguise active). */
  DisguisedAsHunter: 'Job.DisguisedAsHunter',
  /** A Hunter currently wearing a thief's mask (disguise active). */
  DisguisedAsThief: 'Job.DisguisedAsThief',
  /** Carrying a signed bounty; Thieves will prioritise this target. */
  MarkedForBounty: 'Job.MarkedForBounty',
  /**
   * A Thief whose infamy has risen through killing non-bandit targets.
   * Milestone 3. Distinct from `MarkedForBounty` (an explicit guild warrant)
   * because infamy is EARNED by the player, not issued by a hunter, and decays
   * on its own.
   */
  StateWanted: 'State.Wanted',

  // ── Combat lock / safe zones ───────────────────────────────────────────
  /**
   * 15 s lock, set on dealing OR receiving damage. While set, the bearer may
   * not enter a settlement. Cleared by FrontierCombatLockSystem only.
   */
  StateInCombat: 'State.InCombat',
  /** Standing inside a settlement that respects the combat lock. */
  StateSafeZoneProtected: 'State.SafeZoneProtected',

  // ── Vision ────────────────────────────────────────────────────────────
  /**
   * Client-side mask. Written when the authoritative visibility snapshot says
   * this entity failed the LOS/distance test. Purely presentational: the
   * authoritative damage path never reads it.
   */
  StatusVisionBlocked: 'Status.VisionBlocked',
} as const;

export type FrontierTagValue = (typeof FrontierTag)[keyof typeof FrontierTag];

/** Every job tag, in the order the cloak-swap logic walks them. */
export const FRONTIER_JOB_TAGS: readonly FrontierTagValue[] = [
  FrontierTag.JobNeutral,
  FrontierTag.JobHunter,
  FrontierTag.JobThief,
];

/** Human-readable labels for the HUD. Not used by any gameplay rule. */
export const FRONTIER_JOB_LABELS: Readonly<Record<FrontierTagValue, string>> = {
  [FrontierTag.JobNeutral]: 'Unsworn',
  [FrontierTag.JobHunter]: 'Hunter',
  [FrontierTag.JobThief]: 'Thief',
  [FrontierTag.DisguisedAsHunter]: 'Disguised',
  [FrontierTag.DisguisedAsThief]: 'Disguised',
  [FrontierTag.MarkedForBounty]: 'Marked',
  [FrontierTag.StateWanted]: 'Wanted',
  [FrontierTag.StateInCombat]: 'In Combat',
  [FrontierTag.StateSafeZoneProtected]: 'Protected',
  [FrontierTag.StatusVisionBlocked]: 'Unseen',
};

/**
 * Narrowing guard. Keeps `as FrontierTagValue` honest at the few places that
 * build a tag from data rather than from the constant object.
 */
export function isFrontierJobTag(value: string): value is FrontierTagValue {
  return (
    value === FrontierTag.JobNeutral ||
    value === FrontierTag.JobHunter ||
    value === FrontierTag.JobThief
  );
}
