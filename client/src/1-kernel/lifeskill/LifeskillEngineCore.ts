// File: client/src/1-kernel/lifeskill/LifeskillEngineCore.ts
// Phase 3 & 4 — RP Lifeskills / Professions Engine.
//
// RP Professions: Merchant, Blacksmith, Peasant, Guard. Each profession has
// independent XP progression, recipe/ability unlocks, and passive stat bonuses
// (strength, dexterity, vitality, energy, damage multiplier, resistances).
//
// Pure data; no DOM, no UI. All XP gains and unlocks are deterministic.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type ProfessionId = 'merchant' | 'blacksmith' | 'peasant' | 'guard';

export interface ProfessionStatBonus {
  readonly strength: number;
  readonly dexterity: number;
  readonly vitality: number;
  readonly energy: number;
  /** Additive damage multiplier (0.1 = +10%). */
  readonly damageMultiplier: number;
  /** Elemental resistance 0..1 per element. */
  readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
}

export interface RecipeUnlock {
  readonly recipeId: string;
  readonly requiredProfession: ProfessionId;
  readonly requiredLevel: number;
  readonly requiredPoints?: number;
}

export interface ProfessionDef {
  readonly id: ProfessionId;
  readonly name: string;
  readonly description: string;
  /** XP per level curve base. */
  readonly xpBase: number;
  /** Max level. Default 99. */
  readonly maxLevel: number;
  /** Passive stat bonuses at level 1. */
  readonly baseStats: ProfessionStatBonus;
  /** Bonus per level (added on top of baseStats). */
  readonly perLevelBonus: ProfessionStatBonus;
  /** Recipes unlocked at given levels. */
  readonly unlocks: ReadonlyArray<RecipeUnlock>;
}

export interface ProfessionSnapshot {
  readonly professionId: ProfessionId;
  readonly level: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly unlockedRecipes: ReadonlyArray<string>;
  readonly statBonus: ProfessionStatBonus;
}

export interface LifeskillEngineOptions {
  /** Tag system for binding profession tags. */
  readonly tagSystem: GameplayTagSystem;
}

export class LifeskillEngineCore {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly professions = new Map<ProfessionId, ProfessionDef>();
  private readonly levels = new Map<ProfessionId, number>();
  private readonly xp = new Map<ProfessionId, number>();
  private readonly unlockedRecipes = new Map<ProfessionId, Set<string>>();

  constructor(options: LifeskillEngineOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = options.tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.registerDefaults();
  }

  /** Subscribe to profession events (leveled, recipe_unlocked). */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a profession event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a profession definition. */
  registerProfession(def: ProfessionDef): void {
    this.professions.set(def.id, def);
    if (!this.levels.has(def.id)) {
      this.levels.set(def.id, 1);
      this.xp.set(def.id, 0);
      this.unlockedRecipes.set(def.id, new Set());
    }
  }

  /** Get a profession definition. */
  getProfession(id: ProfessionId): ProfessionDef | null {
    return this.professions.get(id) ?? null;
  }

  /** All registered professions. */
  get allProfessions(): ReadonlyArray<ProfessionDef> {
    return [...this.professions.values()];
  }

  /** Get a profession snapshot. */
  getSnapshot(id: ProfessionId): ProfessionSnapshot | null {
    const def = this.professions.get(id);
    if (!def) return null;
    const level = this.levels.get(id) ?? 1;
    const currentXP = this.xp.get(id) ?? 0;
    const xpToNext = xpRequiredForLevel(level + 1, def.xpBase) - currentXP;
    const unlocked = this.unlockedRecipes.get(id) ?? new Set();
    return {
      professionId: id,
      level,
      xp: currentXP,
      xpToNext: Math.max(0, xpToNext),
      unlockedRecipes: [...unlocked],
      statBonus: this.computeStatBonus(def, level),
    };
  }

