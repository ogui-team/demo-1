/**
 * CharacterProgressionService — D2-style character progression.
 *
 * Experience curve (levels 1–99), level-up attribute point awards
 * (5 points per level, spendable on Strength / Dexterity / Vitality / Energy),
 * and derived base pools (HP / Stamina / Mana) that feed directly into
 * EquipmentSlotManager (wearer stats) and DamageCalculator (damage multiplier
 * via Strength/Dexterity).
 *
 * All math is deterministic: caller-supplied XP gains and monotonic time, no
 * Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type AttributeName = 'strength' | 'dexterity' | 'vitality' | 'energy';

export interface AttributePoints {
  strength: number;
  dexterity: number;
  vitality: number;
  energy: number;
}

export interface BaseStats {
  readonly strength: number;
  readonly dexterity: number;
  readonly vitality: number;
  readonly energy: number;
  readonly level: number;
}

export interface DerivedPools {
  readonly health: number;
  readonly stamina: number;
  readonly mana: number;
}

export interface CharacterProgressionSnapshot {
  readonly level: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly unspentAttributePoints: number;
  readonly attributes: AttributePoints;
  readonly pools: DerivedPools;
}

export interface CharacterProgressionOptions {
  /** Starting level (default 1). */
  readonly startLevel?: number;
  /** Starting attribute base per stat (default 15, classic D2). */
  readonly baseAttribute?: number;
  /** Base health pool at level 1 (default 100). */
  readonly baseHealth?: number;
  /** Base mana pool at level 1 (default 100). */
  readonly baseMana?: number;
  /** Base stamina pool at level 1 (default 100). */
  readonly baseStamina?: number;
}

/** Cumulative XP required to reach `level` (level 1 = 0). D2-style cubic curve. */
export function xpRequiredForLevel(level: number): number {
  const lvl = Math.max(1, Math.min(99, level));
  if (lvl <= 1) return 0;
  const n = lvl - 1;
  // Cubic growth with a gentle accelerator so high levels cost meaningfully more.
  return Math.floor(25 * Math.pow(n, 3) * (1 + n * 0.02));
}

/** XP required to advance from `level` to level+1. */
export function xpToNextLevel(level: number): number {
  return xpRequiredForLevel(level + 1) - xpRequiredForLevel(level);
}

export class CharacterProgressionService {
  private level: number;
  private xp: number;
  private unspentAttributePoints: number;
  private attributes: AttributePoints;
  private readonly options: Required<CharacterProgressionOptions>;

  constructor(options: CharacterProgressionOptions = {}) {
    this.options = {
      startLevel: Math.max(1, Math.min(99, options.startLevel ?? 1)),
      baseAttribute: options.baseAttribute ?? 15,
      baseHealth: options.baseHealth ?? 100,
      baseMana: options.baseMana ?? 100,
      baseStamina: options.baseStamina ?? 100,
    };

    this.level = this.options.startLevel;
    this.xp = 0;
    const base = this.options.baseAttribute;
    this.attributes = { strength: base, dexterity: base, vitality: base, energy: base };
    // 5 unspent points per level beyond level 1.
    this.unspentAttributePoints = Math.max(0, (this.level - 1) * 5);
  }

  /** Current character level (1–99). */
  get currentLevel(): number {
    return this.level;
  }

  /** Current accumulated XP. */
  get currentXP(): number {
    return this.xp;
  }

  /** XP required to reach the next level. */
  get xpToNext(): number {
    return xpToNextLevel(this.level);
  }

  /** Unspent attribute points available to allocate. */
  get unspentPoints(): number {
    return this.unspentAttributePoints;
  }

  /** Current attribute values (base + allocated). */
  get currentAttributes(): Readonly<AttributePoints> {
    return { ...this.attributes };
  }

  /** Derived HP / Stamina / Mana pools from attributes and level. */
  get pools(): Readonly<DerivedPools> {
    return this.calculatePools(this.attributes, this.level);
  }

  /** Full progression snapshot. */
  get snapshot(): Readonly<CharacterProgressionSnapshot> {
    return {
      level: this.level,
      xp: this.xp,
      xpToNext: this.xpToNext,
      unspentAttributePoints: this.unspentAttributePoints,
      attributes: this.currentAttributes,
      pools: this.pools,
    };
  }

  /** Wearer stats consumable by EquipmentSlotManager (strength, dexterity, level). */
  get wearerStats(): BaseStats {
    return {
      strength: this.attributes.strength,
      dexterity: this.attributes.dexterity,
      vitality: this.attributes.vitality,
      energy: this.attributes.energy,
      level: this.level,
    };
  }

