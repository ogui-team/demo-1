/**
 * FrontierRolledDrop — deterministic, seeded "super custom" mob-drop rolls.
 *
 * Combines the engine's full roll stack for one dropped gear piece:
 *  - GAS rarity + GAS affixes (tier, rollMultiplier) from the template affix
 *    pool, rolled with a deterministic PRNG (Pcg32RandomImpl) — the same
 *    mechanics WeaponGenerator uses, so uniqueness/marketability come from the
 *    real GAS roll rather than a second, weaker system.
 *  - D2 frontier affixes (1–2, no replacement, bitmask) for character BASE stat
 *    application on pickup — the existing frontier behavior, preserved.
 *  - A rolled enhancement level (+0..+12) and a corruption chance, so a drop can
 *    arrive "marketable" (pre-plused/branded) by chance.
 *  - A stable per-drop identity (instanceId + seed) so the item is a distinct,
 *    non-stacking instance carried through roll → ground drop → grant →
 *    metadata/UI/weapon registration → visuals.
 *
 * Pool/seed/eligibility/roll mechanics are shared with the server via
 * `@shared/contracts` (frontier-rolled-gear-shared) so parity does not require
 * manual duplication. Client keeps metadata creation and the public API shape.
 */

import {
  Pcg32RandomImpl,
  FRONTIER_FALLBACK_GAS_AFFIX_POOL,
  FRONTIER_GAS_RARITY_AFFIX_COUNT,
  decodeFrontierAffixMask,
  deriveFrontierDropSeed,
  deterministicFrontierUuid,
  isRollableFrontierGearId,
  pickFrontierGasAffixes,
  resolveFrontierGasAffixPool,
  rollFrontierAffixMask,
  rollFrontierAffixTier,
  rollFrontierColorSeed,
  rollFrontierCorruption,
  rollFrontierEnhancementLevel,
  rollFrontierGasRarity,
  type FrontierGasAffixRoll,
} from '@shared/contracts';
import type { Rarity } from '../gas/CombatTypes';
import {
  createRolledFrontierItemMetadata,
  type FrontierGasAffixMeta,
  type FrontierItemMetadata,
  type FrontierLootAffixId,
  type FrontierLootAffixSet,
} from './FrontierLootContract';
import { isFrontierAffixableItem } from '@shared/contracts';

/** Compat export: canonical source is shared contracts. */
export const FALLBACK_GAS_AFFIX_POOL = FRONTIER_FALLBACK_GAS_AFFIX_POOL;

export interface RolledGearPayload {
  readonly instanceId: string;
  readonly seed: number;
  readonly colorSeed?: number;
  readonly baseItemId: string;
  readonly rarity: Rarity;
  readonly gasAffixes: readonly FrontierGasAffixMeta[];
  /** D2 affix ids applied as character BASE stats on pickup (existing behavior). */
  readonly affixIds: readonly FrontierLootAffixId[];
  readonly enhancementLevel: number;
  readonly isCorrupted: boolean;
  readonly sourceTableId: string;
  readonly metadata: FrontierItemMetadata;
}

/** Resolve the GAS affix pool for a frontier item id (shared template map, then fallback). */
export function resolveGasAffixPool(itemId: string): readonly string[] {
  return resolveFrontierGasAffixPool(itemId);
}

/**
 * Derive a stable 32-bit seed for one drop from the engine random stream plus a
 * salt. Drawing from the stream keeps determinism tied to the engine's RNG.
 */
export function deriveDropSeed(next: () => number, salt: number): number {
  return deriveFrontierDropSeed(next, salt);
}

/** True when a dropped item id should receive a per-instance rolled payload. */
export function isRollableFrontierGear(itemId: string | null | undefined): itemId is string {
  return isRollableFrontierGearId(itemId);
}

/**
 * Roll a fully-seeded, marketable gear instance for `itemId`.
 *
 * Only affixable/gear drops should be rolled this way; callers gate on
 * `isFrontierAffixableItem` / `isRollableFrontierGear`. Returns null if the item
 * cannot be meaningfully rolled.
 */
export function rollFrontierGearPayload(
  itemId: string,
  sourceTableId: string,
  next: () => number,
  salt = 0,
): RolledGearPayload | null {
  if (typeof itemId !== 'string' || itemId.length === 0) return null;
  const seed = deriveFrontierDropSeed(next, salt);
  const random = new Pcg32RandomImpl(seed);
  const rarity = rollFrontierGasRarity(random) as Rarity;
  const pool = resolveFrontierGasAffixPool(itemId);
  const tier = rollFrontierAffixTier(random, 1);
  const gasAffixes = pickFrontierGasAffixes(random, pool, FRONTIER_GAS_RARITY_AFFIX_COUNT[rarity], tier) as readonly FrontierGasAffixRoll[] as readonly FrontierGasAffixMeta[];
  const enhancementLevel = rollFrontierEnhancementLevel(random, rarity);
  const isCorrupted = rollFrontierCorruption(random, rarity, enhancementLevel);

  // D2 frontier affixes (BASE stat application) — existing behavior, rolled here
  // so the whole drop is one deterministic seeded decision.
  const d2Mask = isFrontierAffixableItem(itemId) ? rollFrontierAffixMask(next) : 0;
  const affixIds = decodeFrontierAffixMask(d2Mask) as FrontierLootAffixId[];
  const d2Set: FrontierLootAffixSet = { ids: affixIds };

  const instanceId = deterministicFrontierUuid(random);
  const colorSeed = rollFrontierColorSeed(random);
  const metadata = createRolledFrontierItemMetadata({
    baseItemId: itemId,
    affixes: d2Set,
    enhancementLevel,
    isCorrupted,
    instanceId,
    seed,
    colorSeed,
    rarity,
    gasAffixes,
    sourceTableId,
  });

  return {
    instanceId,
    seed,
    colorSeed,
    baseItemId: itemId,
    rarity,
    gasAffixes,
    affixIds,
    enhancementLevel,
    isCorrupted,
    sourceTableId,
    metadata,
  };
}