  /** Compute aggregate stat bonus across all professions at current levels. */
  getAggregateStatBonus(): ProfessionStatBonus {
    let strength = 0;
    let dexterity = 0;
    let vitality = 0;
    let energy = 0;
    let damageMultiplier = 0;
    const resistance = { fire: 0, cold: 0, lightning: 0, poison: 0 };
    for (const [id, def] of this.professions) {
      const level = this.levels.get(id) ?? 1;
      const bonus = this.computeStatBonus(def, level);
      strength += bonus.strength;
      dexterity += bonus.dexterity;
      vitality += bonus.vitality;
      energy += bonus.energy;
      damageMultiplier += bonus.damageMultiplier;
      for (const el of ['fire', 'cold', 'lightning', 'poison'] as const) {
        resistance[el] += bonus.resistance[el];
      }
    }
    return { strength, dexterity, vitality, energy, damageMultiplier, resistance };
  }

  /**
   * Grant XP to a profession. Returns the number of levels gained and any
   * newly unlocked recipe ids.
   */
  grantXP(id: ProfessionId, amount: number, nowMs = 0): {
    readonly levelsGained: number;
    readonly newUnlocks: ReadonlyArray<string>;
  } {
    const def = this.professions.get(id);
    if (!def) return { levelsGained: 0, newUnlocks: [] };
    if (amount <= 0) return { levelsGained: 0, newUnlocks: [] };

    let level = this.levels.get(id) ?? 1;
    let currentXP = this.xp.get(id) ?? 0;
    let levelsGained = 0;
    const newUnlocks: string[] = [];

    let remaining = amount;
    while (remaining > 0 && level < def.maxLevel) {
      const need = xpRequiredForLevel(level + 1, def.xpBase) - currentXP;
      if (remaining < need) {
        currentXP += remaining;
        remaining = 0;
      } else {
        remaining -= need;
        currentXP = 0;
        level += 1;
        levelsGained += 1;
        // Unlock recipes at this level.
        for (const unlock of def.unlocks) {
          if (unlock.requiredLevel === level && !this.unlockedRecipes.get(id)!.has(unlock.recipeId)) {
            this.unlockedRecipes.get(id)!.add(unlock.recipeId);
            newUnlocks.push(unlock.recipeId);
          }
        }
      }
    }
    if (level >= def.maxLevel) currentXP = 0;

    this.levels.set(id, level);
    this.xp.set(id, currentXP);

    this.emit('profession_leveled', { professionId: id, level, xp: currentXP, newUnlocks, at: nowMs });

    return { levelsGained, newUnlocks };
  }

  /** Whether a recipe is unlocked for a profession. */
  isRecipeUnlocked(professionId: ProfessionId, recipeId: string): boolean {
    return this.unlockedRecipes.get(professionId)?.has(recipeId) ?? false;
  }

  /** Set XP directly (save/load). */
  setXP(id: ProfessionId, xp: number): void {
    const def = this.professions.get(id);
    if (!def) return;
    this.xp.set(id, Math.max(0, xp));
    // Reconcile level.
    let level = 1;
    for (let l = def.maxLevel; l >= 1; l -= 1) {
      if (xp >= xpRequiredForLevel(l, def.xpBase)) {
        level = l;
        break;
      }
    }
    this.levels.set(id, level);
    // Recompute unlocks.
    const unlocked = new Set<string>();
    for (const unlock of def.unlocks) {
      if (level >= unlock.requiredLevel) unlocked.add(unlock.recipeId);
    }
    this.unlockedRecipes.set(id, unlocked);
  }

