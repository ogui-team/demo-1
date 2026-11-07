/**
 * LootTableManager — weighted loot drop tables.
 *
 * Defines drop tables keyed by source kind ('normal' | 'magic' | 'rare' |
 * 'unique' | 'chest'). Each entry has a weight, a level range, a tier filter,
 * and a chance to drop a weapon vs armor vs gold vs gem. Generation is fully
 * deterministic via `WorldSeed` / `SeededRNG`, integrating
 * `ModularWeaponGenerator` (weapons) and `ItemSocketGemSystem` (gems/sockets).
 *
 * Drops are returned as `LootDrop` descriptors (item id, tier, kind, level,
 * socket count, gem inserts) — the caller owns persistence/inventory placement.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';
import { ModularWeaponGenerator, type WeaponDef, type WeaponTier, type WeaponKind } from '../gameplay/ModularWeaponGenerator';
import { ItemSocketGemSystem, type GemDef } from '../inventory/ItemSocketGemSystem';

export type MonsterQuality = 'normal' | 'magic' | 'rare' | 'unique';
export type LootSource = MonsterQuality | 'chest';

export interface LootEntry {
  /** Entry id. */
  readonly id: string;
  /** Drop weight — higher = more likely relative to other entries in the table. */
  readonly weight: number;
  /** Min/max character/monster level this entry applies to. */
  readonly minLevel: number;
  readonly maxLevel: number;
  /** Allowed item tiers for this entry. */
  readonly tiers: ReadonlyArray<WeaponTier>;
  /** Chance (0..1) the drop is a weapon vs armor/gem/gold. */
  readonly weaponChance: number;
  /** Chance (0..1) the drop carries sockets. */
  readonly socketChance: number;
  /** Chance (0..1) the drop carries a gem insert. */
  readonly gemChance: number;
  /** Gold amount (min, max) when this entry is gold. */
  readonly goldRange: [number, number];
}

export interface LootDrop {
  readonly source: LootSource;
  readonly level: number;
  /** 'weapon' | 'armor' | 'gem' | 'gold'. */
  readonly kind: 'weapon' | 'armor' | 'gem' | 'gold';
  /** Gold amount when kind === 'gold'. */
  readonly gold?: number;
  /** Generated weapon when kind === 'weapon' or 'armor'. */
  readonly weapon?: WeaponDef;
  /** Socket count assigned to the item. */
  readonly socketCount?: number;
  /** Gem ids inserted (when kind has gems). */
  readonly gemIds?: ReadonlyArray<string>;
}

export interface LootTableOptions {
  /** WorldSeed domain kind for loot draws. Default 'loot'. */
  readonly seedKind?: WorldSeedKind;
  /** Index offset for loot RNG streams (shards drops across sources). */
  readonly indexOffset?: number;
}

export interface GenerateLootOptions {
  readonly source: LootSource;
  readonly level: number;
  readonly monsterQuality?: MonsterQuality;
  /** Number of drop attempts (rolls). Default 1. */
  readonly rolls?: number;
  /** Whether to force at least one drop. Default false. */
  readonly forceDrop?: boolean;
}

