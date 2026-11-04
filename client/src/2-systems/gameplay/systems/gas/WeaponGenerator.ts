/**
 * WeaponGenerator.ts
 *
 * Procedural weapon generation for the GAS loot loop.
 *
 * Takes an authored `WeaponDefinition` from `WEAPON_PRESETS` and rolls a
 * deterministic `ItemInstance` from it: rarity, affix tier, roll multiplier
 * and UUID all come from the injected `DeterministicRandom`, so the same seed
 * produces the same weapon on client and server.
 *
 * The generator owns nothing persistent — it returns an `ItemInstance` that
 * the caller hands to `ItemInstanceSystem` (or to the server's authoritative
 * loot endpoint). That keeps generation pure and testable.
 */

import type {
  ItemInstance,
  ItemAffix,
  Rarity,
  AffixTier,
  UUID,
  ItemTemplate,
} from './CombatTypes';
import type { DeterministicRandom } from '@shared/contracts';
import { Pcg32RandomImpl } from '@shared/contracts';
import { ITEMS } from './data/items';

/** How many affixes each rarity tier generates. */
const RARITY_AFFIX_COUNT: Record<Rarity, number> = {
  Common:    0,
  Magic:     1,
  Rare:      2,
  Unique:    3,
  Legendary: 4,
};

/** Roll-multiplier range for each affix tier. */
const AFFIX_TIER_RANGES: Record<AffixTier, [number, number]> = {
  Minor:   [0.7,  0.9],
  Major:   [0.9,  1.1],
  Exalted: [1.1,  1.4],
};

/** Item template keys eligible for procedural weapon generation. */
export const GENERATABLE_WEAPON_KEYS: readonly string[] = ITEMS
  .filter((template) => template.category === 'Weapon')
  .map((template) => template.id);

/**
 * Rolls a rarity from the generator's PRNG. Common is the default; higher
 * rarities are intentionally rare so a +12 Legendary stays a goal rather than
 * the common case.
 */
function rollRarity(random: DeterministicRandom): Rarity {
  const roll = random.next();
  if (roll < 0.02) return 'Legendary';
  if (roll < 0.08) return 'Unique';
  if (roll < 0.20) return 'Rare';
  if (roll < 0.45) return 'Magic';
  return 'Common';
}

/** Rolls an affix tier from level, weighted toward better tiers at high level. */
function rollAffixTier(random: DeterministicRandom, level: number): AffixTier {
  const roll = random.next();
  if (level >= 15) return roll < 0.2 ? 'Exalted' : 'Major';
  if (level >= 7)  return roll < 0.5 ? 'Major'   : 'Minor';
  return 'Minor';
}

/** Rolls a roll multiplier within the tier's range. */
function rollMultiplier(random: DeterministicRandom, tier: AffixTier): number {
  const [min, max] = AFFIX_TIER_RANGES[tier];
  return min + random.next() * (max - min);
}

/** Picks `count` affixes from the template's pool without replacement. */
function pickAffixes(
  random: DeterministicRandom,
  pool: readonly string[],
  count: number,
  tier: AffixTier,
): ItemAffix[] {
  const affixes: ItemAffix[] = [];
  const remaining = [...pool];
  for (let i = 0; i < count && remaining.length > 0; i++) {
    const idx = Math.floor(random.next() * remaining.length);
    const [picked] = remaining.splice(idx, 1);
    affixes.push({
      templateId:     picked,
      tier,
      rollMultiplier: rollMultiplier(random, tier),
    });
  }
  return affixes;
}

/**
 * Generates one procedural weapon instance from an item template key.
 *
 * @param templateKey   Key into the item registry (`ITEMS`).
 * @param level         Weapon level, used for affix tier weighting.
 * @param random        Deterministic PRNG — same seed, same weapon.
 * @param rarityOverride  Optional forced rarity (for debugging / guaranteed drops).
 * @returns The rolled `ItemInstance`, or `null` if the template key is unknown
 *          or not a weapon.
 */
export function generateWeapon(
  templateKey: string,
  level: number,
  random: DeterministicRandom,
  rarityOverride?: Rarity,
): ItemInstance | null {
  const template = ITEMS.find((item) => item.id === templateKey);
  if (!template || template.category !== 'Weapon') return null;

  const rarity = rarityOverride ?? rollRarity(random);
  const affixCount = RARITY_AFFIX_COUNT[rarity];
  const pool = [...(template.affixPool ?? [])];
  const affixes = pickAffixes(random, pool, affixCount, rollAffixTier(random, level));

  const instance: ItemInstance = {
    uuid:         generateUuid(random),
    templateId:   templateKey,
    level,
    rarity,
    affixes,
    currentAmmo:  template.magazineSize,
    reserveAmmo:  template.reserveAmmoCap,
    lastModified: 0,
  };

  return instance;
}

/**
 * Simple UUID v4 from the deterministic PRNG. Same seed, same UUID.
 */
function generateUuid(random: DeterministicRandom): UUID {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (random.next() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

/**
 * Convenience: generate a weapon from a preset key using a freshly seeded
 * PRNG. Useful when a caller has no existing random stream but wants a
 * deterministic drop.
 */
export function generateWeaponSeeded(
  presetKey: string,
  level: number,
  seed: number,
  rarityOverride?: Rarity,
): ItemInstance | null {
  const random = new Pcg32RandomImpl(seed);
  return generateWeapon(presetKey, level, random, rarityOverride);
}

