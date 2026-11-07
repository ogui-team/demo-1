// File: client/src/1-kernel/status/StatusEffectEngine.ts
// Phase 3 & 4 — Status Effects Engine.
//
// Dynamic Buff/Debuff engine: DoTs (Fire/Poison), HoTs, Stuns, Freezes, Slows,
// Stat Auras. Crowd Control diminishing returns for Bosses/Elites. Ticking
// lifecycle with stacking behaviors (Refresh duration vs Increment stacks) and
// GameplayTagSystem integration.
//
// Pure data; no DOM, no UI. All timestamps caller-supplied monotonic ms.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type StatusElement = 'fire' | 'cold' | 'lightning' | 'poison' | 'none';

export type EffectCategory =
  | 'dot'
  | 'hot'
  | 'stun'
  | 'freeze'
  | 'slow'
  | 'aura'
  | 'chill'
  | 'shock';

export type StackMode = 'refresh' | 'increment' | 'none';

export interface StatusEffectDef {
  readonly id: string;
  readonly name: string;
  readonly category: EffectCategory;
  readonly element: StatusElement;
  /** Duration in seconds; 0 or negative = permanent. */
  readonly durationSec: number;
  /** How re-application behaves. */
  readonly stackMode: StackMode;
  /** Max concurrent stacks. */
  readonly maxStacks: number;
  /** Per-stack magnitude (damage per tick for dot, slow factor 0..1 for slow, …). */
  readonly magnitude: number;
  /** Tick interval in ms; 0 = no periodic effect. */
  readonly tickIntervalMs: number;
  /** Tags granted while at least one stack is active. */
  readonly tags: ReadonlyArray<string>;
  /** Whether this is a Crowd Control effect (subject to diminishing returns). */
  readonly isCC: boolean;
}

export interface ActiveStatusEffect {
  readonly def: StatusEffectDef;
  stacks: number;
  /** ms remaining until expiry (-1 = permanent). */
  remainingMs: number;
  /** ms since last tick (accumulator). */
  tickAccumulatorMs: number;
}

export interface StatusEffectSnapshot {
  readonly effectId: string;
  readonly category: EffectCategory;
  readonly element: StatusElement;
  readonly stacks: number;
  readonly remainingMs: number;
  readonly magnitude: number;
  readonly tagMask: TagMask;
}

export interface TickResult {
  /** Elemental damage dealt this tick (dot/hot magnitude applied). */
  readonly damage: number;
  readonly element: StatusElement;
  readonly effectId: string;
}

export interface DiminishingReturnsResult {
  /** Multiplier 0..1 applied to CC duration (1 = full, 0 = immune). */
  readonly multiplier: number;
  /** CC immunity remaining ms (0 = not immune). */
  readonly immuneUntilMs: number;
  readonly reason?: string;
}

export interface StatusEngineOptions {
  /** Tag system for tag binding. */
  readonly tagSystem: GameplayTagSystem;
  /** CC decay rate per second (DR decays over time). Default 1.0. */
  readonly ccDecayPerSecond?: number;
  /** CC immune threshold (multiplier below this = immune). Default 0.05. */
  readonly ccImmuneThreshold?: number;
}

/**
 * StatusEffectEngine — applies, ticks, and removes status effects with
 * diminishing returns for Crowd Control.
 *
 * Deterministic: all math is plain arithmetic on caller-supplied monotonic ms.
 * No Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */
export class StatusEffectEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<StatusEngineOptions>;
  private readonly effects = new Map<string, ActiveStatusEffect>();
  /** CC history: effectId -> { lastAppliedAt, accumulator }. */
  private readonly ccHistory = new Map<string, { lastAppliedAt: number; accumulator: number }>();
  private dirty = true;
  private cachedTagMask = 0n;

  constructor(options: StatusEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = {
      tagSystem: options.tagSystem,
      ccDecayPerSecond: options.ccDecayPerSecond ?? 1.0,
      ccImmuneThreshold: options.ccImmuneThreshold ?? 0.05,
    };
  }

  /** Subscribe to effect events (applied, removed, ticked, expired). */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit an effect event to listeners. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Number of active effects. */
  get activeCount(): number {
    return this.effects.size;
  }

  /** Aggregate tag mask of all active effects. */
  get tagMask(): TagMask {
    if (!this.dirty) return this.cachedTagMask;
    let mask = 0n;
    for (const eff of this.effects.values()) {
      for (const tag of eff.def.tags) {
        mask |= this.tagSystem.tagToMask(tag);
      }
    }
    this.cachedTagMask = mask;
    this.dirty = false;
    return mask;
  }

  /**
   * Apply an effect. Returns the resulting ActiveStatusEffect.
   * Stacking: 'refresh' resets duration and keeps 1 stack; 'increment' adds a
   * stack (up to maxStacks, refreshing duration); 'none' never stacks.
   */
  apply(def: StatusEffectDef, nowMs: number): ActiveStatusEffect {
    const existing = this.effects.get(def.id);
    const durationMs = def.durationSec <= 0 ? -1 : def.durationSec * 1000;

    if (existing) {
      if (def.stackMode === 'none') {
        // No stacking: ignore re-application.
        return existing;
      }
      if (def.stackMode === 'refresh') {
        existing.remainingMs = durationMs;
        existing.tickAccumulatorMs = 0;
        this.dirty = true;
        return existing;
      }
      // increment: add a stack, refresh duration.
      if (existing.stacks < def.maxStacks) {
        existing.stacks += 1;
      }
      existing.remainingMs = durationMs;
      existing.tickAccumulatorMs = 0;
      this.dirty = true;
      return existing;
    }

    const eff: ActiveStatusEffect = {
      def,
      stacks: 1,
      remainingMs: durationMs,
      tickAccumulatorMs: 0,
    };
    this.effects.set(def.id, eff);
    this.dirty = true;
    this.emit('effect_applied', { effectId: def.id, category: def.category, at: nowMs });
    return eff;
  }

  /** Remove one stack of an effect at `nowMs`. Returns the new stack count (0 = removed). */
  remove(effectId: string, nowMs: number): number {
    const existing = this.effects.get(effectId);
    if (!existing) return 0;
    existing.stacks -= 1;
    if (existing.stacks <= 0) {
      this.effects.delete(effectId);
      this.ccHistory.delete(effectId);
      this.dirty = true;
      this.emit('effect_removed', { effectId, at: nowMs });
      return 0;
    }
    this.dirty = true;
    return existing.stacks;
  }

  /** Remove all stacks of an effect. */
  removeAll(effectId: string): boolean {
    const had = this.effects.delete(effectId);
    if (had) {
      this.ccHistory.delete(effectId);
      this.dirty = true;
    }
    return had;
  }

  /**
   * Tick all effects by `deltaMs`. Returns periodic damage/heal ticks.
   * Expired effects are removed automatically.
   */
  tick(deltaMs: number, nowMs: number): TickResult[] {
    if (deltaMs <= 0) return [];
    const ticks: TickResult[] = [];
    const expired: string[] = [];

    for (const [id, eff] of this.effects) {
      if (eff.remainingMs < 0) continue; // permanent
      eff.remainingMs -= deltaMs;
      eff.tickAccumulatorMs += deltaMs;
      if (eff.remainingMs <= 0) {
        expired.push(id);
        continue;
      }

      // Periodic ticks.
      if (eff.def.tickIntervalMs > 0) {
        while (eff.tickAccumulatorMs >= eff.def.tickIntervalMs) {
          eff.tickAccumulatorMs -= eff.def.tickIntervalMs;
          const damage = eff.def.magnitude * eff.stacks;
          ticks.push({
            damage,
            element: eff.def.element,
            effectId: id,
          });
        }
      }
    }

    for (const id of expired) {
      this.removeAll(id);
      this.emit('effect_expired', { effectId: id, at: nowMs });
    }
    this.dirty = true;
    return ticks;
  }

  /**
   * Crowd Control diminishing returns. Call before applying a CC effect to
   * compute the effective duration multiplier and whether the target is CC
   * immune.
   *
   * DR decays over time; repeated CC in quick succession reduces duration.
   */
  computeDR(
    effectId: string,
    category: EffectCategory,
    nowMs: number,
  ): DiminishingReturnsResult {
    if (!this.ccHistory.has(effectId)) {
      return { multiplier: 1, immuneUntilMs: 0 };
    }

    const hist = this.ccHistory.get(effectId)!;
    // Decay the accumulator since last application.
    const elapsedSec = Math.max(0, nowMs - hist.lastAppliedAt) / 1000;
    hist.accumulator = Math.max(0, hist.accumulator - elapsedSec * this.opts.ccDecayPerSecond);
    hist.lastAppliedAt = nowMs;

    // Multiplier = 1 / (1 + accumulator). Diminishes with repeated CC.
    const multiplier = 1 / (1 + hist.accumulator);
    let immuneUntilMs = 0;
    let reason: string | undefined;

    if (multiplier <= this.opts.ccImmuneThreshold) {
      immuneUntilMs = nowMs + 5000; // 5s immunity window
      reason = 'cc_immune';
    }

    return { multiplier, immuneUntilMs, reason };
  }

  /**
   * Record a CC application (increases the DR accumulator). `baseDurationMs`
   * is the pre-DR duration; returns the effective duration after DR.
   */
  recordCC(
    effectId: string,
    category: EffectCategory,
    baseDurationMs: number,
    nowMs: number,
  ): { readonly effectiveDurationMs: number; readonly dr: DiminishingReturnsResult } {
    const dr = this.computeDR(effectId, category, nowMs);
    let effective = baseDurationMs * dr.multiplier;

    const hist = this.ccHistory.get(effectId);
    if (hist) {
      hist.accumulator += 1; // each CC application adds 1 unit of DR
      hist.lastAppliedAt = nowMs;
    } else {
      this.ccHistory.set(effectId, { lastAppliedAt: nowMs, accumulator: 1 });
    }

    effective = Math.max(0, effective);
    return { effectiveDurationMs: effective, dr };
  }

  /** Check whether an effect is currently active. */
  hasEffect(effectId: string): boolean {
    return this.effects.has(effectId);
  }

  /** Get an active effect. */
  getEffect(effectId: string): ActiveStatusEffect | null {
    return this.effects.get(effectId) ?? null;
  }

  /** Snapshot of all active effects. */
  snapshots(): StatusEffectSnapshot[] {
    const out: StatusEffectSnapshot[] = [];
    for (const [id, eff] of this.effects) {
      out.push({
        effectId: id,
        category: eff.def.category,
        element: eff.def.element,
        stacks: eff.stacks,
        remainingMs: eff.remainingMs,
        magnitude: eff.def.magnitude,
        tagMask: this.tagMask,
      });
    }
    return out;
  }

  /** Clear all effects. */
  clear(): void {
    this.effects.clear();
    this.ccHistory.clear();
    this.dirty = true;
    this.cachedTagMask = 0n;
  }
}

