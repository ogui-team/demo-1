/**
 * QuestWeaponSteps — the RULE behind a quest's weapon-step reward, client side.
 *
 * THE COUNTERPART OF `server/src/gameplay/PlusTierSteps.ts`
 * -------------------------------------------------------
 * The quest runtime is shared (`packages/shared-contracts`), so both sides run the
 * same rules — but the REWARD lands on a weapon, and the weapon is owned by two
 * different stores on each side: the client's grid + `WeaponSystem`, the server's
 * grid + `ServerInventoryWriter`. So the step grant exists twice, and the two
 * copies have to agree or a player sees their weapon move in singleplayer and not
 * in multiplayer.
 *
 * The duplication is deliberate and the guard against it is
 * `test/server/QuestWeaponPlusSteps.test.ts`, which runs both planners over the
 * same matrix and fails when they diverge — the same arrangement
 * `FrontierSmithRoll`'s plus bands use. Sharing the function instead was
 * considered and rejected: it would put the reward ceiling behind a module the
 * client ships its own build of.
 *
 * WHY THE DECISION IS EXTRACTED AT ALL
 * ------------------------------------
 * It used to live inline in `AureliaFrontierRuntimeDirector.grantQuestWeaponSteps`,
 * a method on a 4,000-line class whose construction needs a scene, a DOM and a
 * live world. That makes the rule untestable in CI — and an untestable rule in a
 * codebase that fails silently is indistinguishable from a working one. The
 * director still owns the two WRITES (grid metadata and the weapon system); this
 * file owns only the decision about what to write.
 */

import { MAX_ENHANCEMENT_LEVEL } from '../combat/WeaponStatCalculator';
import {
  createFrontierItemMetadata,
  EMPTY_LOOT_AFFIX_SET,
  readFrontierItemMetadata,
  type FrontierItemMetadata,
} from './FrontierLootContract';

/**
 * Why the step did not apply.
 *
 * `no-metadata` is absent on purpose: a plain item with no metadata is not a
 * refusal, it is the common case. `readFrontierItemMetadata` returns null for a
 * partial or version-mismatched bag, and the director synthesises a clean +0
 * item from it rather than refusing to pay out — a legacy save must not be
 * permanently unable to reward.
 */
export type QuestWeaponStepRefusal = 'invalid-steps' | 'already-maxed';

export interface QuestWeaponStepPlan {
  readonly ok: boolean;
  /** Always the level the weapon was actually at, refusal or not. */
  readonly previousLevel: number;
  /** `null` on every refusal. A caller must not write anything then. */
  readonly nextLevel: number | null;
  /**
   * The FULL replacement metadata, never a partial bag.
   *
   * `AureliaInventoryGridLike.setItemMetadata` replaces rather than merges, so a
   * partial write would silently strip the affixes and the corruption flag off an
   * item the player had already earned — an item that looks upgraded and is worth
   * less at the same time.
   */
  readonly metadata: FrontierItemMetadata | null;
  readonly refusal: QuestWeaponStepRefusal | null;
}

/**
 * Decide what a quest step should write to a held weapon. Pure — no mutation.
 *
 * @param rawMetadata The grid item's `metadata` bag, untrusted. `null`/`undefined`
 *   is a plain +0 item, not an error.
 * @param baseItemId  The item id with the `weapon_` prefix stripped. Only used to
 *   synthesise metadata for a plain item, and it is written back into the bag so a
 *   later read can tell what the item is.
 * @param steps       Whole steps. Floored, not rounded: a 1.9-step reward is a
 *   1-step reward. A non-finite or non-positive count is a caller bug and refuses.
 */
export function planQuestWeaponStep(
  rawMetadata: unknown,
  baseItemId: string,
  steps: number,
): QuestWeaponStepPlan {
  const current = readFrontierItemMetadata(rawMetadata)
    ?? createFrontierItemMetadata(baseItemId, EMPTY_LOOT_AFFIX_SET);

  // CLAMPED to the ceiling, and this is not cosmetic: `readFrontierItemMetadata`
  // accepts any finite level >= 0, so a hand-edited or migrated save claiming
  // `+99` reads back as 99. Without the clamp a +1 reward would compute as
  // `min(12, 100) === 12`, which is not the stored 99, so the grant would SUCCEED
  // and quietly rewrite the item down to +12 — while the server, whose
  // `readEnhancementLevel` clamps before comparing, refuses the same reward as
  // already-maxed. Same quest, same weapon, two different answers depending on
  // which side you asked. Clamping makes both report "already maxed", which is
  // what the player is actually looking at.
  const previousLevel = Math.min(MAX_ENHANCEMENT_LEVEL, Math.max(0, current.enhancementLevel));

  if (!Number.isFinite(steps) || steps <= 0) {
    return {
      ok: false,
      previousLevel,
      nextLevel: null,
      metadata: null,
      refusal: 'invalid-steps',
    };
  }

  const whole = Math.floor(steps);
  // A reward of 0.9 steps is a reward of nothing. Reporting it as granted would
  // mark the quest paid while the weapon never moved, which is the one outcome
  // the player cannot distinguish from a quest whose progress was never recorded.
  if (whole <= 0) {
    return {
      ok: false,
      previousLevel,
      nextLevel: null,
      metadata: null,
      refusal: 'invalid-steps',
    };
  }

  const nextLevel = Math.min(MAX_ENHANCEMENT_LEVEL, Math.max(0, previousLevel) + whole);
  if (nextLevel === previousLevel) {
    return {
      ok: false,
      previousLevel,
      nextLevel: null,
      metadata: null,
      refusal: 'already-maxed',
    };
  }

  return {
    ok: true,
    previousLevel,
    nextLevel,
    metadata: { ...current, enhancementLevel: nextLevel },
    refusal: null,
  };
}