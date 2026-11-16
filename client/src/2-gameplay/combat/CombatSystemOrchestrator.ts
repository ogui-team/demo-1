// File: client/src/2-gameplay/combat/CombatSystemOrchestrator.ts
// Phase 4 & 5 — Combat Orchestration & Execution Integration.
//
// Integrates CombatExecutionEngine, StatusEffectEngine, SkillBarManager, and
// GameplayAbilitySystem. Dispatches player inputs to skill execution, resolves
// hitboxes against spatial hash grids, and triggers Floating Combat Text
// events.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// combat inputs and timestamps.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { Vec3, aabb, SpatialHashGrid3D } from '@engine/1-kernel/core/public-api';
import { CombatExecutionEngine, type HitBox, type HurtBox, type AttackInput, type HitResolutionResult, type CombatTextEvent } from '@engine/1-kernel/combat/CombatExecutionEngine';
import { StatusEffectEngine, type StatusEffectDef } from '@engine/1-kernel/status/StatusEffectEngine';
import { SkillBarManager, type SkillSlot, type CastResult } from '@engine/1-kernel/skills/SkillBarManager';
import { GameplayAbilitySystem, type AbilityDef, type AbilityContext, type CastResult as AbilityCastResult } from '@engine/1-kernel/gameplay/GameplayAbilitySystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export interface CombatEntity {
  readonly id: string;
  readonly position: { x: number; y: number; z: number };
  readonly isAlive: boolean;
}

export interface CombatContext {
  /** Attacker entity id. */
  readonly attackerId: string;
  /** Target entity id, or null. */
  readonly targetId: string | null;
  /** Current monotonic time in ms. */
  readonly nowMs: number;
  /** Attacker resources (mana/stamina). */
  readonly resources: { mana: number; stamina: number };
  /** Attacker stats (damage multiplier, armor, resistances). */
  readonly stats: {
    readonly damageMultiplier: number;
    readonly armor: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  };
  /** Attacker tag mask. */
  readonly tagMask: bigint;
}

export interface CombatOrchestratorOptions {
  /** Combat execution engine. */
  readonly executionEngine: CombatExecutionEngine;
  /** Status effect engine. */
  readonly statusEngine: StatusEffectEngine;
  /** Skill bar manager. */
  readonly skillBar: SkillBarManager;
  /** Gameplay ability system. */
  readonly abilitySystem: GameplayAbilitySystem;
  /** Spatial hash grid for hurt-box broadphase. */
  readonly spatialGrid: SpatialHashGrid3D;
}

export interface CombatResult {
  readonly skillCast?: CastResult;
  readonly abilityCast?: AbilityCastResult;
  readonly hitResolution?: HitResolutionResult;
  readonly combatText?: CombatTextEvent;
  readonly statusEffectsApplied: string[];
}