export const DEFAULT_TABLES: Record<LootSource, LootEntry[]> = {
  normal: [
    {
      id: 'normal_gold_small',
      weight: 60,
      minLevel: 1, maxLevel: 99,
      tiers: ['Rusty', 'Iron'],
      weaponChance: 0.05,
      socketChance: 0.0,
      gemChance: 0.0,
      goldRange: [5, 25],
    },
    {
      id: 'normal_weapon_rusty',
      weight: 25,
      minLevel: 1, maxLevel: 20,
      tiers: ['Rusty'],
      weaponChance: 1.0,
      socketChance: 0.1,
      gemChance: 0.0,
      goldRange: [0, 0],
    },
    {
      id: 'normal_armor',
      weight: 15,
      minLevel: 1, maxLevel: 30,
      tiers: ['Rusty', 'Iron'],
      weaponChance: 0.0,
      socketChance: 0.05,
      gemChance: 0.0,
      goldRange: [0, 0],
    },
  ],
  magic: [
    {
      id: 'magic_gold',
      weight: 40,
      minLevel: 1, maxLevel: 99,
      tiers: ['Iron'],
      weaponChance: 0.0,
      socketChance: 0.0,
      gemChance: 0.0,
      goldRange: [20, 80],
    },
    {
      id: 'magic_weapon_iron',
      weight: 35,
      minLevel: 1, maxLevel: 40,
      tiers: ['Iron'],
      weaponChance: 1.0,
      socketChance: 0.3,
      gemChance: 0.1,
      goldRange: [0, 0],
    },
    {
      id: 'magic_armor_iron',
      weight: 25,
      minLevel: 1, maxLevel: 40,
      tiers: ['Iron'],
      weaponChance: 0.0,
      socketChance: 0.2,
      gemChance: 0.05,
      goldRange: [0, 0],
    },
  ],
  rare: [
    {
      id: 'rare_weapon_steel',
      weight: 45,
      minLevel: 10, maxLevel: 60,
      tiers: ['Steel'],
      weaponChance: 1.0,
      socketChance: 0.6,
      gemChance: 0.25,
      goldRange: [0, 0],
    },
    {
      id: 'rare_armor_steel',
      weight: 35,
      minLevel: 10, maxLevel: 60,
      tiers: ['Steel'],
      weaponChance: 0.0,
      socketChance: 0.5,
      gemChance: 0.15,
      goldRange: [0, 0],
    },
    {
      id: 'rare_gold',
      weight: 20,
      minLevel: 10, maxLevel: 99,
      tiers: ['Steel'],
      weaponChance: 0.0,
      socketChance: 0.0,
      gemChance: 0.0,
      goldRange: [80, 300],
    },
  ],
  unique: [
    {
      id: 'unique_weapon_obsidian',
      weight: 50,
      minLevel: 25, maxLevel: 99,
      tiers: ['Obsidian'],
      weaponChance: 1.0,
      socketChance: 0.85,
      gemChance: 0.5,
      goldRange: [0, 0],
    },
    {
      id: 'unique_armor_obsidian',
      weight: 30,
      minLevel: 25, maxLevel: 99,
      tiers: ['Obsidian'],
      weaponChance: 0.0,
      socketChance: 0.75,
      gemChance: 0.35,
      goldRange: [0, 0],
    },
    {
      id: 'unique_gold',
      weight: 20,
      minLevel: 25, maxLevel: 99,
      tiers: ['Obsidian'],
      weaponChance: 0.0,
      socketChance: 0.0,
      gemChance: 0.0,
      goldRange: [300, 1000],
    },
  ],
  chest: [
    {
      id: 'chest_gold',
      weight: 30,
      minLevel: 1, maxLevel: 99,
      tiers: ['Iron'],
      weaponChance: 0.0,
      socketChance: 0.0,
      gemChance: 0.0,
      goldRange: [50, 250],
    },
    {
      id: 'chest_weapon',
      weight: 30,
      minLevel: 1, maxLevel: 60,
      tiers: ['Iron', 'Steel'],
      weaponChance: 1.0,
      socketChance: 0.4,
      gemChance: 0.2,
      goldRange: [0, 0],
    },
    {
      id: 'chest_armor',
      weight: 25,
      minLevel: 1, maxLevel: 60,
      tiers: ['Iron', 'Steel'],
      weaponChance: 0.0,
      socketChance: 0.35,
      gemChance: 0.15,
      goldRange: [0, 0],
    },
    {
      id: 'chest_gem',
      weight: 15,
      minLevel: 1, maxLevel: 99,
      tiers: ['Rusty'],
      weaponChance: 0.0,
      socketChance: 0.0,
      gemChance: 1.0,
      goldRange: [0, 0],
    },
  ],
};

export const KINDS: ReadonlyArray<WeaponKind> = ['sword', 'axe', 'bow', 'staff', 'dagger'];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function pickWeighted<T>(items: ReadonlyArray<T>, weights: number[], rng: SeededRNG): T {
  let total = 0;
  for (const w of weights) total += w;
  const roll = rng.nextFloat() * total;
  let acc = 0;
  for (let i = 0; i < items.length; i += 1) {
    acc += weights[i];
    if (roll <= acc) return items[i];
  }
  return items[items.length - 1];
}

export class LootTableManager {
  private readonly seedKind: WorldSeedKind;
  private readonly indexOffset: number;
  private readonly tables = new Map<LootSource, LootEntry[]>();
  private counter = 0;

  private readonly weaponGen: ModularWeaponGenerator;
  private readonly socketSystem: ItemSocketGemSystem;

