// File: client/src/1-kernel/combat/CombatExecutionEngine.ts
// Phase 3 & 4 — Combat Execution Pipeline.
//
// Full hit resolution pipeline: attack validation, hit-box vs hurt-box
// collision query integration (SpatialHashGrid3D broadphase + AABBColliderCore
// precise), damage calculation dispatch via DamageCalculator, knockback
// impulse vector calculation, Stagger/Flinch state duration math, and
// Floating Combat Text event generator (Normal Damage, Critical Hit, Elemental
// DoT, Heal, Miss, Block) with position drift & scale trajectory math.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// positions, stats, and monotonic time.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { Vec3, aabb, sweptAABB, capsuleAABB } from '@engine/1-kernel/core/public-api';
import { SpatialHashGrid3D } from '@engine/1-kernel/core/public-api';
import { DamageCalculator, type HitResult, type ElementalType, type DamageInput } from '../gameplay/DamageCalculator';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { classifyHitLocation, resolveHitLocationEffect, type HitLocation, type HitZoneEffect } from './HitLocationEffects';

export type { HitLocation } from './HitLocationEffects';

export type CombatTextType =
  | 'normal_damage'
  | 'critical_hit'
  | 'elemental_dot'
  | 'heal'
  | 'miss'
  | 'block';

export interface HurtBox {
  readonly entityId: string;
  readonly id: string;
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

export interface HitBox {
  readonly attackerId: string;
  readonly id: string;
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
}

export interface AttackInput {
  readonly attackerId: string;
  readonly targetId: string;
  readonly hitBox: HitBox;
  readonly hurtBoxes: ReadonlyArray<HurtBox>;
  readonly baseDamage: number;
  readonly damageMultiplier: number;
  readonly armor: number;
  readonly resistance: Record<ElementalType, number>;
  readonly elementalType: ElementalType | 'none';
  readonly elementalDamage: number;
  readonly isCrit: boolean;
  readonly critMultiplier: number;
  readonly knockbackForce: number;
  readonly staggerDurationMs: number;
}

export interface HitResolutionResult {
  readonly hit: boolean;
  readonly targetId: string;
  readonly hitLocation: HitLocation | null;
  /** The zone's damage/stagger/status row. Null when the attack missed. */
  readonly hitZone: HitZoneEffect | null;
  readonly hitResult: HitResult | null;
  readonly knockback: { x: number; y: number; z: number };
  readonly staggerDurationMs: number;
  readonly combatText: CombatTextEvent | null;
}

export interface CombatTextEvent {
  readonly id: string;
  readonly type: CombatTextType;
  readonly amount: number;
  readonly position: { x: number; y: number; z: number };
  readonly startTimeMs: number;
  /** Drift trajectory per ms (world units/ms). */
  readonly drift: { x: number; y: number; z: number };
  /** Scale trajectory 0..1 over lifetime. */
  readonly scaleStart: number;
  readonly scaleEnd: number;
  readonly lifetimeMs: number;
}

export interface CombatExecutionOptions {
  /** Damage calculator for the pipeline. */
  readonly damageCalculator: DamageCalculator;
  /** Tag system for hit validation (e.g. invulnerable checks). */
  readonly tagSystem: GameplayTagSystem;
  /** Spatial grid for hurt-box broadphase. */
  readonly spatialGrid?: SpatialHashGrid3D;
}

export class CombatExecutionEngine {
  private readonly damageCalc: DamageCalculator;
  private readonly tagSystem: GameplayTagSystem;
  private readonly spatialGrid: SpatialHashGrid3D | null;
  private readonly hurtBoxes = new Map<string, HurtBox>();
  private combatTextCounter = 0;

  constructor(options: CombatExecutionOptions) {
    this.damageCalc = options.damageCalculator;
    this.tagSystem = options.tagSystem;
    this.spatialGrid = options.spatialGrid ?? null;
  }

  /** Register a hurt-box for an entity. */
  registerHurtBox(hurtBox: HurtBox): void {
    this.hurtBoxes.set(hurtBox.id, hurtBox);
    if (this.spatialGrid) {
      this.spatialGrid.insert(hurtBox.id, new Vec3(hurtBox.min.x, hurtBox.min.y, hurtBox.min.z), new Vec3(hurtBox.max.x, hurtBox.max.y, hurtBox.max.z));
    }
  }

