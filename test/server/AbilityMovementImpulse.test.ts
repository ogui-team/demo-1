/**
 * The dash impulse the client predicts and the server applies are ONE number.
 *
 * THE BUG
 * -------
 * The shield dash's horizontal impulse was 10 on the client
 * (`AbilitySystem.SHIELD_DASH_HORIZONTAL_IMPULSE`) and 25 on the server
 * (`playerValidationRuntime.buildAbilityMovementIntent`). Two literals, two
 * languages, no test pinning either, and no visible symptom in a bug report:
 * a multiplayer dash moved the player 2.5× further than the local prediction,
 * so every reconciliation after a dash yanked the camera forward. A dash is the
 * ability a player uses to get OUT of something, which makes it the worst place
 * for the prediction to be wrong.
 *
 * The evasive roll was worse in a quieter way: the client had an impulse for it
 * and the server's builder had no case at all, so in multiplayer the client
 * suppressed its own intent (correctly — the server's answer wins) and then
 * waited for an answer that never came. The roll did not move the player.
 *
 * The numbers now live in shared-contracts. This file pins that both runtimes
 * read them and that they agree, because the numbers drifting apart again is
 * exactly the failure that costs nothing until it costs rubber-banding.
 */
import { describe, expect, it } from 'vitest';
import {
  ABILITY_MOVEMENT_IMPULSES,
  getAbilityMovementImpulse,
} from '../../packages/shared-contracts/src/gameplay/ability-movement';
import { buildAbilityMovementIntent } from '../../server/src/session/playerValidationRuntime';

const player = {
  rotation: { x: 0, y: 0, z: 0 },
  position: { x: 0, y: 0, z: 0 },
} as never;

describe('ability movement impulses are one shared table', () => {
  it('carries an impulse for every ability that moves the caster', () => {
    expect(ABILITY_MOVEMENT_IMPULSES.ability_shield_dash).toBeGreaterThan(0);
    expect(ABILITY_MOVEMENT_IMPULSES.ability_evasive_roll).toBeGreaterThan(0);
    // A roll is a disengage, not a gap-closer: weaker than the dash by design,
    // so the two cannot be swapped without the test noticing.
    expect(ABILITY_MOVEMENT_IMPULSES.ability_evasive_roll).toBeLessThan(ABILITY_MOVEMENT_IMPULSES.ability_shield_dash);
  });

  it('returns 0 for an ability that does not move the caster', () => {
    // Not a fallback default like the old `10`: 0 is what the client's
    // `buildMovementIntent` reads as "no intent at all".
    expect(getAbilityMovementImpulse('ability_fireball')).toBe(0);
    expect(getAbilityMovementImpulse('ability_does_not_exist')).toBe(0);
  });

  it('has the server build its dash intent from the shared number', () => {
    const intent = buildAbilityMovementIntent(
      player,
      'ability_shield_dash',
      { direction: { x: 0, y: 0, z: 1 } },
    );

    expect(intent).toBeDefined();
    expect(intent!.horizontalImpulse).toBe(getAbilityMovementImpulse('ability_shield_dash'));
    // Forward, not sideways: the dash commits to where the player is looking.
    expect(intent!.direction.z).toBeGreaterThan(0);
    expect(intent!.direction.x).toBe(0);
  });

  it('gives the roll a server intent, BACKWARD', () => {
    // This is the half that did not exist. The roll's direction is the negation
    // of the look direction — rolling away from what you are aiming at — and it
    // matches the client's own negation, so the prediction and the applied
    // movement are the same motion.
    const intent = buildAbilityMovementIntent(
      player,
      'ability_evasive_roll',
      { direction: { x: 0, y: 0, z: 1 } },
    );

    expect(intent).toBeDefined();
    expect(intent!.horizontalImpulse).toBe(getAbilityMovementImpulse('ability_evasive_roll'));
    expect(intent!.direction.z).toBeLessThan(0);
  });

  it('builds no intent for an ability without one', () => {
    expect(buildAbilityMovementIntent(player, 'ability_fireball', { direction: { x: 0, y: 0, z: 1 } })).toBeUndefined();
    expect(buildAbilityMovementIntent(player, 'ability_does_not_exist', { direction: { x: 0, y: 0, z: 1 } })).toBeUndefined();
  });

  it('keeps no private dash literal in the client ability system', () => {
    // A source scan, in the spirit of `AureliaInstancedProps.cullBudget.test.ts`
    // pinning `cullMaxDistance`: the number cannot be observed from outside the
    // class (it is a private constant), so the guard is that the DECLARATION is
    // gone and the shared helper is used instead.
    //
    // Anchored on `const`, deliberately: the class now carries a comment naming
    // the old literal so the next reader knows what it was, and a scan that
    // matched the name would satisfy itself on that comment — a guard that
    // passes on the prose describing the thing it is meant to catch.
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const source = fs.readFileSync(
      path.resolve(__dirname, '../../client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts'),
      'utf-8',
    );

    expect(/const\s+SHIELD_DASH_HORIZONTAL_IMPULSE|const\s+EVASIVE_ROLL_HORIZONTAL_IMPULSE/.test(source)).toBe(false);
    expect(/getAbilityMovementImpulse/.test(source)).toBe(true);
  });
});
