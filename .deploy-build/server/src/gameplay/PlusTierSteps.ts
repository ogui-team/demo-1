/**
 * PlusTierSteps — the RULE behind a quest's weapon-step reward.
 *
 * WHY THIS IS A FILE AND NOT A PRIVATE METHOD ON `GameSession`
 * ------------------------------------------------------------
 * `GameSession._grantPlusTierSteps` was the only implementation of this rule,
 * it was `private`, and it was reachable only by booting a whole session. A rule
 * that cannot be called without a world is a rule that gets tested by reading it,
 * which is how the "5 of 9 editor suites are dead" class of defect gets in: a
 * test that cannot run reads as coverage and proves nothing.
 *
 * So the DECISION is separated from the ACT of writing. `planPlusTierStepGrant`
 * is pure — it reads an inventory and returns what should be written — and
 * `GameSession` keeps the writing, because the writing is the part that owns the
 * dirty flag, the `version++`, the disk save and the change event. Splitting it
 * that way means the interesting half is directly callable and the boring half
 * stays on the one code path that already had it.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 * ----------------------------------
 * It does not touch the quest runtime, the gold ports or the item-credit path.
 * The steps arrive here already decided; what is decided HERE is only "does this
 * weapon move, and to what".
 *
 * THE SILENT-FAILURE SHAPES THIS EXISTENCE PROVES
 * -------------------------------------------------
 *  - A refusal is a RETURN VALUE, never a thrown error and never a log line. The
 *    caller cannot ignore it by accident, because the signature is a result
 *    object and `ok: false` is the only way out.
 *  - "Already at the ceiling" is its own reason string. A caller that swallowed
 *    the reason would still see `ok: false`, which is the point.
 *  - The other metadata keys are PRESERVED. `setInstanceMetadata` replaces the
 *    bag rather than merging, so a caller that passed only `{ enhancementLevel }`
 *    would strip every affix off the weapon — a silent, unrecoverable downgrade
 *    of an item the player had already earned.
 */

/** Re-exported so a caller never has to know which file owns the ceiling. */
export { MAX_ENHANCEMENT_LEVEL } from './ServerInventoryWriter';

import { MAX_ENHANCEMENT_LEVEL } from './ServerInventoryWriter';
import type { GridInventory, GridItem } from '../system/InventoryManager';

/**
 * Why a step grant did not happen.
 *
 * A union rather than a free-form `reason: string` so a test can assert the
 * exact refusal and a caller can branch on it. `already-maxed` is separated from
 * `no-held-weapon` because the two mean opposite things to a player: one is
 * "your reward was correct and there is nothing left to give", the other is
 * "finish the quest holding a weapon".
 */
export type PlusTierStepRefusal =
  | 'no-held-weapon'
  | 'weapon-not-in-grid'
  | 'invalid-steps'
  | 'already-maxed';

export interface PlusTierStepGrantPlan {
  readonly ok: boolean;
  /** `null` on every refusal. A caller must not write anything in that case. */
  readonly instanceId: string | null;
  /**
   * Always the level the weapon was actually at, refusal or not — `0` only when
   * there is no weapon to read. Matches the client planner's contract, and the two
   * are compared against each other in `QuestWeaponPlusSteps.test.ts`: a client
   * shown "your sword is at +0" because a reward value was malformed is a lie the
   * player cannot act on.
   */
  readonly previousLevel: number;
  /** `null` on every refusal, including `already-maxed`. */
  readonly nextLevel: number | null;
  /**
   * The FULL replacement metadata bag, never a partial one.
   *
   * `InventoryManager.setInstanceMetadata` replaces rather than merges, so a
   * caller that passed `{ enhancementLevel }` alone would strip the affixes, the
   * corruption flag and the source table off the item.
   */
  readonly metadata: Record<string, unknown> | null;
  readonly refusal: PlusTierStepRefusal | null;
}

/**
 * Read an item's enhancement level out of its grid metadata.
 *
 * Returns 0 rather than throwing on a missing, wrongly-typed, fractional or
 * out-of-range value, because every one of those means the same thing here — an
 * item with no recorded plus level — and a quest reward that reads the level of
 * a legacy saved inventory must not refuse to pay out over it.
 *
 * The range is clamped to `MAX_ENHANCEMENT_LEVEL` so a hand-edited grid claiming
 * `+99` cannot make a step reward a no-op: the next level would compute as equal
 * to the current one and the reward would silently vanish. Clamping puts it at
 * the ceiling, where "already maxed" is reported as such.
 */
