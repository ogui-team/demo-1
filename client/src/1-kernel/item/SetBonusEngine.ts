// File: client/src/1-kernel/item/SetBonusEngine.ts
// Phase 3 & 4 — Diablo-style Set Item Bonus Engine.
//
// Calculates active set pieces equipped, triggers partial/full set bonuses,
// feeds DamageCalculator (damage multiplier, resistances) and GameplayTagSystem
// (set bonus tags like 'SetBonus_2pc', 'SetBonus_4pc').
//
// Pure data; no DOM, no UI. Deterministic given equipped set pieces.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { DamageCalculator } from '../gameplay/DamageCalculator';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type SetId = string;
export type SetPieceSlot = 'helm' | 'chest' | 'gloves' | 'boots' | 'belt' | 'amulet' | 'ring' | 'weapon' | 'shield';

export interface SetPieceDef {
  readonly setId: SetId;
  readonly itemId: string;
  readonly slot: SetPieceSlot;
  readonly name: string;
}

export interface SetBonusTier {
  readonly piecesRequired: number; // 2, 3, 4, 5, 6
  readonly name: string;
  readonly damageMultiplier: number;
  readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  readonly tag: string; // e.g. 'SetBonus_2pc'
}

export interface ItemSetDef {
  readonly setId: SetId;
  readonly name: string;
  readonly pieces: ReadonlyArray<SetPieceDef>;
  readonly tiers: ReadonlyArray<SetBonusTier>;
}

export interface EquippedSetPiece {
  readonly setId: SetId;
  readonly itemId: string;
  readonly slot: SetPieceSlot;
}

export interface SetBonusSnapshot {
  readonly setId: SetId;
  readonly setName: string;
  readonly piecesEquipped: number;
  readonly piecesRequiredForFull: number;
  readonly activeTiers: ReadonlyArray<number>; // tier indices that are active
  readonly damageMultiplier: number;
  readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  readonly tagMask: TagMask;
}

export interface SetBonusEngineOptions {
  readonly tagSystem: GameplayTagSystem;
  readonly damageCalculator?: DamageCalculator;
}

export class SetBonusEngine {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly damageCalc: DamageCalculator | null;
  private readonly sets = new Map<SetId, ItemSetDef>();
  private readonly equipped = new Map<string, EquippedSetPiece>(); // itemId -> equipped piece

  constructor(options: SetBonusEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.damageCalc = options.damageCalculator ?? null;
  }

  /** Subscribe to set bonus events (set_completed, tier_activated). */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a set bonus event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register an item set definition. */
  registerSet(def: ItemSetDef): void {
    this.sets.set(def.setId, def);
  }

  /** Get a set definition. */
  getSet(setId: SetId): ItemSetDef | null {
    return this.sets.get(setId) ?? null;
  }

  /** All registered sets. */
  get allSets(): ReadonlyArray<ItemSetDef> {
    return [...this.sets.values()];
  }

  /** Equip a set piece. Returns the snapshot after equipping. */
  equipPiece(piece: EquippedSetPiece): SetBonusSnapshot {
    this.equipped.set(piece.itemId, piece);
    return this.computeSnapshot(piece.setId);
  }

  /** Unequip a set piece by item id. */
  unequipItem(itemId: string): SetId | null {
    const piece = this.equipped.get(itemId);
    if (!piece) return null;
    const setId = piece.setId;
    this.equipped.delete(itemId);
    return setId;
  }

  /** Check if a specific item is equipped as a set piece. */
  isEquipped(itemId: string): boolean {
    return this.equipped.has(itemId);
  }

  /** Get equipped piece for an item. */
  getEquippedPiece(itemId: string): EquippedSetPiece | null {
    return this.equipped.get(itemId) ?? null;
  }

  /** All equipped set pieces. */
  get allEquipped(): ReadonlyArray<EquippedSetPiece> {
    return [...this.equipped.values()];
  }

