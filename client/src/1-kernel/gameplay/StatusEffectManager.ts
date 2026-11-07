/**
 * StatusEffectManager — buff/debuff lifecycle with stat modifiers and tag binding.
 *
 * Effects carry a duration (seconds), stack count, and a set of stat modifiers
 * (damage multiplier, armor, elemental resistances Fire/Cold/Lightning/Poison).
 * Ticking consumes delta-time (caller-supplied, monotonic ms) so the manager is
 * deterministic and replay-friendly. On apply/remove it mutates the supplied
 * GameplayTagSystem mask so status queries (IsStunned, HasBuff, IsBurning, …)
 * stay in sync without a second source of truth.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import type { TagMask } from './GameplayTagSystem';
import { GameplayTagSystem } from './GameplayTagSystem';

export type ElementalType = 'fire' | 'cold' | 'lightning' | 'poison';

export interface StatModifier {
  /** Additive bonus to damage multiplier (0 = none, 0.2 = +20%). */
  readonly damageMultiplier: number;
  /** Flat armor bonus. */
  readonly armor: number;
  /** Elemental resistance 0..1 per element (1 = full immunity). */
  readonly resistance: Record<ElementalType, number>;
}

export interface StatusEffectDef {
  readonly id: string;
  readonly name: string;
  /** Duration in seconds; 0 or negative = permanent until manually removed. */
  readonly durationSec: number;
  /** Max stacks; when exceeded the oldest stack refreshes. */
  readonly maxStacks: number;
  /** Whether re-applying refreshes the duration instead of stacking. */
  readonly refreshOnReapply: boolean;
  readonly modifiers: StatModifier;
  /** Tags to add while this effect has at least one stack. */
  readonly tags: ReadonlyArray<string>;
}

export interface ActiveEffect {
  readonly def: StatusEffectDef;
  stacks: number;
  /** ms remaining until expiry (-1 = permanent). */
  remainingMs: number;
}

export interface StatusEffectSnapshot {
  readonly effectId: string;
  readonly stacks: number;
  readonly remainingMs: number;
  readonly modifiers: StatModifier;
}

export class StatusEffectManager {
  private readonly tags: GameplayTagSystem;
  private readonly effects = new Map<string, ActiveEffect>();
  /** Cached aggregate of all active modifiers; recomputed on mutation. */
  private cached = StatusEffectManager.emptyModifiers();
  private dirty = true;

  constructor(tagSystem: GameplayTagSystem) {
    this.tags = tagSystem;
  }

  /** Apply an effect (or refresh/stack it). Returns the new stack count. */
  apply(def: StatusEffectDef, nowMs: number): number {
    const existing = this.effects.get(def.id);
    if (existing) {
      if (existing.def.refreshOnReapply || existing.stacks >= existing.def.maxStacks) {
        existing.remainingMs = def.durationSec <= 0 ? -1 : def.durationSec * 1000;
        if (existing.stacks < existing.def.maxStacks) existing.stacks += 1;
      } else {
        existing.stacks += 1;
        existing.remainingMs = def.durationSec <= 0 ? -1 : def.durationSec * 1000;
      }
    } else {
      this.effects.set(def.id, {
        def,
        stacks: 1,
        remainingMs: def.durationSec <= 0 ? -1 : def.durationSec * 1000,
      });
    }
    this.tags.addTags(def.tags);
    this.dirty = true;
    return this.effects.get(def.id)!.stacks;
  }

  /** Remove one stack of an effect. Returns the new stack count (0 when fully removed). */
  remove(effectId: string): number {
    const existing = this.effects.get(effectId);
    if (!existing) return 0;
    existing.stacks -= 1;
    if (existing.stacks <= 0) {
      this.effects.delete(effectId);
      this.tags.removeTags(existing.def.tags);
    }
    this.dirty = true;
    return Math.max(0, existing.stacks);
  }

  /** Remove all stacks of an effect. */
  removeAll(effectId: string): void {
    const existing = this.effects.get(effectId);
    if (!existing) return;
    this.effects.delete(effectId);
    this.tags.removeTags(existing.def.tags);
    this.dirty = true;
  }

  /** Advance all effects by `deltaMs`, expiring finished ones. Call once per tick. */
  tick(deltaMs: number): string[] {
    const expired: string[] = [];
    if (deltaMs <= 0) return expired;
    for (const [id, eff] of this.effects) {
      if (eff.remainingMs < 0) continue;
      eff.remainingMs -= deltaMs;
      if (eff.remainingMs <= 0) {
        expired.push(id);
      }
    }
    for (const id of expired) {
      this.removeAll(id);
    }
    return expired;
  }