/** Pre-defined status effect definitions. */
export const STATUS_EFFECTS: Record<string, StatusEffectDef> = {
  burning: {
    id: 'burning',
    name: 'Burning',
    category: 'dot',
    element: 'fire',
    durationSec: 5,
    stackMode: 'increment',
    maxStacks: 5,
    magnitude: 4,
    tickIntervalMs: 1000,
    tags: ['IsBurning', 'HasDebuff'],
    isCC: false,
  },
  poisoned: {
    id: 'poisoned',
    name: 'Poisoned',
    category: 'dot',
    element: 'poison',
    durationSec: 6,
    stackMode: 'increment',
    maxStacks: 5,
    magnitude: 3,
    tickIntervalMs: 1000,
    tags: ['IsPoisoned', 'HasDebuff'],
    isCC: false,
  },
  stunned: {
    id: 'stunned',
    name: 'Stunned',
    category: 'stun',
    element: 'none',
    durationSec: 2,
    stackMode: 'refresh',
    maxStacks: 1,
    magnitude: 0,
    tickIntervalMs: 0,
    tags: ['IsStunned'],
    isCC: true,
  },
  frozen: {
    id: 'frozen',
    name: 'Frozen',
    category: 'freeze',
    element: 'cold',
    durationSec: 2,
    stackMode: 'refresh',
    maxStacks: 1,
    magnitude: 1, // full movement lock
    tickIntervalMs: 0,
    tags: ['IsFrozen'],
    isCC: true,
  },
  chilled: {
    id: 'chilled',
    name: 'Chilled',
    category: 'slow',
    element: 'cold',
    durationSec: 3,
    stackMode: 'increment',
    maxStacks: 3,
    magnitude: 0.5, // 50% slow
    tickIntervalMs: 0,
    tags: ['IsChilled'],
    isCC: false,
  },
  shocked: {
    id: 'shocked',
    name: 'Shocked',
    category: 'shock',
    element: 'lightning',
    durationSec: 2,
    stackMode: 'increment',
    maxStacks: 3,
    magnitude: 0.25,
    tickIntervalMs: 1000,
    tags: ['IsShocked'],
    isCC: false,
  },
};