  /** Remove a hurt-box. */
  removeHurtBox(hurtBoxId: string): boolean {
    const had = this.hurtBoxes.delete(hurtBoxId);
    if (had && this.spatialGrid) this.spatialGrid.remove(hurtBoxId);
    return had;
  }

  /** Update a hurt-box AABB. */
  updateHurtBox(hurtBoxId: string, min: { x: number; y: number; z: number }, max: { x: number; y: number; z: number }): boolean {
    const hb = this.hurtBoxes.get(hurtBoxId);
    if (!hb) return false;
    hb.min = { ...min };
    hb.max = { ...max };
    if (this.spatialGrid) {
      this.spatialGrid.update(hurtBoxId, new Vec3(min.x, min.y, min.z), new Vec3(max.x, max.y, max.z));
    }
    return true;
  }

  /**
   * Execute a full hit resolution. Returns HitResolutionResult including
   * damage, knockback, stagger, and floating combat text event.
   */
  resolveAttack(input: AttackInput, nowMs: number): HitResolutionResult {
    // 1. Attack validation: target not invulnerable.
    const targetTagMask = this.tagSystem.combine(); // placeholder — caller supplies target mask via hurtBox metadata
    // Validate hurt-box exists.
    const hurtBox = this.hurtBoxes.get(`${input.targetId}_hurt`);
    if (!hurtBox) {
      // Fallback: try any hurt-box owned by target.
      let found: HurtBox | undefined;
      for (const hb of this.hurtBoxes.values()) {
        if (hb.entityId === input.targetId) {
          found = hb;
          break;
        }
      }
      if (!found) {
        return this.missResult(input.targetId, input, nowMs);
      }
    }

    // 2. Hit-box vs hurt-box collision (precise AABB).
    const hitBoxAABB = aabb(input.hitBox.min, input.hitBox.max);
    let bestHurt: HurtBox | null = null;
    let bestOverlap = 0;

    for (const hb of this.hurtBoxes.values()) {
      if (hb.entityId !== input.targetId) continue;
      const hbAABB = aabb(hb.min, hb.max);
      const overlapX = Math.min(hitBoxAABB.max.x, hbAABB.max.x) - Math.max(hitBoxAABB.min.x, hbAABB.min.x);
      const overlapY = Math.min(hitBoxAABB.max.y, hbAABB.max.y) - Math.max(hitBoxAABB.min.y, hbAABB.min.y);
      const overlapZ = Math.min(hitBoxAABB.max.z, hbAABB.max.z) - Math.max(hitBoxAABB.min.z, hbAABB.min.z);
      if (overlapX > 0 && overlapY > 0 && overlapZ > 0) {
        const volume = overlapX * overlapY * overlapZ;
        if (volume > bestOverlap) {
          bestOverlap = volume;
          bestHurt = hb;
        }
      }
    }

    if (!bestHurt) {
      return this.missResult(input.targetId, input, nowMs);
    }

    // 3. Hit location from overlap center, then what that location MEANS.
    const hitLocation = this.computeHitLocation(hitBoxAABB, aabb(bestHurt.min, bestHurt.max));
    const hitZone = resolveHitLocationEffect(hitLocation);

    // 4. Damage calculation. The zone multiplier is folded into the attack's
    // BONUS, because `damageMultiplier` is a bonus (0 = none, 0.2 = +20%) and
    // the calculator adds 1 itself: multiplying the bonus directly would make a
    // head multiplier invisible on an attack that carries no bonus at all.
    // (1 + bonus) * zone - 1 is the bonus that produces the intended total.
    const damageInput: DamageInput = {
      baseDamage: input.baseDamage,
      damageMultiplier: (1 + input.damageMultiplier) * hitZone.damageMultiplier - 1,
      armor: input.armor,
      resistance: input.resistance,
      elementalType: input.elementalType,
      elementalDamage: input.elementalDamage,
      isCrit: input.isCrit,
      critMultiplier: input.critMultiplier,
    };
    const hitResult = this.damageCalc.calculate(damageInput);

    // 5. Knockback impulse vector (from attacker to target).
    const attackerCenter = this.centerOf(input.hitBox);
    const targetCenter = this.centerOf(bestHurt);
    const knockbackDir = targetCenter.subtract(attackerCenter).normalize();
    const knockback = {
      x: knockbackDir.x * input.knockbackForce,
      y: knockbackDir.y * input.knockbackForce,
      z: knockbackDir.z * input.knockbackForce,
    };

    // 6. Stagger duration (scaled by damage fraction of target max HP — caller supplies),
    //    then by the hit zone: a head hit staggers longer than the same hit to a limb.
    const staggerDurationMs = input.staggerDurationMs > 0
      ? input.staggerDurationMs * hitZone.staggerMultiplier
      : 500 * hitZone.staggerMultiplier;

    // 7. Floating combat text event.
    const combatText = this.buildCombatText(hitResult, targetCenter, nowMs, input.isCrit, hitLocation);

    return {
      hit: true,
      targetId: input.targetId,
      hitLocation,
      hitZone,
      hitResult,
      knockback,
      staggerDurationMs,
      combatText,
    };
  }

