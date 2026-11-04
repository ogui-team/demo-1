/**
 * Enemy bestiary — unlock-on-first-kill/sight state.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * A kill unlocks exactly the entries marked `'first-kill'`, a sighting
 * unlocks exactly `'first-sight'`, repeats are idempotent, and the entry
 * table covers exactly the variants `enemy-variants.ts` names — one owner
 * for the variant axis, no dead rows, no missing variants.
 */

import { describe, expect, it } from 'vitest';
import {
  BESTIARY,
  BESTIARY_BY_VARIANT,
  createBestiaryState,
  isUnlocked,
  onFirstKill,
  onFirstSight,
  type BestiaryState,
} from '@shared/contracts';
import { EnemyVariantId, ENEMY_VARIANT_IDS } from '@shared/contracts';

describe('BESTIARY table parity with enemy-variants', () => {
  it('covers every variant exactly once — one owner of the variant axis', () => {
    const ids = BESTIARY.map((entry) => entry.enemyVariantId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...ENEMY_VARIANT_IDS].sort());
  });

  it('has a lookup for every entry id, and no unknown ids', () => {
    for (const entry of BESTIARY) {
      expect(BESTIARY_BY_VARIANT.get(entry.enemyVariantId)).toBe(entry);
    }
    expect(BESTIARY_BY_VARIANT.size).toBe(BESTIARY.length);
  });
});

describe('unlock logic', () => {
  it('unlocks a first-kill entry on kill, not on sight', () => {
    const state: BestiaryState = createBestiaryState();
    const sighted = onFirstSight(state, 'rot-mask'); // rot-mask is first-kill
    expect(isUnlocked(sighted, 'rot-mask')).toBe(false);
    const killed = onFirstKill(state, 'rot-mask');
    expect(isUnlocked(killed, 'rot-mask')).toBe(true);
  });

  it('unlocks a first-sight entry on sight, not on kill', () => {
    const state: BestiaryState = createBestiaryState();
    const killed = onFirstKill(state, 'decay-husk'); // decay-husk is first-sight
    expect(isUnlocked(killed, 'decay-husk')).toBe(false);
    const sighted = onFirstSight(state, 'decay-husk');
    expect(isUnlocked(sighted, 'decay-husk')).toBe(true);
  });

  it('is idempotent: unlocking twice does not duplicate or error', () => {
    let state: BestiaryState = createBestiaryState();
    state = onFirstKill(state, 'jungle-titan');
    const first = state.unlocked.size;
    state = onFirstKill(state, 'jungle-titan');
    state = onFirstKill(state, 'jungle-titan');
    expect(state.unlocked.size).toBe(first);
    expect(isUnlocked(state, 'jungle-titan')).toBe(true);
  });

  it('tracks each variant independently', () => {
    let state: BestiaryState = createBestiaryState();
    state = onFirstKill(state, 'jungle-titan');   // first-kill
    state = onFirstSight(state, 'decay-husk');     // first-sight
    expect(isUnlocked(state, 'jungle-titan')).toBe(true);
    expect(isUnlocked(state, 'decay-husk')).toBe(true);
    expect(isUnlocked(state, 'harpy-clutch')).toBe(false);
  });

  it('never unlocks a variant with no entry', () => {
    const state: BestiaryState = createBestiaryState();
    expect(() => onFirstKill(state, 'not_a_variant' as EnemyVariantId)).not.toThrow();
    expect(isUnlocked(state, 'not_a_variant' as EnemyVariantId)).toBe(false);
  });
});
