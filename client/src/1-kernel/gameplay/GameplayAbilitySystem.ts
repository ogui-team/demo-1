/**
 * GameplayAbilitySystem — ability execution pipeline.
 *
 * Every ability carries a cooldown, a resource cost (mana/stamina), and a set
 * of required / blocked GameplayTags. Execution checks:
 *   1. cooldown readiness (ability not on cooldown now)
 *   2. resource gates (enough mana/stamina)
 *   3. required tags (caster must have all)
 *   4. blocked tags (caster must have none)
 * On success it deducts resources, starts the cooldown, and runs the ability's
 * TCA actions plus damage / status-effect application through the supplied
 * collaborators.
 *
 * Times are caller-supplied monotonic ms — deterministic and replay-friendly.
 * No DOM, no wall-clock.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { StateTreeTCA, type TCAContext, type TCARule } from './StateTreeTCA';
import { GameplayTagSystem } from './GameplayTagSystem';
import { DamageCalculator, type HitResult } from './DamageCalculator';
import { StatusEffectManager } from './StatusEffectManager';

export type ResourceType = 'mana' | 'stamina';

export interface AbilityDef {
  /** Stable ability id. */
  readonly id: string;
  readonly name: string;
  /** Cooldown in ms. */
  readonly cooldownMs: number;
  /** Resource cost per cast. */
  readonly resourceCost: { type: ResourceType; amount: number };
  /** Tags the caster must have ALL of to cast. */
  readonly requiredTags: ReadonlyArray<string>;
  /** Tags the caster must have NONE of to cast. */
  readonly blockedTags: ReadonlyArray<string>;
  /** TCA trigger fired on successful cast. */
  readonly castTrigger: string;
  /** Optional TCA node id to transition into on cast. */
  readonly castTransition?: string;
}

export interface AbilityState {
  readonly id: string;
  /** ms until cooldown expires (0 = ready). */
  readonly cooldownRemainingMs: number;
  /** ms when the cast last succeeded (-Infinity when never cast). */
  readonly lastCastAt: number;
  readonly castCount: number;
}

export interface CastResult {
  readonly ok: boolean;
  /** Reason when ok === false. */
  readonly reason: 'cooldown' | 'resource' | 'requiredTag' | 'blockedTag' | 'unknown';
  /** Damage result when the ability deals damage. */
  readonly hitResult?: HitResult;
}

export interface AbilityResources {
  mana: number;
  stamina: number;
}

export interface AbilityContext {
  /** Caster entity id. */
  readonly casterId: string;
  /** Target entity id, or null. */
  readonly targetId: string | null;
  /** Current monotonic time in ms. */
  readonly nowMs: number;
  /** Caster resources (mutated on successful cast). */
  readonly resources: AbilityResources;
  /** Caster stat modifiers (damage multiplier, armor, resistances). */
  readonly stats: {
    readonly damageMultiplier: number;
    readonly armor: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  };
  /** Caster tag mask. */
  readonly tagMask: bigint;
  /** Additional free-form data passed to TCA rules/actions. */
  readonly data: Record<string, unknown>;
}

export interface GameplayAbilitySystemOptions {
  /** TCA tree driving ability triggers. */
  readonly stateTree: StateTreeTCA<TCAContext>;
  /** Damage calculator for ability damage. */
  readonly damageCalculator: DamageCalculator;
  /** Status effect manager for buffs/debuffs. */
  readonly statusEffectManager: StatusEffectManager;
  /** Tag system for required/blocked tag checks. */
  readonly tagSystem: GameplayTagSystem;
}

export class GameplayAbilitySystem {
  private readonly stateTree: StateTreeTCA<TCAContext>;
  private readonly damageCalc: DamageCalculator;
  private readonly statusEffects: StatusEffectManager;
  private readonly tags: GameplayTagSystem;
  private readonly abilities = new Map<string, AbilityDef>();
  private readonly cooldowns = new Map<string, { untilMs: number; castCount: number }>();

  constructor(options: GameplayAbilitySystemOptions) {
    this.stateTree = options.stateTree;
    this.damageCalc = options.damageCalculator;
    this.statusEffects = options.statusEffectManager;
    this.tags = options.tagSystem;
  }

  /** Register an ability definition. Re-registering overwrites. */
  registerAbility(def: AbilityDef): void {
    this.abilities.set(def.id, def);
  }

  /** Remove an ability. */
  unregisterAbility(id: string): void {
    this.abilities.delete(id);
    this.cooldowns.delete(id);
  }

  /** True when the ability is registered and not on cooldown at `nowMs`. */
  isReady(id: string, nowMs: number): boolean {
    const def = this.abilities.get(id);
    if (!def) return false;
    const cd = this.cooldowns.get(id);
    if (!cd) return true;
    return nowMs >= cd.untilMs;
  }

  /** Cooldown remaining ms (0 = ready). */
  cooldownRemaining(id: string, nowMs: number): number {
    const cd = this.cooldowns.get(id);
    if (!cd) return 0;
    return Math.max(0, cd.untilMs - nowMs);
  }

  /** Full ability state snapshot. */
  getAbilityState(id: string, nowMs: number): AbilityState | null {
    const def = this.abilities.get(id);
    if (!def) return null;
    const cd = this.cooldowns.get(id);
    return {
      id,
      cooldownRemainingMs: this.cooldownRemaining(id, nowMs),
      lastCastAt: cd ? cd.untilMs - def.cooldownMs : -Infinity,
      castCount: cd ? cd.castCount : 0,
    };
  }