  /** Aggregate tag mask for active profession bonuses (per-profession tag). */
  get professionTagMask(): TagMask {
    return this.tagSystem.combine(
      ...[...this.professions.keys()].map((p) => this.tagSystem.tagToMask(`prof_${p}`)),
    );
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private registerDefaults(): void {
    const baseStats: ProfessionStatBonus = {
      strength: 0,
      dexterity: 0,
      vitality: 0,
      energy: 0,
      damageMultiplier: 0,
      resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
    };

    this.registerProfession({
      id: 'merchant',
      name: 'Merchant',
      description: 'Trade, barter, and stall management.',
      xpBase: 100,
      maxLevel: 99,
      baseStats: { ...baseStats, vitality: 2 },
      perLevelBonus: {
        strength: 0,
        dexterity: 0,
        vitality: 0.1,
        energy: 0,
        damageMultiplier: 0,
        resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      },
      unlocks: [
        { recipeId: 'stall_deploy', requiredProfession: 'merchant', requiredLevel: 1 },
        { recipeId: 'bulk_buy', requiredProfession: 'merchant', requiredLevel: 10 },
        { recipeId: 'tax_exemption', requiredProfession: 'merchant', requiredLevel: 25 },
      ],
    });

    this.registerProfession({
      id: 'blacksmith',
      name: 'Blacksmith',
      description: 'Weapon and armor repair, socket crafting.',
      xpBase: 120,
      maxLevel: 99,
      baseStats: { ...baseStats, strength: 3 },
      perLevelBonus: {
        strength: 0.15,
        dexterity: 0,
        vitality: 0.05,
        energy: 0,
        damageMultiplier: 0,
        resistance: { fire: 0.01, cold: 0, lightning: 0, poison: 0 },
      },
      unlocks: [
        { recipeId: 'repair_item', requiredProfession: 'blacksmith', requiredLevel: 1 },
        { recipeId: 'socket_add', requiredProfession: 'blacksmith', requiredLevel: 15 },
        { recipeId: 'weapon_temper', requiredProfession: 'blacksmith', requiredLevel: 30 },
      ],
    });

    this.registerProfession({
      id: 'peasant',
      name: 'Peasant',
      description: 'Gathering, farming, and basic crafting.',
      xpBase: 80,
      maxLevel: 99,
      baseStats: { ...baseStats, vitality: 2 },
      perLevelBonus: {
        strength: 0.05,
        dexterity: 0.05,
        vitality: 0.1,
        energy: 0,
        damageMultiplier: 0,
        resistance: { fire: 0, cold: 0, lightning: 0, poison: 0 },
      },
      unlocks: [
        { recipeId: 'gather_herb', requiredProfession: 'peasant', requiredLevel: 1 },
        { recipeId: 'farm_crop', requiredProfession: 'peasant', requiredLevel: 5 },
        { recipeId: 'basic_cook', requiredProfession: 'peasant', requiredLevel: 10 },
      ],
    });

    this.registerProfession({
      id: 'guard',
      name: 'Guard',
      description: 'Town defense, arrest, and bounty enforcement.',
      xpBase: 110,
      maxLevel: 99,
      baseStats: { ...baseStats, strength: 2, vitality: 2 },
      perLevelBonus: {
        strength: 0.1,
        dexterity: 0,
        vitality: 0.1,
        energy: 0,
        damageMultiplier: 0,
        resistance: { fire: 0, cold: 0.01, lightning: 0, poison: 0 },
      },
      unlocks: [
        { recipeId: 'arrest', requiredProfession: 'guard', requiredLevel: 1 },
        { recipeId: 'bounty_collect', requiredProfession: 'guard', requiredLevel: 5 },
        { recipeId: 'guard_aura', requiredProfession: 'guard', requiredLevel: 20 },
      ],
    });
  }

  private computeStatBonus(def: ProfessionDef, level: number): ProfessionStatBonus {
    const levelsBeyond = Math.max(0, level - 1);
    return {
      strength: def.baseStats.strength + def.perLevelBonus.strength * levelsBeyond,
      dexterity: def.baseStats.dexterity + def.perLevelBonus.dexterity * levelsBeyond,
      vitality: def.baseStats.vitality + def.perLevelBonus.vitality * levelsBeyond,
      energy: def.baseStats.energy + def.perLevelBonus.energy * levelsBeyond,
      damageMultiplier: def.baseStats.damageMultiplier + def.perLevelBonus.damageMultiplier * levelsBeyond,
      resistance: {
        fire: def.baseStats.resistance.fire + def.perLevelBonus.resistance.fire * levelsBeyond,
        cold: def.baseStats.resistance.cold + def.perLevelBonus.resistance.cold * levelsBeyond,
        lightning: def.baseStats.resistance.lightning + def.perLevelBonus.resistance.lightning * levelsBeyond,
        poison: def.baseStats.resistance.poison + def.perLevelBonus.resistance.poison * levelsBeyond,
      },
    };
  }
}

/** XP required to reach `level` (level 1 = 0). Linear-quadratic curve. */
export function xpRequiredForLevel(level: number, xpBase: number): number {
  const lvl = Math.max(1, level);
  if (lvl <= 1) return 0;
  const n = lvl - 1;
  return Math.floor(xpBase * n * (1 + n * 0.1));
}
