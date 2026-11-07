/**
 * ModularWeaponGenerator — seed-based procedural weapon generator.
 *
 * Draws all randomness from `WorldSeed` so the same world seed yields the same
 * loot on every client and the server. Weapons are assembled from tier
 * templates (Rusty, Iron, Steel, Obsidian, Bloodglass) plus a kind (sword,
 * axe, bow, staff, dagger) and deterministic stat jitter.
 *
 * Deterministic: `generate({ kind, tier, level })` with the same WorldSeed
 * and index always returns the same weapon definition. Use
 * `generateLootDrop(count, level)` to produce a reproducible drop table.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel (WorldSeed,
 * SeededRNG). No DOM/UI dependencies.
 */

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';

export type WeaponTier = 'Rusty' | 'Iron' | 'Steel' | 'Obsidian' | 'Bloodglass';

export type WeaponKind = 'sword' | 'axe' | 'bow' | 'staff' | 'dagger' | string;

export interface WeaponModifiers {
  /** 0..1 critical hit chance bonus. */
  readonly critChance: number;
  /** Multiplier on critical damage. */
  readonly critMultiplier: number;
  /** 0..1 life steal on hit. */
  readonly lifesteal: number;
  /** Flat armor penetration. */
  readonly armorPen: number;
  /** 0..1 chance to apply on-hit effect. */
  readonly procChance: number;
}

export interface WeaponStats {
  readonly baseDamage: number;
  /** Attacks per second. */
  readonly attackSpeed: number;
  /** Reach in world units. */
  readonly reach: number;
  readonly modifiers: WeaponModifiers;
}

export interface WeaponDef {
  /** Stable id derived from (seed, kind, tier, index). */
  readonly id: string;
  readonly tier: WeaponTier;
  readonly kind: WeaponKind;
  readonly level: number;
  readonly seed: number;
  readonly stats: WeaponStats;
  /** Human-readable display name. */
  readonly name: string;
}

export interface ModularWeaponGeneratorOptions {
  /** WorldSeed domain kind used to derive weapon sub-seeds. Default 'loot'. */
  readonly seedKind?: WorldSeedKind;
  /** Index offset applied to every generation (useful for sharding drops). */
  readonly indexOffset?: number;
}

export interface GenerateWeaponOptions {
  readonly kind: WeaponKind;
  /** Explicit tier; when omitted the tier is determined deterministically by level. */
  readonly tier?: WeaponTier;
  /** Character/zone level, scales base damage and influences tier odds. */
  readonly level?: number;
  /** Derivation index; distinct indexes yield distinct weapons. Defaults to an internal counter. */
  readonly index?: number;
}

interface TierTemplate {
  readonly name: string;
  /** Damage multiplier relative to level. */
  readonly damageMult: number;
  /** Attack speed multiplier. */
  readonly speedMult: number;
  /** Reach multiplier. */
  readonly reachMult: number;
  /** Base modifier values (0..1 unless noted). */
  readonly modifiers: WeaponModifiers;
  /** Relative drop weight (higher = more common at appropriate level). */
  readonly weight: number;
  /** Minimum level at which this tier can appear naturally. */
  readonly minLevel: number;
}

const TIER_TEMPLATES: Record<WeaponTier, TierTemplate> = {
  Rusty: {
    name: 'Rusty',
    damageMult: 0.55,
    speedMult: 0.85,
    reachMult: 0.9,
    modifiers: { critChance: 0.02, critMultiplier: 1.4, lifesteal: 0.0, armorPen: 0, procChance: 0.0 },
    weight: 5,
    minLevel: 1,
  },
  Iron: {
    name: 'Iron',
    damageMult: 0.85,
    speedMult: 0.95,
    reachMult: 1.0,
    modifiers: { critChance: 0.05, critMultiplier: 1.5, lifesteal: 0.02, armorPen: 1, procChance: 0.04 },
    weight: 20,
    minLevel: 1,
  },
  Steel: {
    name: 'Steel',
    damageMult: 1.25,
    speedMult: 1.05,
    reachMult: 1.05,
    modifiers: { critChance: 0.09, critMultiplier: 1.6, lifesteal: 0.04, armorPen: 3, procChance: 0.07 },
    weight: 35,
    minLevel: 5,
  },
  Obsidian: {
    name: 'Obsidian',
    damageMult: 1.8,
    speedMult: 1.0,
    reachMult: 1.1,
    modifiers: { critChance: 0.14, critMultiplier: 1.8, lifesteal: 0.06, armorPen: 6, procChance: 0.1 },
    weight: 20,
    minLevel: 10,
  },
  Bloodglass: {
    name: 'Bloodglass',
    damageMult: 2.6,
    speedMult: 1.15,
    reachMult: 1.15,
    modifiers: { critChance: 0.22, critMultiplier: 2.0, lifesteal: 0.09, armorPen: 10, procChance: 0.16 },
    weight: 8,
    minLevel: 18,
  },
};

const KIND_NAMES: Record<string, string> = {
  sword: 'Sword',
  axe: 'Axe',
  bow: 'Bow',
  staff: 'Staff',
  dagger: 'Dagger',
};

const KIND_DAMAGE_MULT: Record<string, number> = {
  sword: 1.0,
  axe: 1.15,
  bow: 0.85,
  staff: 0.7,
  dagger: 0.6,
};