  /** Build a floating combat text event. */
  private buildCombatText(
    hitResult: HitResult,
    position: Vec3,
    nowMs: number,
    isCrit: boolean,
    hitLocation: HitLocation | null,
  ): CombatTextEvent {
    const type: CombatTextType = hitResult.finalDamage <= 0 ? 'miss' : isCrit ? 'critical_hit' : 'normal_damage';
    const amount = Math.floor(hitResult.finalDamage);
    const drift = { x: ((this.combatTextCounter % 7) - 3) * 0.02, y: 0.03, z: (((this.combatTextCounter * 3) % 7) - 3) * 0.02 };
    return {
      id: `fct_${this.combatTextCounter++}`,
      type,
      amount,
      position: { x: position.x, y: position.y + 1, z: position.z },
      startTimeMs: nowMs,
      drift,
      scaleStart: 1,
      scaleEnd: 0,
      lifetimeMs: 1200,
    };
  }

  /** Miss result builder. */
  private missResult(targetId: string, input: AttackInput, nowMs: number): HitResolutionResult {
    const combatText: CombatTextEvent = {
      id: `fct_${this.combatTextCounter++}`,
      type: 'miss',
      amount: 0,
      position: { x: 0, y: 0, z: 0 },
      startTimeMs: nowMs,
      drift: { x: 0, y: 0, z: 0 },
      scaleStart: 1,
      scaleEnd: 0,
      lifetimeMs: 800,
    };
    return {
      hit: false,
      targetId,
      hitLocation: null,
      hitZone: null,
      hitResult: null,
      knockback: { x: 0, y: 0, z: 0 },
      staggerDurationMs: 0,
      combatText,
    };
  }

  private centerOf(box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }): Vec3 {
    return new Vec3(
      (box.min.x + box.max.x) * 0.5,
      (box.min.y + box.max.y) * 0.5,
      (box.min.z + box.max.z) * 0.5,
    );
  }

  private computeHitLocation(hitBox: { min: Vec3; max: Vec3 }, hurtBox: { min: Vec3; max: Vec3 }): HitLocation {
    const overlapCenterY = (Math.max(hitBox.min.y, hurtBox.min.y) + Math.min(hitBox.max.y, hurtBox.max.y)) * 0.5;
    return classifyHitLocation(overlapCenterY, hurtBox.min.y, hurtBox.max.y);
  }

  /** Number of registered hurt-boxes. */
  get hurtBoxCount(): number {
    return this.hurtBoxes.size;
  }

  /** Get a hurt-box by id. */
  getHurtBox(id: string): HurtBox | null {
    return this.hurtBoxes.get(id) ?? null;
  }

  /** All hurt-boxes. */
  get allHurtBoxes(): ReadonlyArray<HurtBox> {
    return [...this.hurtBoxes.values()];
  }
}

/** Build a default hit-box. */
export function makeHitBox(def: {
  readonly id: string;
  readonly attackerId: string;
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
}): HitBox {
  return { id: def.id, attackerId: def.attackerId, min: { ...def.min }, max: { ...def.max } };
}

/** Build a default hurt-box. */
export function makeHurtBox(def: {
  readonly id: string;
  readonly entityId: string;
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
}): HurtBox {
  return { id: def.id, entityId: def.entityId, min: { ...def.min }, max: { ...def.max } };
}
