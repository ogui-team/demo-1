/**
 * Shared rolled-gear parity contract (server + client use one source of truth).
 *
 * These tests pin the pure data/helpers in `@shared/contracts` so a client/server
 * roll cannot silently diverge because of duplicated pool/seed/eligibility/roll logic.
 */
import { describe, expect, it } from 'vitest';
import {
  FRONTIER_FALLBACK_GAS_AFFIX_POOL,
  FRONTIER_GAS_RARITY_AFFIX_COUNT,
  FRONTIER_GAS_TEMPLATE_AFFIX_POOLS,
  Pcg32RandomImpl,
  deriveFrontierDropSeed,
  deterministicFrontierUuid,
  isRollableFrontierGearId,
  pickFrontierGasAffixes,
  resolveFrontierGasAffixPool,
  rollFrontierAffixTier,
  rollFrontierCorruption,
  rollFrontierEnhancementLevel,
  rollFrontierGasRarity,
} from '@shared/contracts';

describe('frontier rolled-gear shared contract', () => {
  it('resolves template-specific GAS affix pools and falls back safely', () => {
    expect(resolveFrontierGasAffixPool('base_pistol')).toEqual(FRONTIER_GAS_TEMPLATE_AFFIX_POOLS.base_pistol);
    expect(resolveFrontierGasAffixPool('weapon_rifle_ar')).toContain('affix_savage');
    expect(resolveFrontierGasAffixPool('unknown_future_item')).toBe(FRONTIER_FALLBACK_GAS_AFFIX_POOL);
    expect(FRONTIER_FALLBACK_GAS_AFFIX_POOL.length).toBeGreaterThan(0);
  });

  it('derives deterministic, non-zero drop seeds', () => {
    const next = () => 0.123456789;
    expect(deriveFrontierDropSeed(next, 1)).toBe(deriveFrontierDropSeed(() => 0.123456789, 1));
    expect(deriveFrontierDropSeed(next, 1)).toBeGreaterThan(0);
    expect(deriveFrontierDropSeed(() => 0, 0)).toBeGreaterThan(0);
  });

  it('classifies rollable gear vs stackables/consumables/currency', () => {
    expect(isRollableFrontierGearId('weapon_knife')).toBe(true);
    expect(isRollableFrontierGearId('tome_fireball')).toBe(true);
    expect(isRollableFrontierGearId('armor_leather')).toBe(true);
    expect(isRollableFrontierGearId('base_pistol')).toBe(true);
    expect(isRollableFrontierGearId('gold_small')).toBe(false);
    expect(isRollableFrontierGearId('ammo_9mm')).toBe(false);
    expect(isRollableFrontierGearId('health_small')).toBe(false);
    expect(isRollableFrontierGearId('material_tempering_shard')).toBe(false);
    expect(isRollableFrontierGearId('charm_hunters_tooth')).toBe(false);
    expect(isRollableFrontierGearId('bandage')).toBe(false);
    expect(isRollableFrontierGearId('frontier_elixir')).toBe(false);
  });

  it('roll helpers produce valid, deterministic ranges', () => {
    const rng = new Pcg32RandomImpl(1337);
    const rarity = rollFrontierGasRarity(rng);
    expect(['Common', 'Magic', 'Rare', 'Unique', 'Legendary']).toContain(rarity);
    const tier = rollFrontierAffixTier(rng, 1);
    expect(['Minor', 'Major', 'Exalted']).toContain(tier);
    const affixes = pickFrontierGasAffixes(rng, resolveFrontierGasAffixPool('weapon_rifle_ar'), FRONTIER_GAS_RARITY_AFFIX_COUNT[rarity], tier);
    expect(affixes.length).toBe(FRONTIER_GAS_RARITY_AFFIX_COUNT[rarity]);
    for (const a of affixes) {
      expect(typeof a.templateId).toBe('string');
      expect(a.rollMultiplier).toBeGreaterThan(0);
    }
    const level = rollFrontierEnhancementLevel(new Pcg32RandomImpl(999), 'Legendary');
    expect(level).toBeGreaterThanOrEqual(0);
    expect(level).toBeLessThanOrEqual(12);
    expect(typeof rollFrontierCorruption(new Pcg32RandomImpl(999), 'Legendary', 12)).toBe('boolean');
    expect(rollFrontierCorruption(new Pcg32RandomImpl(999), 'Legendary', 0)).toBe(false);
    expect(deterministicFrontierUuid(new Pcg32RandomImpl(42))).toMatch(/^[0-9a-f-]{36}$/);
  });
});
