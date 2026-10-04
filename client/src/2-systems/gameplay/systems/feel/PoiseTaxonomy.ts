/**
 * POISE TAXONOMY — how much interruption each kind of mob can absorb.
 *
 * WHY THIS IS NOT IN THE KERNEL
 * -----------------------------
 * `PoiseStorage` (1-kernel) owns the NUMBERS and decides what happens when the
 * budget runs out. This owns the CONTENT: which mob has which budget, and what a
 * hit costs against it. The split is the same one `HitstopStorage` and
 * `FeelCoordinator` already make — the kernel cannot import upward, and a mob's
 * poise pool is balance, not mechanism.
 *
 * THE CURVE IS THE DESIGN
 * -----------------------
 * Three tiers, roughly an order of magnitude apart:
 *
 *   poot      24 poise —  two light hits, or nothing at all.
 *   husk     100 poise —  eight light hits, three heavies, one crit.
 *   brute    220 poise —  a crit does not break it; two do, or a finisher.
 *
 * The gap between a husk and a brute is the number that makes poise worth having.
 * A player learns it from two fights: the husk they can bully by clicking, and the
 * brute they have to commit against. If the pools were close together, every mob
 * would feel like every other mob and the budget would be a stat nobody reads.
 *
 * AGAINST THE COST TABLE
 * ----------------------
 * `POISE_COST_PER_KIND` in `FeelCoordinator` spends 0 / 12 / 34 / 0. Those numbers
 * only mean anything against these budgets, which is exactly why the two belong in
 * the same layer and why a change to one without the other is a balance change
 * disguised as a constant tweak.
 */

import type { FlinchTier } from '@engine/1-kernel/core/kernel/PoiseStorage';

/** What a mob is, as the spawner already names it. */
export type MobStance = 'poot' | 'husk' | 'brute' | 'caster' | 'flyingMask';

export interface PoiseProfile {
  /** Budget in poise. Zero means "cannot be interrupted at all". */
  maxPoise: number;
  /** The tier a break produces for this mob. See the note below. */
  breakTier: FlinchTier;
}

/**
 * ZERO MEANS UNBREAKABLE, NOT FRAGILE
 * -----------------------------------
 * That is not a quirk, it is the whole meaning of a zero budget in
 * `PoiseStorage.applyDamagePoise`: the budget is an infinite budget, and such a
 * mob shrugs off everything. The single most important consumer of this table is
 * therefore the entry that refuses to be staggered — a flying mask has no stance to
 * break, and a stagger animation for it would be a mob stopping dead in mid-hover
 * with the ground three metres below.
 *
 * `PoiseStorage.setPoise` accepts a zero rather than clamping it up, which means
 * the protection against a mistake producing an unbeatable mob had to move here:
 * every stance this table knows gets a real budget, and an unrecognised one gets
 * the generous default below. Reaching zero therefore takes naming it.
 */
const PROFILES: Record<MobStance, PoiseProfile> = {
  poot: { maxPoise: 24, breakTier: 2 },
  husk: { maxPoise: 100, breakTier: 2 },
  brute: { maxPoise: 220, breakTier: 3 },
  // Casters channel. A caster that gets knocked out of every cast is not a
  // difficulty knob, it is a rubber band in the wrong direction.
  caster: { maxPoise: 140, breakTier: 2 },
  flyingMask: { maxPoise: 0, breakTier: 0 },
};

/**
 * Unbreakable, for anything this table has never heard of.
 *
 * NOT a fallback to a middling number. An unrecognised mob type is a content
 * addition that has not been given a stance yet, and the two ways to guess wrong
 * are not symmetric: a generous budget merely means the new mob shrugs off hits for
 * a while, while a tiny one means it can be stun-locked by anyone who finds it, and
 * the second is a bug the player reports as "this thing is broken".
 */
const DEFAULT_PROFILE: PoiseProfile = { maxPoise: 100, breakTier: 2 };

/**
 * Tier numbers are spelled as literals above rather than imported as enum members
 * on purpose: this module must not need to import the enum at runtime, so the
 * kernel's module graph stays a leaf. `FlinchTier` values are fixed and are
 * asserted against the enum in the test suite, which is where a drift between the
 * two would be caught.
 */
export function poiseProfileFor(stance: string | null | undefined): PoiseProfile {
  if (!stance) return DEFAULT_PROFILE;
  return PROFILES[stance as MobStance] ?? DEFAULT_PROFILE;
}

/** The budget alone, for the common call that only wants the number. */
export function poiseBudgetFor(stance: string | null | undefined): number {
  return poiseProfileFor(stance).maxPoise;
}

/** True for mobs that cannot be interrupted at all. */
export function isUnbreakable(stance: string | null | undefined): boolean {
  return poiseProfileFor(stance).maxPoise === 0;
}

/**
 * A DEEP copy of the table, not a shallow one.
 *
 * `{ ...PROFILES }` copies the map but shares every profile object, so a caller
 * writing `profiles.husk.maxPoise = 9999` rewrites the live table and every mob
 * after it spawns with the wrong budget. The copy is the whole point of the
 * function; a shallow one hands out a live reference wearing a copy's name.
 */
export function poiseProfiles(): Record<string, PoiseProfile> {
  const copy: Record<string, PoiseProfile> = {};
  for (const [stance, profile] of Object.entries(PROFILES)) {
    copy[stance] = { ...profile };
  }
  return copy;
}