  /** Aggregate stat modifiers across all active effects. */
  getModifiers(): StatModifier {
    if (!this.dirty) return this.cached;
    let damageMultiplier = 0;
    let armor = 0;
    const resistance: Record<ElementalType, number> = {
      fire: 0,
      cold: 0,
      lightning: 0,
      poison: 0,
    };
    for (const eff of this.effects.values()) {
      const m = eff.def.modifiers;
      damageMultiplier += m.damageMultiplier * eff.stacks;
      armor += m.armor * eff.stacks;
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        resistance[el] = Math.max(
          0,
          Math.min(1, resistance[el] + m.resistance[el] * eff.stacks),
        );
      }
    }
    this.cached = { damageMultiplier, armor, resistance };
    this.dirty = false;
    return this.cached;
  }

  /** Mask of every tag currently granted by active effects. */
  get activeTags(): TagMask {
    return this.tags.combine(
      ...[...this.effects.values()].map((e) => e.def.tags).flat().map((t) => this.tags.tagToMask(t)),
    );
  }

  /** Snapshot of every active effect. */
  snapshots(): StatusEffectSnapshot[] {
    const out: StatusEffectSnapshot[] = [];
    for (const [id, eff] of this.effects) {
      out.push({
        effectId: id,
        stacks: eff.stacks,
        remainingMs: eff.remainingMs,
        modifiers: eff.def.modifiers,
      });
    }
    return out;
  }

  /** Clear every effect and its tags. */
  clear(): void {
    for (const eff of this.effects.values()) {
      this.tags.removeTags(eff.def.tags);
    }
    this.effects.clear();
    this.dirty = true;
  }

  /** Number of distinct active effects. */
  get activeCount(): number {
    return this.effects.size;
  }

  // ─── Static helpers ──────────────────────────────────────────────────────

  private static emptyModifiers(): StatModifier {
    return {
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    };
  }
}

/** Pre-defined elemental effect definitions. */
export const ELEMENTAL_EFFECTS: Record<ElementalType, StatusEffectDef> = {
  fire: {
    id: 'status_burning',
    name: 'Burning',
    durationSec: 5,
    maxStacks: 5,
    refreshOnReapply: true,
    modifiers: {
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    },
    tags: ['IsBurning', 'HasDebuff'],
  },
  cold: {
    id: 'status_chilled',
    name: 'Chilled',
    durationSec: 3,
    maxStacks: 3,
    refreshOnReapply: true,
    modifiers: {
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    },
    tags: ['IsChilled', 'HasDebuff'],
  },
  lightning: {
    id: 'status_shocked',
    name: 'Shocked',
    durationSec: 2,
    maxStacks: 3,
    refreshOnReapply: true,
    modifiers: {
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    },
    tags: ['IsShocked', 'HasDebuff'],
  },
  poison: {
    id: 'status_poisoned',
    name: 'Poisoned',
    durationSec: 6,
    maxStacks: 5,
    refreshOnReapply: true,
    modifiers: {
      damageMultiplier: 0,
      armor: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    },
    tags: ['IsPoisoned', 'HasDebuff'],
  },
};

/** Stun effect — grants IsStunned. */
export const STUN_EFFECT: StatusEffectDef = {
  id: 'status_stunned',
  name: 'Stunned',
  durationSec: 2,
  maxStacks: 1,
  refreshOnReapply: true,
  modifiers: {
    damageMultiplier: 0,
    armor: 0,
    resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
  },
  tags: ['IsStunned'],
};

/** Generic haste buff — damage multiplier + HasBuff tag. */
export function damageBuff(amount: number, durationSec: number): StatusEffectDef {
  return {
    id: `status_dmg_buff_${amount.toFixed(2)}`,
    name: 'Damage Buff',
    durationSec,
    maxStacks: 5,
    refreshOnReapply: true,
    modifiers: { damageMultiplier: amount, armor: 0, resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 } },
    tags: ['HasBuff'],
  };
}

/** Generic armor buff. */
export function armorBuff(amount: number, durationSec: number): StatusEffectDef {
  return {
    id: `status_armor_buff_${amount.toFixed(2)}`,
    name: 'Armor Buff',
    durationSec,
    maxStacks: 5,
    refreshOnReapply: true,
    modifiers: { damageMultiplier: 0, armor: amount, resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 } },
    tags: ['HasBuff'],
  };
}
