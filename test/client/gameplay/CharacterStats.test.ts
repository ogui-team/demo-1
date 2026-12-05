/**
 * The character-sheet derivations — attack rating, stamina pool, the pool's
 * sprint gate.
 *
 * WHAT THIS GUARDS
 * ----------------
 * These numbers feed the character stats screen AND the sprint gate on the
 * movement intent. The two load-bearing properties:
 *
 * 1. ONE FORMULA. The panel and the movement path import the same module; a
 *    screen showing a different stamina cap than the drain obeys is the
 *    duplicated-mapping bug with a bar instead of a mesh body. Nothing here
 *    may grow a second derivation somewhere else.
 * 2. NO STANDING DRAIN AND NO ZERO-FLAP. A key held while walking into a wall
 *    must not cost anything, and an empty pool must not flap the sprint gate
 *    open/shut across the 0 boundary every other frame (the same
 *    clamp-oscillation the adaptive-quality loop died of — the resume floor
 *    exists for it).
 *
 * MUTATION-CHECKED: deleting the `moving` condition fails the standing test;
 * deleting SPRINT_STAMINA_RESUME_FLOOR (blocking only at 0, unblocking above 0)
 * fails the no-flap test; deleting the vitality scaling fails the resize test.
 */

import { describe, expect, it } from 'vitest';
import {
  ATTACK_RATING_BASE,
  ATTACK_RATING_PER_DEXTERITY,
  SPRINT_STAMINA_DRAIN_PER_SEC,
  SPRINT_STAMINA_REGEN_PER_SEC,
  SPRINT_STAMINA_RESUME_FLOOR,
  STAMINA_BASE,
  STAMINA_PER_VITALITY,
  StaminaRuntime,
  attackRatingToHitChance,
  deriveAttackRating,
  deriveMaxStamina,
  readWeaponAccuracy,
  weaponDamageLine,
} from '../../../client/src/2-systems/gameplay/systems/progression/CharacterStats';

describe('deriveAttackRating', () => {
  it('the weapon-agnostic base plus five per dex point, rounded', () => {
    expect(deriveAttackRating(0, null)).toBe(ATTACK_RATING_BASE);
    expect(deriveAttackRating(10, null)).toBe(ATTACK_RATING_BASE + 10 * ATTACK_RATING_PER_DEXTERITY);
    // Degenerate dex (NaN, negative) degrades to zero, never to NaN itself.
    expect(deriveAttackRating(Number.NaN, null)).toBe(ATTACK_RATING_BASE);
    expect(deriveAttackRating(-3, null)).toBe(ATTACK_RATING_BASE);
  });

  it('a weapon-authored accuracy replaces the base, a garbage one does not', () => {
    expect(deriveAttackRating(10, 80)).toBe(80 + 10 * ATTACK_RATING_PER_DEXTERITY);
    expect(deriveAttackRating(10, Number.NaN)).toBe(ATTACK_RATING_BASE + 10 * ATTACK_RATING_PER_DEXTERITY);
    expect(deriveAttackRating(10, 0)).toBe(ATTACK_RATING_BASE + 10 * ATTACK_RATING_PER_DEXTERITY);
  });

  it('readWeaponAccuracy probes defensively — today’s table has no accuracy at all', () => {
    expect(readWeaponAccuracy(null)).toBeNull();
    expect(readWeaponAccuracy({ damage: 52 })).toBeNull();
    expect(readWeaponAccuracy({ damage: 52, accuracy: 77 })).toBe(77);
    expect(readWeaponAccuracy({ accuracy: Number.NaN })).toBeNull();
    expect(readWeaponAccuracy('shortsword')).toBeNull();
  });

  it('the to-hit curve saturates, is monotone, and never promises certainty', () => {
    expect(attackRatingToHitChance(0)).toBe(0);
    expect(attackRatingToHitChance(50)).toBeLessThan(attackRatingToHitChance(100));
    expect(attackRatingToHitChance(100)).toBeCloseTo(2 / 3, 1);
    expect(attackRatingToHitChance(1e9)).toBeLessThanOrEqual(0.95);
    expect(attackRatingToHitChance(Number.NaN)).toBe(0);
  });
});

describe('deriveMaxStamina', () => {
  it('the base pool plus four per vitality point', () => {
    expect(deriveMaxStamina(0)).toBe(STAMINA_BASE);
    expect(deriveMaxStamina(10)).toBe(STAMINA_BASE + 10 * STAMINA_PER_VITALITY);
    expect(deriveMaxStamina(Number.NaN)).toBe(STAMINA_BASE);
    expect(deriveMaxStamina(Number.POSITIVE_INFINITY)).toBe(STAMINA_BASE);
  });
});