export class CombatSystemOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly executionEngine: CombatExecutionEngine;
  private readonly statusEngine: StatusEffectEngine;
  private readonly skillBar: SkillBarManager;
  private readonly abilitySystem: GameplayAbilitySystem;
  private   readonly spatialGrid: SpatialHashGrid3D;
  private _lastNowMs = 0;

  /** Registered hurt-boxes by entity id. */
  private readonly hurtBoxesByEntity = new Map<string, string[]>();
  /** Registered hit-boxes by entity id. */
  private readonly hitBoxesByEntity = new Map<string, string[]>();

  constructor(options: CombatOrchestratorOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.executionEngine = options.executionEngine;
    this.statusEngine = options.statusEngine;
    this.skillBar = options.skillBar;
    this.abilitySystem = options.abilitySystem;
    this.spatialGrid = options.spatialGrid;
  }

  /** Subscribe to combat events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a combat event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a hurt-box for an entity. */
  registerHurtBox(entityId: string, hurtBox: HurtBox): void {
    this.executionEngine.registerHurtBox(hurtBox);
    const boxes = this.hurtBoxesByEntity.get(entityId) ?? [];
    boxes.push(hurtBox.id);
    this.hurtBoxesByEntity.set(entityId, boxes);
  }

  /** Register a hit-box for an entity. */
  registerHitBox(entityId: string, hitBox: HitBox): void {
    const boxes = this.hitBoxesByEntity.get(entityId) ?? [];
    boxes.push(hitBox.id);
    this.hitBoxesByEntity.set(entityId, boxes);
  }

  /** Remove all hurt-boxes for an entity. */
  removeEntityHurtBoxes(entityId: string): void {
    const boxes = this.hurtBoxesByEntity.get(entityId) ?? [];
    for (const id of boxes) {
      this.executionEngine.removeHurtBox(id);
    }
    this.hurtBoxesByEntity.delete(entityId);
  }

  /** Remove all hit-boxes for an entity. */
  removeEntityHitBoxes(entityId: string): void {
    this.hitBoxesByEntity.delete(entityId);
  }

  /**
   * Execute a skill from a skill bar slot. Returns the cast result.
   * Does not resolve damage — that is handled separately via executeAttack.
   */
  castSkill(slot: SkillSlot, ctx: CombatContext, resourcesAvailable = true): CastResult {
    const result = this.skillBar.castSlot(slot, ctx.nowMs, resourcesAvailable);
    if (result.ok) {
      this.emit('skill_cast', { slot, skillId: result.skillId, at: ctx.nowMs, attackerId: ctx.attackerId });
    }
    return result;
  }

  /**
   * Execute a gameplay ability. Returns the ability cast result.
   */
  castAbility(abilityId: string, ctx: CombatContext, onDamage?: (input: {
    readonly baseDamage: number;
    readonly elementalType: 'fire' | 'cold' | 'lightning' | 'poison' | 'none';
    readonly elementalDamage: number;
  }) => import('@engine/1-kernel/gameplay/DamageCalculator').HitResult): AbilityCastResult {
    const abilityCtx: AbilityContext = {
      casterId: ctx.attackerId,
      targetId: ctx.targetId ?? null,
      nowMs: ctx.nowMs,
      resources: ctx.resources,
      stats: ctx.stats,
      tagMask: ctx.tagMask,
      data: {},
    };
    const result = this.abilitySystem.cast(abilityId, abilityCtx, onDamage);
    if (result.ok) {
      this.emit('ability_cast', { abilityId, at: ctx.nowMs, casterId: ctx.attackerId, targetId: ctx.targetId });
    }
    return result;
  }

  /**
   * Resolve a full attack: hit-box vs hurt-box collision, damage calculation,
   * knockback, stagger, and floating combat text. Applies status effects if
   * the hit connects.
   */
  resolveAttack(input: AttackInput, ctx: CombatContext): CombatResult {
    // Resolve hit through the execution engine.
    const hitResult = this.executionEngine.resolveAttack(input, ctx.nowMs);

    const statusEffectsApplied: string[] = [];

    if (hitResult.hit && hitResult.hitResult) {
      // Apply the hit ZONE's status, if it has one. A limb hit is reduced damage
      // plus a slow: without this the zone existed only in the combat text.
      const zoneStatus = hitResult.hitZone?.status;
      if (zoneStatus) {
        const effectDef: StatusEffectDef = {
          id: zoneStatus.id,
          name: zoneStatus.name,
          category: zoneStatus.category,
          element: 'none',
          durationSec: zoneStatus.durationSec,
          stackMode: 'refresh',
          maxStacks: 1,
          magnitude: zoneStatus.magnitude,
          tickIntervalMs: 0,
          tags: [zoneStatus.tag],
          isCC: true,
        };
        this.statusEngine.apply(effectDef, ctx.nowMs);
        statusEffectsApplied.push(effectDef.id);
      }

      // Apply status effects from the attack (e.g. elemental procs).
      if (input.elementalType !== 'none' && input.elementalDamage > 0) {
        const effectDef: StatusEffectDef = {
          id: `status_${input.elementalType}_proc`,
          name: `${input.elementalType} Proc`,
          category: 'dot',
          element: input.elementalType,
          durationSec: 3,
          stackMode: 'increment',
          maxStacks: 3,
          magnitude: input.elementalDamage * 0.25,
          tickIntervalMs: 1000,
          tags: [`Is${input.elementalType.charAt(0).toUpperCase() + input.elementalType.slice(1)}`],
          isCC: false,
        };
        this.statusEngine.apply(effectDef, ctx.nowMs);
        statusEffectsApplied.push(effectDef.id);
      }

      // Apply knockback-related stagger via status if configured.
      if (hitResult.staggerDurationMs > 0) {
        this.emit('target_staggered', {
          targetId: input.targetId,
          attackerId: input.attackerId,
          durationMs: hitResult.staggerDurationMs,
          at: ctx.nowMs,
        });
      }
    }

    const combatResult: CombatResult = {
      hitResolution: hitResult,
      combatText: hitResult.combatText ?? undefined,
      statusEffectsApplied,
    };

    if (hitResult.combatText) {
      this.emit('combat_text', {
        eventId: hitResult.combatText.id,
        type: hitResult.combatText.type,
        amount: hitResult.combatText.amount,
        position: hitResult.combatText.position,
        at: hitResult.combatText.startTimeMs,
        targetId: input.targetId,
      });
    }

    this.emit('attack_resolved', {
      attackerId: input.attackerId,
      targetId: input.targetId,
      hit: hitResult.hit,
      damage: hitResult.hitResult?.finalDamage ?? 0,
      isCrit: hitResult.hitResult?.isCrit ?? false,
      at: ctx.nowMs,
    });

    return combatResult;
  }

  /** Get combat text events (delegated from execution engine). */
  get combatTextEvents(): ReadonlyArray<CombatTextEvent> {
    // The execution engine generates combat text inline; this is a placeholder
    // for future event buffering. Callers consume combatText from resolveAttack.
    return [];
  }

  /** Tick status effects by deltaMs. Returns expired effect ids. */
  tickStatusEffects(deltaMs: number): import('@engine/1-kernel/status/StatusEffectEngine').TickResult[] {
    return this.statusEngine.tick(deltaMs, this._lastNowMs);
  }

  /** Set last known nowMs for status ticking. */
  setTime(nowMs: number): void {
    this._lastNowMs = nowMs;
  }

  /** Get skill bar snapshot. */
  getSkillBarSnapshot(nowMs: number): import('@engine/1-kernel/skills/SkillBarManager').SkillBarSnapshot {
    return this.skillBar.getSnapshot(nowMs);
  }

  /** Get ability states. */
  getAbilityStates(nowMs: number): import('@engine/1-kernel/gameplay/GameplayAbilitySystem').AbilityState[] {
    return this.abilitySystem.snapshotAbilities(nowMs);
  }

  /** Teardown. */
  destroy(): void {
    this.hurtBoxesByEntity.clear();
    this.hitBoxesByEntity.clear();
  }
}