  constructor(
    options: LootTableOptions = {},
    weaponGen?: ModularWeaponGenerator,
    socketSystem?: ItemSocketGemSystem,
  ) {
    this.seedKind = options.seedKind ?? 'loot';
    this.indexOffset = options.indexOffset ?? 0;
    this.weaponGen = weaponGen ?? new ModularWeaponGenerator({ seedKind: this.seedKind, indexOffset: this.indexOffset + 100000 });
    this.socketSystem = socketSystem ?? new ItemSocketGemSystem();

    for (const [source, entries] of Object.entries(DEFAULT_TABLES)) {
      this.tables.set(source as LootSource, [...entries]);
    }
  }

  /** Register/replace entries for a loot source. */
  setTable(source: LootSource, entries: LootEntry[]): void {
    this.tables.set(source, [...entries]);
  }

  /** Add an entry to a source table. */
  addEntry(source: LootSource, entry: LootEntry): void {
    const table = this.tables.get(source);
    if (table) table.push(entry);
    else this.tables.set(source, [entry]);
  }

  /**
   * Generate loot for a source at `level`. Returns an array of LootDrop.
   * Deterministic given the same WorldSeed and source/level/rolls.
   */
  generateLoot(options: GenerateLootOptions): LootDrop[] {
    const level = clamp(options.level, 1, 99);
    const rolls = Math.max(0, Math.min(20, options.rolls ?? 1));
    const source = options.source;
    const table = this.tables.get(source);
    if (!table || table.length === 0) return [];

    const eligible = table.filter((e) => level >= e.minLevel && level <= e.maxLevel);
    if (eligible.length === 0) return [];

    const rng = WorldSeed.createRNG(this.seedKind, this.indexOffset + this.counter);
    this.counter += 1;

    const drops: LootDrop[] = [];
    for (let r = 0; r < rolls; r += 1) {
      const weights = eligible.map((e) => e.weight);
      const entry = pickWeighted(eligible, weights, rng);

      // Gold?
      const goldRoll = rng.nextFloat();
      if (goldRoll < 0.35 && entry.goldRange[1] > 0) {
        const gold = Math.floor(rng.nextInt(entry.goldRange[0], entry.goldRange[1]));
        drops.push({ source, level, kind: 'gold', gold });
        continue;
      }

      const kindRoll = rng.nextFloat();
      if (kindRoll < entry.weaponChance) {
        // Weapon drop.
        const tier = pickWeighted(entry.tiers, entry.tiers.map(() => 1), rng);
        const kind = KINDS[Math.floor(rng.nextFloat() * KINDS.length)];
        const weapon = this.weaponGen.generate({ kind, tier, level });
        let socketCount = 0;
        let gemIds: string[] = [];
        if (rng.nextFloat() < entry.socketChance) {
          socketCount = 1 + Math.floor(rng.nextFloat() * 2); // 1..2
          socketCount = Math.min(socketCount, 4);
          if (rng.nextFloat() < entry.gemChance) {
            const gems = this.socketSystem.registeredGems;
            if (gems.length > 0) {
              const gem = gems[Math.floor(rng.nextFloat() * gems.length)];
              gemIds = [gem.id];
            }
          }
        }
        drops.push({ source, level, kind: 'weapon', weapon, socketCount, gemIds });
      } else {
        // Armor drop (uses same weapon generator shape, kind = 'armor').
        const tier = pickWeighted(entry.tiers, entry.tiers.map(() => 1), rng);
        const kind = 'armor' as WeaponKind;
        const weapon = this.weaponGen.generate({ kind, tier, level });
        let socketCount = 0;
        let gemIds: string[] = [];
        if (rng.nextFloat() < entry.socketChance) {
          socketCount = 1;
          if (rng.nextFloat() < entry.gemChance) {
            const gems = this.socketSystem.registeredGems;
            if (gems.length > 0) {
              const gem = gems[Math.floor(rng.nextFloat() * gems.length)];
              gemIds = [gem.id];
            }
          }
        }
        drops.push({ source, level, kind: 'armor', weapon, socketCount, gemIds });
      }
    }

    if (drops.length === 0 && options.forceDrop && eligible.length > 0) {
      const entry = eligible[0];
      drops.push({ source, level, kind: 'gold', gold: Math.floor(rng.nextFloat() * 10) + 1 });
    }

    return drops;
  }

  /** Get the registered entries for a source. */
  getTable(source: LootSource): readonly LootEntry[] {
    return [...(this.tables.get(source) ?? [])];
  }

  /** Number of drop generations performed (for replay/debugging). */
  get generationCount(): number {
    return this.counter;
  }

  /** Reset the internal counter (tests / hot-reload only). */
  resetCounter(): void {
    this.counter = 0;
  }
}
