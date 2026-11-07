// File: client/src/1-kernel/skills/SkillBarManager.ts
// Phase 3 & 4 — Active Skill Slot Manager.
//
// Active skill slots (Primary Attack, Secondary, Utility 1-4, Ultimate).
// Validates slot assignment, cooldown tracking, and skill-to-tag bindings
// (GameplayTagSystem). Integrates with SkillTreeEngine for level-based
// effectiveness and GameplayAbilitySystem for cost/cooldown gates.
//
// Pure data; no DOM, no UI. All times caller-supplied monotonic ms.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type SkillSlot =
  | 'primary'
  | 'secondary'
  | 'utility_1'
  | 'utility_2'
  | 'utility_3'
  | 'utility_4'
  | 'ultimate';

export const SKILL_SLOTS: ReadonlyArray<SkillSlot> = [
  'primary', 'secondary', 'utility_1', 'utility_2', 'utility_3', 'utility_4', 'ultimate',
];

export interface SkillSlotDef {
  readonly slot: SkillSlot;
  readonly skillId: string | null;
  readonly tagMask: TagMask;
  readonly cooldownMs: number;
  readonly lastCastAt: number;
  readonly charges: number;
  readonly maxCharges: number;
}

export interface SlotAssignment {
  readonly slot: SkillSlot;
  readonly skillId: string;
}

export interface SkillBarConfig {
  readonly defaultCooldownMs: number;
  readonly defaultMaxCharges: number;
}

const DEFAULT_CONFIG: Required<SkillBarConfig> = {
  defaultCooldownMs: 0,
  defaultMaxCharges: 1,
};

export interface SkillBarSnapshot {
  readonly slots: ReadonlyArray<SkillSlotDef>;
  readonly readySlots: number;
  readonly onCooldownSlots: number;
}

export interface CastResult {
  readonly ok: boolean;
  readonly slot: SkillSlot;
  readonly skillId: string;
  readonly cooldownMs: number;
  readonly reason?: string;
}

export class SkillBarManager {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly config: Required<SkillBarConfig>;
  private readonly slots = new Map<SkillSlot, SkillSlotDef>();
  private readonly skillToSlot = new Map<string, SkillSlot>();
  private readonly skillLevel = new Map<string, number>(); // skillId -> level (from tree)

  constructor(tagSystem: GameplayTagSystem, options: Partial<SkillBarConfig> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.config = { ...DEFAULT_CONFIG, ...options };
    for (const slot of SKILL_SLOTS) {
      this.slots.set(slot, {
        slot,
        skillId: null,
        tagMask: 0n,
        cooldownMs: this.config.defaultCooldownMs,
        lastCastAt: -Infinity,
        charges: this.config.defaultMaxCharges,
        maxCharges: this.config.defaultMaxCharges,
      });
    }
  }

  /** Subscribe to skill bar events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a skill bar event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Assign a skill to a slot. Returns false on failure. */
  assignSlot(assignment: SlotAssignment): boolean {
    if (!SKILL_SLOTS.includes(assignment.slot)) return false;
    const current = this.slots.get(assignment.slot)!;

    if (current.skillId) this.skillToSlot.delete(current.skillId);

    const def: SkillSlotDef = {
      slot: assignment.slot,
      skillId: assignment.skillId,
      tagMask: 0n,
      cooldownMs: this.config.defaultCooldownMs,
      lastCastAt: -Infinity,
      charges: this.config.defaultMaxCharges,
      maxCharges: this.config.defaultMaxCharges,
    };
    this.slots.set(assignment.slot, def);
    this.skillToSlot.set(assignment.skillId, assignment.slot);
    this.emit('slot_assigned', { slot: assignment.slot, skillId: assignment.skillId });
    return true;
  }

  /** Clear a slot. */
  clearSlot(slot: SkillSlot): boolean {
    const current = this.slots.get(slot);
    if (!current || !current.skillId) return false;
    this.skillToSlot.delete(current.skillId);
    this.slots.set(slot, {
      ...current,
      skillId: null,
      tagMask: 0n,
      lastCastAt: -Infinity,
      charges: this.config.defaultMaxCharges,
    });
    this.emit('slot_cleared', { slot, skillId: current.skillId });
    return true;
  }

  /** Bind a tag mask to a slot. */
  bindSlotTag(slot: SkillSlot, tagMask: TagMask): boolean {
    const current = this.slots.get(slot);
    if (!current) return false;
    this.slots.set(slot, { ...current, tagMask });
    return true;
  }

  /** Get the skill assigned to a slot. */
  getSlot(slot: SkillSlot): SkillSlotDef | null {
    return this.slots.get(slot) ?? null;
  }

