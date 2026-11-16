/**
 * PhysicalDamage — CDDA-style physical damage typing and armour absorption.
 *
 * WHY THIS EXISTS
 * ---------------
 * `HealthSystem.DamageType` is a DELIVERY channel ('bullet' | 'melee' | 'fire' …),
 * not a physical damage class. A bullet and a sword both arrived as one number
 * through one armour fraction, so a plate that stops a stab also stopped a hammer
 * blow at the same rate, and nothing downstream could tell a graze from a
 * penetrating hit. This module is the missing axis: BLUNT / PIERCE / SLASH, each
 * with its own armour interaction.
 *
 * THE MODEL (Cataclysm: Dark Days Ahead, reduced to what the engine needs)
 * -----------------------------------------------------------------------
 *   per type:  afterFlat  = max(0, raw - flat[type])
 *              final     = afterFlat * (1 - clamp01(percent[type]))
 *
 * Flat absorption is applied FIRST and is absolute: 3 points of blunt armour
 * removes 3 points of a hammer blow whether the blow is 5 or 500. Percent
 * absorption is applied second and is relative: 50% slash armour halves whatever
 * survived the flat step. The order matters — the reverse order lets a large
 * flat value erase a percentage the designer tuned.
 *
 * PURE, DETERMINISTIC, NO DOM. A split is a plain record so it can cross the
 * network without a class instance, and a profile is the same. Nothing here
 * rolls, reads a clock, or knows what an entity is.
 *
 * Layer rule: 1-kernel. `HealthSystem` and `DamageCalculator` both consume it;
 * neither owns a second copy of the formula.
 */

/** The three physical damage classes. Deliberately not a superset of `DamageType`. */
export type PhysicalDamageType = 'blunt' | 'pierce' | 'slash';

export const PHYSICAL_DAMAGE_TYPES: ReadonlyArray<PhysicalDamageType> = ['blunt', 'pierce', 'slash'];

import type { PhysicalDamageSplit } from '@shared/contracts';

export type { PhysicalDamageSplit } from '@shared/contracts';

/**
 * A target's physical protection.
 *
 * `flat` and `percent` are both REQUIRED, per type, rather than partial records:
 * a missing key read as `undefined` would make "no armour" and "armour the caller
 * forgot to fill in" the same value, which is the black-hole shape in data form.
 */
export interface PhysicalArmorProfile {
  readonly flat: Record<PhysicalDamageType, number>;
  /** 0..1 per type. 1 is immunity — clamped, so a typo cannot make it 12. */
  readonly percent: Record<PhysicalDamageType, number>;
}

export interface PhysicalDamageTypeResult {
  readonly raw: number;
  readonly flatAbsorbed: number;
  readonly percentAbsorbed: number;
  readonly final: number;
}

export interface PhysicalDamageResult {
  readonly perType: Record<PhysicalDamageType, PhysicalDamageTypeResult>;
  readonly raw: number;
  readonly absorbed: number;
  readonly final: number;
}

/** No protection at all. The identity for the resolver. */
export function emptyPhysicalArmor(): PhysicalArmorProfile {
  return {
    flat: { blunt: 0, pierce: 0, slash: 0 },
    percent: { blunt: 0, pierce: 0, slash: 0 },
  };
}

/** An all-zero packet. */
export function emptyPhysicalSplit(): PhysicalDamageSplit {
  return { blunt: 0, pierce: 0, slash: 0 };
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Resolve one physical packet against one armour profile.
 *
 * Negative inputs are clamped to zero rather than trusted: damage numbers arrive
 * from weapons, buffs and the network, and a negative "damage" would otherwise
 * become healing through this function.
 */
export function resolvePhysicalDamage(
  split: PhysicalDamageSplit,
  armor: PhysicalArmorProfile,
): PhysicalDamageResult {
  const perType = {} as Record<PhysicalDamageType, PhysicalDamageTypeResult>;
  let rawTotal = 0;
  let absorbedTotal = 0;
  let finalTotal = 0;

  for (const type of PHYSICAL_DAMAGE_TYPES) {
    const raw = nonNegative(split[type]);
    const flat = nonNegative(armor.flat[type]);
    const percent = clamp01(armor.percent[type]);

    const flatAbsorbed = Math.min(raw, flat);
    const afterFlat = raw - flatAbsorbed;
    const percentAbsorbed = afterFlat * percent;
    const final = afterFlat - percentAbsorbed;

    perType[type] = { raw, flatAbsorbed, percentAbsorbed, final };
    rawTotal += raw;
    absorbedTotal += flatAbsorbed + percentAbsorbed;
    finalTotal += final;
  }

  return {
    perType,
    raw: rawTotal,
    absorbed: absorbedTotal,
    final: finalTotal,
  };
}

/** Total of a split, before mitigation. */
export function physicalTotal(split: PhysicalDamageSplit): number {
  return nonNegative(split.blunt) + nonNegative(split.pierce) + nonNegative(split.slash);
}

/** Scale every component of a split. Used for range falloff and zone multipliers. */
export function scalePhysicalSplit(split: PhysicalDamageSplit, scale: number): PhysicalDamageSplit {
  const factor = Number.isFinite(scale) ? Math.max(0, scale) : 0;
  return {
    blunt: nonNegative(split.blunt) * factor,
    pierce: nonNegative(split.pierce) * factor,
    slash: nonNegative(split.slash) * factor,
  };
}