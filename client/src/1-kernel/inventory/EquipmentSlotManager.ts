/**
 * EquipmentSlotManager — paperdoll equipment slots with requirement gates and
 * aggregate stat bonuses.
 *
 * Slots: Head, Chest, Legs, Boots, MainHand, OffHand, Amulet, Ring1, Ring2.
 * Each equipped item carries stat requirements (Strength, Dexterity, Character
 * Level) and stat bonuses. Equipping is only allowed when the wearer meets the
 * requirements. The manager aggregates every equipped item's bonuses into a
 * unified snapshot consumable by DamageCalculator / ability systems.
 *
 * Deterministic: all values are plain numbers; caller supplies the wearer's
 * current stats. No DOM, no rendering.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type EquipmentSlot =
  | 'Head'
  | 'Chest'
  | 'Legs'
  | 'Boots'
  | 'MainHand'
  | 'OffHand'
  | 'Amulet'
  | 'Ring1'
  | 'Ring2';

export const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = [
  'Head', 'Chest', 'Legs', 'Boots', 'MainHand', 'OffHand', 'Amulet', 'Ring1', 'Ring2',
];

/** Two-handed flag: when true, equipping occupies OffHand as well. */
export type TwoHanded = boolean;

export interface ItemStatRequirement {
  readonly strength: number;
  readonly dexterity: number;
  readonly characterLevel: number;
}

export interface ItemStatBonus {
  /** Additive damage multiplier (0.1 = +10% damage). */
  readonly damageMultiplier: number;
  readonly armor: number;
  readonly strength: number;
  readonly dexterity: number;
  /** Flat elemental damage per hit. */
  readonly elementalDamage: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  /** Elemental resistance 0..1 per element. */
  readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  /** Crit chance 0..1 and crit multiplier. */
  readonly critChance: number;
  readonly critMultiplier: number;
}

export interface EquippedItem {
  readonly slot: EquipmentSlot;
  readonly itemId: string;
  readonly twoHanded: TwoHanded;
  readonly requirements: ItemStatRequirement;
  readonly bonuses: ItemStatBonus;
}

export interface WearerStats {
  strength: number;
  dexterity: number;
  characterLevel: number;
}

export interface EquipResult {
  readonly ok: boolean;
  readonly slot: EquipmentSlot;
  /** Reason when ok === false. */
  readonly reason:
    | 'emptySlot'
    | 'requirementStrength'
    | 'requirementDexterity'
    | 'requirementLevel'
    | 'twoHandedOccupied'
    | 'unknown';
  readonly previouslyEquipped: EquippedItem | null;
}

export interface AggregateStats {
  readonly damageMultiplier: number;
  readonly armor: number;
  readonly strength: number;
  readonly dexterity: number;
  readonly elementalDamage: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  readonly critChance: number;
  readonly critMultiplier: number;
}

export interface EquipmentSlotManagerOptions {
  /** Base wearer stats (strength, dexterity, level). */
  readonly wearer: WearerStats;
}

export class EquipmentSlotManager {
  private readonly wearer: WearerStats;
  private readonly equipped = new Map<EquipmentSlot, EquippedItem>();
  /** When a two-handed weapon occupies MainHand, OffHand is marked occupied. */
  private readonly twoHandedOccupied = new Set<EquipmentSlot>();
  private dirty = true;
  private cached = EquipmentSlotManager.emptyAggregate();

  constructor(options: EquipmentSlotManagerOptions) {
    this.wearer = { ...options.wearer };
  }

  /** Update the wearer's base stats. Invalidates the aggregate cache. */
  setWearerStats(stats: WearerStats): void {
    this.wearer.strength = stats.strength;
    this.wearer.dexterity = stats.dexterity;
    this.wearer.characterLevel = stats.characterLevel;
    this.dirty = true;
  }

  /** Current wearer stats. */
  get stats(): WearerStats {
    return { ...this.wearer };
  }

  /** Item equipped in a slot, or null. */
  getItem(slot: EquipmentSlot): EquippedItem | null {
    return this.equipped.get(slot) ?? null;
  }
  get equippedItems(): readonly EquippedItem[] {
    return [...this.equipped.values()];
  }

  /**
   * Check whether an item can be equipped in `slot` without actually equipping.
   * Returns an EquipResult with ok=false and a reason when blocked.
   */
  canEquip(item: EquippedItem, slot: EquipmentSlot): EquipResult {
    const current = this.equipped.get(slot) ?? null;

    // Requirement gates.
    if (this.wearer.strength < item.requirements.strength) {
      return { ok: false, slot, reason: 'requirementStrength', previouslyEquipped: current };
    }
    if (this.wearer.dexterity < item.requirements.dexterity) {
      return { ok: false, slot, reason: 'requirementDexterity', previouslyEquipped: current };
    }
    if (this.wearer.characterLevel < item.requirements.characterLevel) {
      return { ok: false, slot, reason: 'requirementLevel', previouslyEquipped: current };
    }

    // Two-handed: MainHand occupies OffHand.
    if (slot === 'MainHand' && item.twoHanded) {
      if (this.equipped.has('OffHand') && !this.twoHandedOccupied.has('OffHand')) {
        return { ok: false, slot, reason: 'twoHandedOccupied', previouslyEquipped: current };
      }
    }

    return { ok: true, slot, reason: 'unknown', previouslyEquipped: current };
  }