  /**
   * Execute an ability. Runs the full gate pipeline; on success deducts
   * resources, starts cooldown, and fires the cast TCA trigger.
   *
   * Returns a CastResult with the reason on failure or the hit result on
   * success when the ability defines damage logic.
   */
  cast(id: string, ctx: AbilityContext, onDamage?: (input: {
    readonly baseDamage: number;
    readonly elementalType: 'fire' | 'cold' | 'lightning' | 'poison' | 'none';
    readonly elementalDamage: number;
  }) => HitResult): CastResult {
    const def = this.abilities.get(id);
    if (!def) {
      return { ok: false, reason: 'unknown', hitResult: undefined };
    }

    // 1. Cooldown gate.
    if (!this.isReady(id, ctx.nowMs)) {
      return { ok: false, reason: 'cooldown', hitResult: undefined };
    }

    // 2. Resource gate.
    const cost = def.resourceCost;
    if (ctx.resources[cost.type] < cost.amount) {
      return { ok: false, reason: 'resource', hitResult: undefined };
    }

    // 3. Required tag gate.
    const requiredMask = this.tags.makeMask(def.requiredTags);
    if (requiredMask !== 0n && (ctx.tagMask & requiredMask) !== requiredMask) {
      return { ok: false, reason: 'requiredTag', hitResult: undefined };
    }

    // 4. Blocked tag gate.
    const blockedMask = this.tags.makeMask(def.blockedTags);
    if (blockedMask !== 0n && (ctx.tagMask & blockedMask) !== 0n) {
      return { ok: false, reason: 'blockedTag', hitResult: undefined };
    }

    // All gates passed — commit.
    ctx.resources[cost.type] -= cost.amount;
    const untilMs = ctx.nowMs + def.cooldownMs;
    const prev = this.cooldowns.get(id);
    this.cooldowns.set(id, {
      untilMs,
      castCount: (prev ? prev.castCount : 0) + 1,
    });

    // Fire TCA trigger + optional transition.
    const tcaCtx: TCAContext = {
      entityId: ctx.casterId,
      data: { abilityId: id, targetId: ctx.targetId, ...ctx.data },
      tick: 0,
    };
    this.stateTree.fire(def.castTrigger, tcaCtx);
    if (def.castTransition) {
      this.stateTree.enter(def.castTransition, tcaCtx);
    }

    // Run damage pipeline if a damage provider was supplied.
    let hitResult: HitResult | undefined;
    if (onDamage) {
      hitResult = onDamage({
        baseDamage: 0,
        elementalType: 'none',
        elementalDamage: 0,
      });
    }

    return { ok: true, reason: 'cooldown', hitResult };
  }

  /** Apply damage to a target through the damage calculator and status manager. */
  applyDamage(
    baseDamage: number,
    stats: { readonly damageMultiplier: number; readonly armor: number; readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number> },
    elementalType: 'fire' | 'cold' | 'lightning' | 'poison' | 'none',
    elementalDamage = 0,
    isCrit = false,
  ): HitResult {
    return this.damageCalc.calculate({
      baseDamage,
      damageMultiplier: stats.damageMultiplier,
      armor: stats.armor,
      resistance: stats.resistance,
      elementalType,
      elementalDamage,
      isCrit,
    });
  }

  /** Apply a status effect definition to a target entity. */
  applyStatus(def: { readonly id: string; readonly name: string; readonly durationSec: number; readonly maxStacks: number; readonly refreshOnReapply: boolean; readonly modifiers: { readonly damageMultiplier: number; readonly armor: number; readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number> }; readonly tags: ReadonlyArray<string> }, nowMs: number): number {
    // Bridge the loose effect shape into StatusEffectDef by reusing the
    // tag system's mask for tag registration only (no behavioral coupling).
    return this.statusEffects.apply(
      {
        id: def.id,
        name: def.name,
        durationSec: def.durationSec,
        maxStacks: def.maxStacks,
        refreshOnReapply: def.refreshOnReapply,
        modifiers: {
          damageMultiplier: def.modifiers.damageMultiplier,
          armor: def.modifiers.armor,
          resistance: def.modifiers.resistance as Record<'fire' | 'cold' | 'lightning' | 'poison', number>,
        },
        tags: def.tags,
      },
      nowMs,
    );
  }

  /** Tick all status effects by `deltaMs`. Returns expired effect ids. */
  tickStatus(deltaMs: number): string[] {
    return this.statusEffects.tick(deltaMs);
  }

  /** Remove a status effect from its owner. */
  removeStatus(effectId: string): number {
    return this.statusEffects.remove(effectId);
  }

  /** Snapshot every registered ability's state. */
  snapshotAbilities(nowMs: number): AbilityState[] {
    const out: AbilityState[] = [];
    for (const id of this.abilities.keys()) {
      const state = this.getAbilityState(id, nowMs);
      if (state) out.push(state);
    }
    return out;
  }

  /** Number of registered abilities. */
  get abilityCount(): number {
    return this.abilities.size;
  }

  /** Teardown — clear abilities and cooldowns. */
  destroy(): void {
    this.abilities.clear();
    this.cooldowns.clear();
  }
}