  /** Get the slot a skill is assigned to, or null. */
  getSlotForSkill(skillId: string): SkillSlot | null {
    return this.skillToSlot.get(skillId) ?? null;
  }

  /** Set the skill level for a skill (from SkillTreeEngine). */
  setSkillLevel(skillId: string, level: number): void {
    this.skillLevel.set(skillId, Math.max(0, level));
  }

  /** Get the skill level. */
  getSkillLevel(skillId: string): number {
    return this.skillLevel.get(skillId) ?? 0;
  }

  /** Attempt to cast the skill in a slot at nowMs. Returns CastResult. */
  castSlot(slot: SkillSlot, nowMs: number, resourcesAvailable = true): CastResult {
    const def = this.slots.get(slot);
    if (!def) return { ok: false, slot, skillId: '', cooldownMs: 0, reason: 'empty_slot' };
    if (!def.skillId) return { ok: false, slot, skillId: '', cooldownMs: 0, reason: 'no_skill' };

    const remaining = def.cooldownMs - (nowMs - def.lastCastAt);
    if (remaining > 0) {
      return { ok: false, slot, skillId: def.skillId, cooldownMs: remaining, reason: 'cooldown' };
    }

    if (def.charges <= 0) {
      return { ok: false, slot, skillId: def.skillId, cooldownMs: remaining, reason: 'no_charges' };
    }

    if (!resourcesAvailable) {
      return { ok: false, slot, skillId: def.skillId, cooldownMs: 0, reason: 'insufficient_resources' };
    }

    const nextCharges = Math.max(0, def.charges - 1);
    const updated: SkillSlotDef = {
      ...def,
      lastCastAt: nowMs,
      charges: nextCharges,
    };
    this.slots.set(slot, updated);
    this.emit('skill_cast', { slot, skillId: def.skillId, at: nowMs });
    return { ok: true, slot, skillId: def.skillId, cooldownMs: def.cooldownMs };
  }

  /**
   * Advance the clock by `dtMs` to `nowMs`. Regenerates charges (1 per cooldownMs)
   * and returns slots whose cooldown just completed.
   */
  update(dtMs: number, nowMs: number): ReadonlyArray<{ slot: SkillSlot; skillId: string }> {
    const ready: Array<{ slot: SkillSlot; skillId: string }> = [];
    if (dtMs <= 0) return ready;

    for (const [slot, def] of this.slots) {
      if (!def.skillId) continue;
      if (def.charges >= def.maxCharges) continue;
      if (def.cooldownMs <= 0) continue;

      const chargesToAdd = Math.floor(dtMs / def.cooldownMs);
      if (chargesToAdd > 0) {
        const newCharges = Math.min(def.maxCharges, def.charges + chargesToAdd);
        const updated: SkillSlotDef = { ...def, charges: newCharges };
        this.slots.set(slot, updated);
        if (newCharges >= def.maxCharges && def.charges < def.maxCharges) {
          ready.push({ slot, skillId: def.skillId });
        }
      }
    }
    return ready;
  }

  /** Whether a slot is on cooldown at nowMs. */
  isOnCooldown(slot: SkillSlot, nowMs: number): boolean {
    const def = this.slots.get(slot);
    if (!def || !def.skillId) return false;
    return nowMs - def.lastCastAt < def.cooldownMs;
  }

  /** Cooldown remaining ms for a slot (0 = ready). */
  cooldownRemaining(slot: SkillSlot, nowMs: number): number {
    const def = this.slots.get(slot);
    if (!def || !def.skillId) return 0;
    return Math.max(0, def.cooldownMs - (nowMs - def.lastCastAt));
  }

  /** All slots snapshot. */
  getSnapshot(nowMs: number): SkillBarSnapshot {
    const slots = [...this.slots.values()];
    const ready = slots.filter((s) => !s.skillId || this.cooldownRemaining(s.slot, nowMs) === 0).length;
    const onCooldown = slots.filter((s) => s.skillId && this.cooldownRemaining(s.slot, nowMs) > 0).length;
    return { slots, readySlots: ready, onCooldownSlots: onCooldown };
  }

  /** Number of assigned skills. */
  get assignedCount(): number {
    let n = 0;
    for (const s of this.slots.values()) if (s.skillId) n += 1;
    return n;
  }

  /** Clear all slots. */
  clearAll(): void {
    for (const slot of SKILL_SLOTS) {
      this.slots.set(slot, {
        slot,
        skillId: null,
        tagMask: 0n,
        cooldownMs: this.config.defaultCooldownMs,
        lastCastAt: -Infinity,
        charges: this.config.defaultMaxCharges,
        maxCharges: this.config.defaultMaxCharges,
      });
    }
    this.skillToSlot.clear();
    this.skillLevel.clear();
  }
}