/** Base damage per level before tier/kind multipliers. */
const BASE_DAMAGE_PER_LEVEL = 4;

/**
 * Select a tier deterministically from level + rng, weighted by tier weight and
 * gated by minLevel. Higher levels shift odds toward the upper tiers.
 */
function pickTier(level: number, rng: SeededRNG): WeaponTier {
  const tiers: WeaponTier[] = ['Rusty', 'Iron', 'Steel', 'Obsidian', 'Bloodglass'];
  let totalWeight = 0;
  const eligible: Array<{ tier: WeaponTier; weight: number }> = [];
  for (const tier of tiers) {
    const t = TIER_TEMPLATES[tier];
    if (level < t.minLevel) continue;
    // Level bias: each tier's effective weight grows once level exceeds minLevel.
    const levelBias = 1 + Math.max(0, level - t.minLevel) * 0.15;
    const weight = t.weight * levelBias;
    eligible.push({ tier, weight });
    totalWeight += weight;
  }
  if (eligible.length === 0) return 'Rusty';

  const roll = rng.nextFloat() * totalWeight;
  let acc = 0;
  for (const entry of eligible) {
    acc += entry.weight;
    if (roll <= acc) return entry.tier;
  }
  return eligible[eligible.length - 1].tier;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export class ModularWeaponGenerator {
  private readonly seedKind: WorldSeedKind;
  private readonly indexOffset: number;
  private counter = 0;

  constructor(options: ModularWeaponGeneratorOptions = {}) {
    this.seedKind = options.seedKind ?? 'loot';
    this.indexOffset = options.indexOffset ?? 0;
    if (!WorldSeed.hasSeed()) {
      throw new Error('ModularWeaponGenerator: WorldSeed must be set before generating weapons.');
    }
  }

  /**
   * Generate a single deterministic weapon. When `tier` is omitted it is chosen
   * from `level` by weighted odds. When `index` is omitted an internal
   * monotonic counter is used so consecutive calls differ.
   */
  generate(options: GenerateWeaponOptions): WeaponDef {
    const level = Math.max(1, options.level ?? 1);
    const index = options.index ?? this.indexOffset + this.counter;
    this.counter += 1;

    const rng = WorldSeed.createRNG(this.seedKind, index);
    const tier = options.tier ?? pickTier(level, rng);
    const template = TIER_TEMPLATES[tier];
    const kindMult = KIND_DAMAGE_MULT[options.kind] ?? 1;

    // Deterministic stat jitter within a tight band (±8%) so same-tier weapons
    // feel unique but never strictly worse/better than another at equal level.
    const jitter = 0.92 + rng.nextFloat() * 0.16;

    const baseDamage =
      BASE_DAMAGE_PER_LEVEL * level * template.damageMult * kindMult * jitter;
    const attackSpeed = template.speedMult * (0.92 + rng.nextFloat() * 0.16);
    const reach = template.reachMult * (0.95 + rng.nextFloat() * 0.1);

    const rollModifier = (base: number, span: number): number =>
      clamp01(base + (rng.nextFloat() - 0.5) * span);

    const modifiers: WeaponModifiers = {
      critChance: rollModifier(template.modifiers.critChance, 0.04),
      critMultiplier: template.modifiers.critMultiplier * (0.96 + rng.nextFloat() * 0.08),
      lifesteal: clamp01(rollModifier(template.modifiers.lifesteal, 0.03)),
      armorPen: Math.max(0, template.modifiers.armorPen * (0.9 + rng.nextFloat() * 0.2)),
      procChance: clamp01(rollModifier(template.modifiers.procChance, 0.05)),
    };

    const kindLabel = KIND_NAMES[options.kind] ?? options.kind;
    const name = `${template.name} ${kindLabel}`;

    const seed = rng.next();

    return {
      id: `w_${tier.toLowerCase()}_${options.kind}_lvl${level}_i${index}`,
      tier,
      kind: options.kind,
      level,
      seed,
      stats: {
        baseDamage: Math.max(0.5, baseDamage),
        attackSpeed: Math.max(0.3, attackSpeed),
        reach: Math.max(0.5, reach),
        modifiers,
      },
      name,
    };
  }

  /**
   * Generate `count` weapons for a loot drop at `level`. Indices are derived
   * sequentially from an internal counter so the same drop parameters always
   * produce the same table.
   */
  generateLootDrop(options: {
    readonly count: number;
    readonly level: number;
    readonly kinds?: ReadonlyArray<WeaponKind>;
  }): WeaponDef[] {
    const count = Math.max(0, Math.min(64, options.count));
    const level = Math.max(1, options.level);
    const kinds = options.kinds ?? ['sword', 'axe', 'bow', 'staff', 'dagger'];
    const out: WeaponDef[] = [];
    for (let i = 0; i < count; i++) {
      const kind = kinds[i % kinds.length];
      out.push(this.generate({ kind, level }));
    }
    return out;
  }

  /** Re-roll a weapon at a different index while keeping kind/tier/level. */
  rerun(options: GenerateWeaponOptions, index: number): WeaponDef {
    return this.generate({ ...options, index });
  }

  /** The generation index counter (for replay/debugging). */
  get generationCount(): number {
    return this.counter;
  }

  /** Reset the internal counter (tests / hot-reload only). */
  resetCounter(): void {
    this.counter = 0;
  }
}
