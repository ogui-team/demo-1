/**
 * DamageCalculator — deterministic ARPG damage pipeline.
 *
 * Formula (all deterministic, caller-supplied values):
 *   1. raw = baseWeaponDamage * (1 + damageMultiplier)
 *   2. if crit: raw *= critMultiplier
 *   3. armorMitigation = armor / (armor + armorConstant)  [0..1]
*   3b. OR, when `physical` + `physicalArmor` are supplied, the physical packet is
*       split into blunt/pierce/slash and each class takes
*       `max(0, raw - flat) * (1 - percent)` (see `PhysicalDamage.ts`). The scalar
*       `armor` is then ignored: two authorities for one number is the bug, not a
*       fallback.
 *   4. afterArmor = raw * (1 - armorMitigation)
 *   5. elementalMitigation = elementalResistance[type]  [0..1]
 *   6. finalDamage = afterArmor * (1 - elementalMitigation)
 *
 * Returns a structured HitResult with every intermediate so UI/FX can read
 * mitigatedAmount, isCrit, elementalType, etc. No Math.random, no wall-clock,
 * no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import {
  resolvePhysicalDamage,
  scalePhysicalSplit,
  physicalTotal,
  type PhysicalArmorProfile,
  type PhysicalDamageResult,
  type PhysicalDamageSplit,
} from './PhysicalDamage';

export type ElementalType = 'fire' | 'cold' | 'lightning' | 'poison';

export interface HitResult {
  /** Base weapon damage before any modifier. */
  readonly baseDamage: number;
  /** Damage after damageMultiplier and crit multiplier, before mitigation. */
  readonly rawDamage: number;
  /** True when this hit is a critical strike. */
  readonly isCrit: boolean;
  /** Crit multiplier applied (1 when not crit). */
  readonly critMultiplier: number;
  /** Total damage multiplier (1 + sum of damageMultiplier modifiers). */
  readonly damageMultiplier: number;
  /** Damage reduced by armor mitigation. */
  readonly mitigatedByArmor: number;
  /** Damage reduced by elemental resistance. */
  readonly mitigatedByElement: number;
  /** Per-class physical split and absorption, when the caller supplied one. */
  readonly physical?: PhysicalDamageResult;
  /** Elemental resistance applied (0..1). */
  readonly elementalResistance: number;
  /** Elemental type of the hit ('none' when no elemental damage). */
  readonly elementalType: ElementalType | 'none';
  /** Final damage delivered to the target. */
  readonly finalDamage: number;
}

export interface DamageInput {
  /** Base weapon damage. */
  readonly baseDamage: number;
  /** Sum of damage-multiplier modifiers (0 = none, 0.2 = +20%). */
  readonly damageMultiplier: number;
  /** Target armor value (flat). */
  readonly armor: number;
  /** Elemental resistance 0..1 per element (1 = full immunity). */
  readonly resistance: Record<ElementalType, number>;
  /** Elemental type of the incoming hit. */
  readonly elementalType: ElementalType | 'none';
  /** Elemental damage portion of the hit (0 = physical only). */
  readonly elementalDamage: number;
  /** Whether this hit is a critical strike. */
  readonly isCrit: boolean;
  /**
   * Physical damage split by class. When present it REPLACES `baseDamage` as the
   * physical packet (a scalar cannot describe blunt/pierce/slash), and the
   * `armor` field stops being the physical authority — `physicalArmor` is.
   */
  readonly physical?: PhysicalDamageSplit;
  /** Per-class flat + percent absorption for `physical`. */
  readonly physicalArmor?: PhysicalArmorProfile;
  /** Crit multiplier (e.g. 2.0 for double damage). Default 2. */
  readonly critMultiplier?: number;
}

export interface DamageCalculatorOptions {
  /** Armor mitigation constant: higher = armor mitigates less per point. Default 100. */
  readonly armorConstant?: number;
  /** Default crit multiplier. Default 2. */
  readonly defaultCritMultiplier?: number;
  /** Floor for final damage (min 0). Default 0. */
  readonly minDamage?: number;
}

export class DamageCalculator {
  private armorConstant: number;
  private readonly defaultCritMultiplier: number;
  private readonly minDamage: number;

  constructor(options: DamageCalculatorOptions = {}) {
    this.armorConstant = Math.max(1, options.armorConstant ?? 100);
    this.defaultCritMultiplier = Math.max(1, options.defaultCritMultiplier ?? 2);
    this.minDamage = Math.max(0, options.minDamage ?? 0);
  }

  /**
   * Compute the full damage pipeline and return a structured HitResult.
   *
   * `damageMultiplier`/`armor`/`resistance` default to 0/empty when omitted,
   * so callers that only care about base + crit can pass a minimal input.
   */
  calculate(input: DamageInput): HitResult {
    const critMult = input.critMultiplier ?? this.defaultCritMultiplier;
    const damageMult = 1 + Math.max(-1, input.damageMultiplier);
    const isCrit = input.isCrit && critMult > 1;

    // ── Physical: per-class flat + percent absorption ───────────────────────
    // The split REPLACES `baseDamage` when supplied, because a scalar cannot say
    // which class a point belongs to. The multiplier is applied to each class
    // BEFORE the profile, so a percentage is a percentage of the amplified hit.
    const split = input.physical;
    const physicalArmor = input.physicalArmor;
    const physicalResult = split && physicalArmor
      ? resolvePhysicalDamage(scalePhysicalSplit(split, damageMult * (isCrit ? critMult : 1)), physicalArmor)
      : null;

    // 1. raw before mitigation.
    const baseDamage = split ? physicalTotal(split) : input.baseDamage;
    let raw = physicalResult ? physicalResult.raw : baseDamage * damageMult;

    // 2. crit multiplier (already folded into `raw` for the split path above).
    if (!physicalResult && isCrit) raw *= critMult;

    // 3. armor mitigation: armor / (armor + constant), or the per-class profile
    //    when the caller supplied one. The profile is the authority there; the
    //    scalar `armor` is ignored rather than applied twice.
    let afterArmor: number;
    if (physicalResult) {
      afterArmor = physicalResult.final;
    } else {
      const armorMitigation = input.armor / (input.armor + this.armorConstant);
      afterArmor = raw * (1 - armorMitigation);
    }
    const mitigatedByArmor = Math.max(0, raw - afterArmor);

    // 4. elemental resistance applies only to the elemental portion.
    const elementalResistance =
      input.elementalType !== 'none' ? (input.resistance[input.elementalType] ?? 0) : 0;
    const elementalMitigated = input.elementalDamage * elementalResistance;
    const physicalMitigated = Math.max(0, afterArmor - input.elementalDamage);
    const final = physicalMitigated + Math.max(0, input.elementalDamage - elementalMitigated);

    return {
      baseDamage,
      rawDamage: raw,
      isCrit,
      critMultiplier: isCrit ? critMult : 1,
      damageMultiplier: damageMult,
      mitigatedByArmor,
      mitigatedByElement: elementalMitigated,
      elementalResistance,
      elementalType: input.elementalType,
      physical: physicalResult ?? undefined,
      finalDamage: Math.max(this.minDamage, final),
    };
  }

  /** Armor mitigation percentage for a given armor value (0..1). */
  armorMitigation(armor: number): number {
    return Math.max(0, armor / (armor + this.armorConstant));
  }

  /** Set a new armor constant (recalibrates all future mitigation). */
  setArmorConstant(value: number): void {
    this.armorConstant = Math.max(1, value);
  }
}