describe('StaminaRuntime', () => {
  /** A full 60-point pool (10 vitality) for comfortable arithmetic. */
  function runtime(): StaminaRuntime {
    const rt = new StaminaRuntime(10);
    expect(rt.max).toBe(60);
    expect(rt.current).toBe(60);
    return rt;
  }

  it('drains only while sprinting AND moving', () => {
    const rt = runtime();
    rt.update(1, { sprint: true, moving: true });
    expect(rt.current).toBeCloseTo(60 - SPRINT_STAMINA_DRAIN_PER_SEC);

    // Key held, body stopped: no cost. This is the wall walk — the intent asks
    // for sprint, the pool must not answer it.
    const standing = runtime();
    standing.update(5, { sprint: true, moving: false });
    expect(standing.current).toBe(60);

    // And regen happens when NOT sprinting, replacing what the sprint took —
    // clamped at the cap, so an almost-full pool reacts to one second of idle
    // with "full", not an overshoot.
    const idling = runtime();
    idling.update(1, { sprint: true, moving: true });
    idling.update(1, { sprint: false, moving: true });
    expect(idling.current).toBeCloseTo(60);
  });

  it('blocks at empty and only resumes past the floor — no zero-boundary flap', () => {
    const rt = runtime();
    // Run the pool to exactly empty.
    rt.update(60 / SPRINT_STAMINA_DRAIN_PER_SEC, { sprint: true, moving: true });
    expect(rt.current).toBe(0);
    expect(rt.isSprintBlocked()).toBe(true);

    // The resume floor is what turns "empty" into a hysteresis, not a flap.
    // Below the floor the gate stays closed even though the pool is > 0; a
    // mutation that unblocks at any positive value fails here, and the gate
    // would flip on/off once per regen point.
    const stepsTillFloor = SPRINT_STAMINA_RESUME_FLOOR / SPRINT_STAMINA_REGEN_PER_SEC;
    rt.update(stepsTillFloor - 0.01, { sprint: false, moving: false });
    expect(rt.isSprintBlocked()).toBe(true);
    expect(rt.current).toBeGreaterThan(0);
    rt.update(0.01, { sprint: false, moving: false });
    expect(rt.isSprintBlocked()).toBe(false);
  });

  it('a blocked sprint attempt re-blocks even when the key is held', () => {
    const rt = runtime();
    rt.update(60 / SPRINT_STAMINA_DRAIN_PER_SEC, { sprint: true, moving: true });
    expect(rt.isSprintBlocked()).toBe(true);
    //Regen alone recovers; a held key does not, because a held key IS the
    // sprint the pool just vetoed.
    rt.update(0.2, { sprint: true, moving: true });
    expect(rt.isSprintBlocked()).toBe(true);
  });

  it('ignores degenerate ticks — no dt, no backwards time', () => {
    const rt = runtime();
    rt.update(0, { sprint: true, moving: true });
    rt.update(-1, { sprint: true, moving: true });
    rt.update(Number.NaN, { sprint: true, moving: true });
    expect(rt.current).toBe(60);
  });

  it('setVitality RESCALES the current pool — it neither teleports full nor clips to zero', () => {
    const rt = new StaminaRuntime(10); // max 60
    rt.update(5, { sprint: true, moving: true }); // 60 → 30
    expect(rt.current).toBeCloseTo(30);
    // Spend vitality down: the new cap is 40 (20 + 4·5); half the ratio is
    // kept (30/60 → 0.5 → 20), NOT clamped to 40 nor drained to 0.
    rt.setVitality(5);
    expect(rt.max).toBe(40);
    expect(rt.current).toBeCloseTo(20);
    // Spend vitality up: the new cap is 80; same half-full ratio.
    rt.setVitality(15);
    expect(rt.max).toBe(80);
    expect(rt.current).toBeCloseTo(40);
    // A blocked gate clears itself when the resize carries it past the floor.
    const emptied = new StaminaRuntime(10);
    emptied.update(60 / SPRINT_STAMINA_DRAIN_PER_SEC, { sprint: true, moving: true });
    expect(emptied.isSprintBlocked()).toBe(true);
    emptied.setVitality(30); // max 140, current scales 0/60 → 0? ratio kept
    expect(emptied.current).toBe(0);
    // Zero is still zero; the floor path is the regen path, so this stays blocked.
    expect(emptied.isSprintBlocked()).toBe(true);
  });
});

describe('weaponDamageLine', () => {
  it('scales the authored damage by the sheet multiplier and names the weapon', () => {
    const line = weaponDamageLine({ damage: 52, label: 'Shortsword' }, 1.35);
    expect(line).toEqual({ label: 'Shortsword', damage: 70.2 });
    expect(weaponDamageLine({ damage: 14 }, 1.0)).toEqual({ label: 'Unarmed', damage: 14 });
  });

  it('refuses nothing-weapons and garbage multipliers, like every other sheet row', () => {
    expect(weaponDamageLine(null, 2)).toBeNull();
    expect(weaponDamageLine({ damage: 0 }, 2)).toBeNull();
    expect(weaponDamageLine({ damage: Number.NaN }, 2)).toBeNull();
    expect(weaponDamageLine({ damage: 10 }, Number.NaN)?.damage).toBe(10);
    expect(weaponDamageLine({ damage: 10 }, 0)?.damage).toBe(10);
  });
});