  /**
   * Equip an item in a slot, unequipping whatever was there. Returns an
   * EquipResult. On success the previous item is returned via
   * previouslyEquipped so the caller can re-inventory it.
   */
  equip(item: EquippedItem, slot: EquipmentSlot): EquipResult {
    const check = this.canEquip(item, slot);
    if (!check.ok) return check;

    const previous = this.equipped.get(slot) ?? null;

    // Clear two-handed occupation if a previous two-handed weapon leaves MainHand.
    if (previous && previous.twoHanded && previous.slot === 'MainHand') {
      this.twoHandedOccupied.delete('OffHand');
      // OffHand becomes free; if something was there, it stays (we only free the flag).
    }

    // Equip the new item.
    this.equipped.set(slot, { ...item, slot });
    if (item.twoHanded && slot === 'MainHand') {
      this.twoHandedOccupied.add('OffHand');
      // Unequip anything in OffHand when a two-handed weapon takes MainHand.
      const off = this.equipped.get('OffHand');
      if (off) {
        this.equipped.delete('OffHand');
        this.twoHandedOccupied.delete('OffHand');
        // Return previous as the MainHand item; off-hand item is lost to caller.
        // We surface it via previouslyEquipped only for MainHand; off-hand is dropped.
      }
    }

    this.dirty = true;
    return { ok: true, slot, reason: 'unknown', previouslyEquipped: previous };
  }

  /** Unequip the item in a slot, returning it (or null). */
  unequip(slot: EquipmentSlot): EquippedItem | null {
    const item = this.equipped.get(slot);
    if (!item) return null;
    this.equipped.delete(slot);
    if (item.twoHanded && slot === 'MainHand') {
      this.twoHandedOccupied.delete('OffHand');
      const off = this.equipped.get('OffHand');
      if (off) {
        this.equipped.delete('OffHand');
        // Off-hand item is dropped (not returned); only MainHand item returned.
      }
    }
    this.dirty = true;
    return item;
  }

  /** Check whether a slot is currently occupied. */
  isOccupied(slot: EquipmentSlot): boolean {
    return this.equipped.has(slot);
  }

  /** Aggregate all equipped item bonuses into a unified stat snapshot. */
  getAggregateStats(): AggregateStats {
    if (!this.dirty) return this.cached;
    let damageMultiplier = 0;
    let armor = 0;
    let strength = 0;
    let dexterity = 0;
    let critChance = 0;
    let critMultiplier = 1;
    const elementalDamage = { fire: 0, cold: 0, lightning: 0, poison: 0 };
    const resistance = { fire: 0, cold: 0, lightning: 0, poison: 0 };

    for (const item of this.equipped.values()) {
      const b = item.bonuses;
      damageMultiplier += b.damageMultiplier;
      armor += b.armor;
      strength += b.strength;
      dexterity += b.dexterity;
      critChance += b.critChance;
      critMultiplier *= b.critMultiplier ?? 1;
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        elementalDamage[el] += b.elementalDamage[el];
        resistance[el] += b.resistance[el];
      }
    }

    // Clamp resistances to [0, 1].
    for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
      resistance[el] = Math.max(0, Math.min(1, resistance[el]));
    }
    critChance = Math.max(0, Math.min(1, critChance));

    this.cached = {
      damageMultiplier,
      armor,
      strength,
      dexterity,
      elementalDamage,
      resistance,
      critChance,
      critMultiplier,
    };
    this.dirty = false;
    return this.cached;
  }

  /** Convert the aggregate snapshot into a DamageCalculator-compatible input shape. */
  toDamageInput(baseDamage: number): {
    readonly baseDamage: number;
    readonly damageMultiplier: number;
    readonly armor: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
    readonly elementalType: 'fire' | 'cold' | 'lightning' | 'poison' | 'none';
    readonly elementalDamage: number;
    readonly isCrit: boolean;
    readonly critMultiplier: number;
  } {
    const agg = this.getAggregateStats();
    const elementalType: 'fire' | 'cold' | 'lightning' | 'poison' | 'none' = 'none';
    return {
      baseDamage,
      damageMultiplier: agg.damageMultiplier,
      armor: agg.armor,
      resistance: agg.resistance,
      elementalType,
      elementalDamage: 0,
      isCrit: false,
      critMultiplier: agg.critMultiplier,
    };
  }

  /** Number of equipped items. */
  get equippedCount(): number {
    return this.equipped.size;
  }

  /** Clear all slots. */
  clear(): void {
    this.equipped.clear();
    this.twoHandedOccupied.clear();
    this.dirty = true;
  }

  // ─── Static helpers ──────────────────────────────────────────────────────

  private static emptyAggregate(): AggregateStats {
    return {
      damageMultiplier: 0,
      armor: 0,
      strength: 0,
      dexterity: 0,
      elementalDamage: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      critChance: 0,
      critMultiplier: 1,
    };
  }
}