  /**
   * Award XP. Returns the number of levels gained. Level-ups grant 5 attribute
   * points each and recalculate derived pools.
   */
  addXP(amount: number): number {
    if (!Number.isFinite(amount) || amount < 0) return 0;
    let gained = 0;
    let remaining = amount;
    while (remaining > 0 && this.level < 99) {
      const need = this.xpToNext;
      if (remaining < need) {
        this.xp += remaining;
        remaining = 0;
      } else {
        remaining -= need;
        this.xp = 0;
        this.levelUp();
        gained += 1;
      }
    }
    // Cap XP at level 99 requirement (no overflow beyond max level).
    if (this.level >= 99) this.xp = 0;
    return gained;
  }

  /**
   * Allocate one unspent attribute point to `attribute`. Returns true on
   * success, false when no points remain or the attribute is unknown.
   */
  allocateAttribute(attribute: AttributeName): boolean {
    if (this.unspentAttributePoints <= 0) return false;
    if (!(attribute in this.attributes)) return false;
    this.attributes[attribute] += 1;
    this.unspentAttributePoints -= 1;
    return true;
  }

  /** Allocate `count` points to `attribute`. Returns the number actually allocated. */
  allocateAttributes(attribute: AttributeName, count: number): number {
    let allocated = 0;
    for (let i = 0; i < count && this.unspentAttributePoints > 0; i += 1) {
      if (this.allocateAttribute(attribute)) allocated += 1;
    }
    return allocated;
  }

  /** Respec: refund all allocated attributes back into unspent points, keeping base values. */
  respec(): void {
    const base = this.options.baseAttribute;
    const allocatedTotal =
      (this.attributes.strength - base) +
      (this.attributes.dexterity - base) +
      (this.attributes.vitality - base) +
      (this.attributes.energy - base);
    this.attributes = { strength: base, dexterity: base, vitality: base, energy: base };
    this.unspentAttributePoints += Math.max(0, allocatedTotal);
  }

  /**
   * Set the character level directly (e.g. from a save). Recomputes unspent
   * points as 5 * (level - 1) minus already-allocated points. XP is set to the
   * cumulative requirement for that level.
   */
  setLevel(level: number): void {
    const newLevel = Math.max(1, Math.min(99, level));
    if (newLevel === this.level) return;
    const totalPoints = Math.max(0, (newLevel - 1) * 5);
    const allocatedTotal =
      (this.attributes.strength - this.options.baseAttribute) +
      (this.attributes.dexterity - this.options.baseAttribute) +
      (this.attributes.vitality - this.options.baseAttribute) +
      (this.attributes.energy - this.options.baseAttribute);
    this.level = newLevel;
    this.xp = xpRequiredForLevel(newLevel);
    this.unspentAttributePoints = Math.max(0, totalPoints - Math.max(0, allocatedTotal));
  }

  /** Direct XP set (for save/load). Clamped to level 99. */
  setXP(xp: number): void {
    this.xp = Math.max(0, Math.floor(xp));
    this.reconcileLevelFromXP();
  }

  /** Recalculate derived pools from given attributes + level (pure). */
  calculatePools(attrs: AttributePoints, lvl: number): DerivedPools {
    const health =
      this.options.baseHealth +
      attrs.vitality * 2 +
      lvl * 4 +
      Math.floor(lvl * 0.5 * attrs.vitality);
    const mana =
      this.options.baseMana +
      attrs.energy * 2 +
      lvl * 2 +
      Math.floor(lvl * 0.5 * attrs.energy);
    const stamina =
      this.options.baseStamina +
      attrs.vitality +
      lvl * 2;
    return {
      health: Math.floor(health),
      stamina: Math.floor(stamina),
      mana: Math.floor(mana),
    };
  }

  /** Damage-relevant stat summary for DamageCalculator / ability gates. */
  get damageStats(): {
    readonly strength: number;
    readonly dexterity: number;
    readonly level: number;
  } {
    return {
      strength: this.attributes.strength,
      dexterity: this.attributes.dexterity,
      level: this.level,
    };
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private levelUp(): void {
    this.level += 1;
    this.unspentAttributePoints += 5;
  }

  private reconcileLevelFromXP(): void {
    let newLevel = 1;
    for (let l = 99; l >= 1; l -= 1) {
      if (this.xp >= xpRequiredForLevel(l)) {
        newLevel = l;
        break;
      }
    }
    if (newLevel !== this.level) {
      const totalPoints = Math.max(0, (newLevel - 1) * 5);
      const allocatedTotal =
        (this.attributes.strength - this.options.baseAttribute) +
        (this.attributes.dexterity - this.options.baseAttribute) +
        (this.attributes.vitality - this.options.baseAttribute) +
        (this.attributes.energy - this.options.baseAttribute);
      this.level = newLevel;
      this.unspentAttributePoints = Math.max(0, totalPoints - Math.max(0, allocatedTotal));
    }
  }
}