export function readEnhancementLevel(metadata: Record<string, unknown> | undefined): number {
  const raw = metadata?.enhancementLevel;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const level = Math.floor(raw);
  if (level <= 0) return 0;
  return Math.min(level, MAX_ENHANCEMENT_LEVEL);
}

/**
 * The level a step reward moves a weapon TO, or `null` when it must not move.
 *
 * `null` is the whole point. Returning the current level on refusal would let a
 * caller write the item's metadata back unchanged and report success, and the
 * quest would mark itself paid while the weapon never moved — a player would have
 * no way to tell that apart from progress that was never recorded.
 *
 * Steps are floored, not rounded and not rejected: a reward of 1.9 steps is a
 * reward of 1 step, and refusing it would strand a quest over a float. A
 * non-finite or non-positive step count is a caller bug rather than a balance
 * value, so it refuses.
 */
export function computePlusTierStepTarget(currentLevel: number, steps: number): number | null {
  if (!Number.isFinite(steps) || steps <= 0) return null;
  const whole = Math.floor(steps);
  if (whole <= 0) return null;

  const current = Math.min(
    MAX_ENHANCEMENT_LEVEL,
    Math.max(0, Math.floor(Number.isFinite(currentLevel) ? currentLevel : 0)),
  );
  const next = Math.min(MAX_ENHANCEMENT_LEVEL, current + whole);
  if (next === current) return null;
  return next;
}

/**
 * The grid instance a held-weapon id refers to, or `null`.
 *
 * `heldWeaponId` is an ITEM ID, not an instance id: `PlayerState.equipment` is a
 * list of item ids (`weapon_equip` sanitizes an id and unshifts it, see
 * `GameplayCommands`). So a bag holding two copies of the same blade cannot be
 * resolved by id alone, and the equipped flag is what disambiguates.
 *
 * Prefers the equipped copy and FALLS BACK to the first matching copy rather
 * than refusing. The fallback is deliberate: `equipment[0]` can name a weapon the
 * grid has since dropped, and a reward that silently vanished because of a
 * bookkeeping mismatch is strictly worse than one applied to the wrong duplicate
 * of the same item — which is the same damage value either way.
 */
export function findHeldWeaponInstance(
  inventory: GridInventory,
  heldWeaponId: string,
): GridItem | null {
  const matches = inventory.items.filter((item) => item.itemId === heldWeaponId);
  if (matches.length === 0) return null;
  return matches.find((item) => item.equipped) ?? matches[0];
}

/**
 * Decide what a step reward should write. Pure — nothing is mutated.
 *
 * Returns the full replacement metadata bag on success so the caller can hand it
 * straight to `InventoryManager.setInstanceMetadata` without re-reading the item
 * and risking a merge that does not happen.
 */
export function planPlusTierStepGrant(
  inventory: GridInventory | null,
  heldWeaponId: string | null,
  steps: number,
): PlusTierStepGrantPlan {
  const refuse = (
    refusal: PlusTierStepRefusal,
    previousLevel = 0,
  ): PlusTierStepGrantPlan => ({
    ok: false,
    instanceId: null,
    previousLevel,
    nextLevel: null,
    metadata: null,
    refusal,
  });

  if (!inventory) return refuse('no-held-weapon');
  if (!heldWeaponId) return refuse('no-held-weapon');

  // The weapon is resolved and its level read BEFORE the steps are validated, so
  // that an `invalid-steps` refusal can still report the level the weapon is
  // actually at. `previousLevel` means "the level it was at, refusal or not" —
  // the same contract the client's planner documents — and the default of 0 in
  // `refuse` is only honest when there is no weapon to report.
  //
  // The refusal PRECEDENCE is unchanged: a bad step count is still reported ahead
  // of a missing weapon, because `invalid-steps` is a caller bug and reads as one
  // in the log while `weapon-not-in-grid` is bookkeeping drift.
  const held = findHeldWeaponInstance(inventory, heldWeaponId);
  const previousLevel = held === null ? 0 : readEnhancementLevel(held.metadata);

  if (!Number.isFinite(steps) || steps <= 0 || Math.floor(steps) <= 0) {
    return refuse('invalid-steps', previousLevel);
  }

  if (!held) return refuse('weapon-not-in-grid');

  const nextLevel = computePlusTierStepTarget(previousLevel, steps);
  if (nextLevel === null) return refuse('already-maxed', previousLevel);

  return {
    ok: true,
    instanceId: held.instanceId,
    previousLevel,
    nextLevel,
    metadata: { ...(held.metadata ?? {}), enhancementLevel: nextLevel },
    refusal: null,
  };
}