  /** Compute the active set bonus snapshot for a set. */
  computeSnapshot(setId: SetId): SetBonusSnapshot {
    const def = this.sets.get(setId);
    if (!def) {
      return {
        setId,
        setName: '',
        piecesEquipped: 0,
        piecesRequiredForFull: 0,
        activeTiers: [],
        damageMultiplier: 0,
        resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
        tagMask: 0n,
      };
    }

    // Count equipped pieces per slot (a set may require specific slots, but we
    // count any equipped piece belonging to this set).
    let piecesEquipped = 0;
    const equippedSlots = new Set<SetPieceSlot>();
    for (const piece of this.equipped.values()) {
      if (piece.setId === setId) {
        piecesEquipped += 1;
        equippedSlots.add(piece.slot);
      }
    }

    // Determine active tiers (sorted by piecesRequired ascending).
    const tiers = [...def.tiers].sort((a, b) => a.piecesRequired - b.piecesRequired);
    const activeTierIndices: number[] = [];
    let damageMultiplier = 0;
    const resistance = { fire: 0, cold: 0, lightning: 0, poison: 0 };
    let tagMask = 0n;

    for (let i = 0; i < tiers.length; i += 1) {
      const tier = tiers[i];
      if (piecesEquipped >= tier.piecesRequired) {
        activeTierIndices.push(i);
        damageMultiplier += tier.damageMultiplier;
        for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
          resistance[el] += tier.resistance[el];
        }
        tagMask = this.tagSystem.combine(tagMask, this.tagSystem.tagToMask(tier.tag));
      }
    }

    // Clamp resistances.
    for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
      resistance[el] = Math.max(0, Math.min(1, resistance[el]));
    }

    return {
      setId,
      setName: def.name,
      piecesEquipped,
      piecesRequiredForFull: def.pieces.length,
      activeTiers: activeTierIndices,
      damageMultiplier,
      resistance,
      tagMask,
    };
  }

  /** Compute snapshots for all sets with at least one equipped piece. */
  computeAllSnapshots(): ReadonlyArray<SetBonusSnapshot> {
    const setIds = new Set<string>();
    for (const piece of this.equipped.values()) setIds.add(piece.setId);
    const out: SetBonusSnapshot[] = [];
    for (const setId of setIds) out.push(this.computeSnapshot(setId));
    return out;
  }

  /** Aggregate damage multiplier bonus across all active set bonuses. */
  getAggregateDamageMultiplier(): number {
    let total = 0;
    for (const setId of this.sets.keys()) {
      total += this.computeSnapshot(setId).damageMultiplier;
    }
    return total;
  }

  /** Aggregate resistance across all active set bonuses. */
  getAggregateResistance(): Record<'fire' | 'cold' | 'lightning' | 'poison', number> {
    const res = { fire: 0, cold: 0, lightning: 0, poison: 0 };
    for (const setId of this.sets.keys()) {
      const snap = this.computeSnapshot(setId);
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        res[el] += snap.resistance[el];
      }
    }
    for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
      res[el] = Math.max(0, Math.min(1, res[el]));
    }
    return res;
  }

  /** Aggregate tag mask across all active set bonuses. */
  getAggregateTagMask(): TagMask {
    let mask = 0n;
    for (const setId of this.sets.keys()) {
      mask = this.tagSystem.combine(mask, this.computeSnapshot(setId).tagMask);
    }
    return mask;
  }

  /** Apply active set bonuses to a DamageInput (mutates a copy). */
  applyToDamageInput(input: {
    readonly baseDamage: number;
    readonly damageMultiplier: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  }): {
    readonly baseDamage: number;
    readonly damageMultiplier: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  } {
    return {
      baseDamage: input.baseDamage,
      damageMultiplier: input.damageMultiplier + this.getAggregateDamageMultiplier(),
      resistance: this.getAggregateResistance(),
    };
  }

  /** Clear all equipped pieces. */
  clearAll(): void {
    this.equipped.clear();
  }
}

/** Build a set piece definition. */
export function makeSetPiece(def: {
  readonly setId: SetId;
  readonly itemId: string;
  readonly slot: SetPieceSlot;
  readonly name: string;
}): SetPieceDef {
  return { setId: def.setId, itemId: def.itemId, slot: def.slot, name: def.name };
}

/** Build a set bonus tier. */
export function makeSetBonusTier(def: {
  readonly piecesRequired: number;
  readonly name: string;
  readonly damageMultiplier?: number;
  readonly resistance?: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  readonly tag: string;
}): SetBonusTier {
  return {
    piecesRequired: def.piecesRequired,
    name: def.name,
    damageMultiplier: def.damageMultiplier ?? 0,
    resistance: def.resistance ?? { fire: 0, cold: 0, lightning: 0, poison: 0 },
    tag: def.tag,
  };
}

/** Build an item set definition. */
export function makeItemSet(def: {
  readonly setId: SetId;
  readonly name: string;
  readonly pieces: ReadonlyArray<SetPieceDef>;
  readonly tiers: ReadonlyArray<SetBonusTier>;
}): ItemSetDef {
  return { setId: def.setId, name: def.name, pieces: [...def.pieces], tiers: [...def.tiers] };
}
