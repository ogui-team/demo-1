/**
 * Ability MOVEMENT IMPULSES — the numbers the client predicts and the server
 * applies for a movement ability.
 *
 * WHY THIS TABLE IS SHARED AND THE ABILITY TABLES ARE NOT
 * ------------------------------------------------------
 * `AbilityRules.ts` duplicates the client's ability numbers rather than
 * importing them, and that is correct: cooldown, mana cost and delivery geometry
 * are VALIDATION inputs, and a client that could ship a different version of a
 * validation table could ship a different version of the rules. Those are
 * duplicated deliberately.
 *
 * An impulse is the opposite case, and it was duplicating the wrong way. The
 * shield dash's horizontal impulse was 10 on the client and 25 on the server —
 * two literals, two languages, no test pinning either. The consequence was not
 * an exploit, it was a prediction error: the client predicted a 10-impulse dash
 * while offline, then the server applied a 25-impulse dash online and the
 * reconciliation moved the player 2.5× further than predicted on every single
 * dash. That reads as the game yanking you forward, which is the single worst
 * place for a mismatch because a dash is the ability a player uses to get out of
 * something.
 *
 * So the number lives here, where both runtimes can read the same one, and the
 * DRIFT is what gets tested rather than the value. The value itself is a
 * gameplay decision, documented below at the one place it is stated.
 *
 * 25 m/s, and 7.5 m/s for the roll. Both are what the server has been applying
 * since these abilities shipped; the client's 10 was the offline-only
 * prediction that nobody could see was half the real thing.
 */

/**
 * Horizontal impulse in metres per second, keyed by ability id.
 *
 * A plain object rather than a typed record per ability: the lookup is by the
 * ability id the wire already carries, and an ability that is not in this table
 * simply has no movement intent — which is what the `default: return undefined`
 * branches on both sides already do.
 */
export const ABILITY_MOVEMENT_IMPULSES: Readonly<Record<string, number>> = {
  /** Shield dash: a forward commitment, in the direction the player faces. */
  ability_shield_dash: 25,
  /**
   * Evasive roll: a BACKWARD dodge, applied to the negated planar direction.
   * Weaker than the dash because it is a disengage and not a gap-closer.
   *
   * This one had no server case at all, so in multiplayer a roll predicted
   * locally and then never happened — the movement-intent sink is suppressed in
   * a live session precisely so the server's answer wins, and there was no
   * answer to wait for.
   */
  ability_evasive_roll: 7.5,
};

/**
 * The impulse for an ability, or 0 for one that does not move the caster.
 *
 * `0` rather than `undefined` so a caller cannot forget to check, and rather than
 * a `default: 10`-style fallback, which is how the two numbers drifted apart in
 * the first place.
 */
export function getAbilityMovementImpulse(abilityId: string): number {
  return ABILITY_MOVEMENT_IMPULSES[abilityId] ?? 0;
}
