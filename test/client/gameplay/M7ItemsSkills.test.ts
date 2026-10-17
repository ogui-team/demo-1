import { describe, expect, it } from 'vitest';
import {
  FRONTIER_CHARM_DEFINITIONS_BY_ID,
  FRONTIER_MATERIAL_DEFINITIONS_BY_ID,
  FRONTIER_RUNE_DEFINITIONS_BY_ID,
  isFrontierCharmItemId,
  isFrontierMaterialItemId,
  isFrontierRuneItemId,
} from '@shared/contracts';
import { resolveSkillDefinition } from '@shared/contracts';

describe('M7 new items (Titan, Crownspire, Wayfarer)', () => {
  it('charm_crownspire_signet exists with unique rarity', () => {
    const def = FRONTIER_CHARM_DEFINITIONS_BY_ID.get('charm_crownspire_signet');
    expect(def).toBeDefined();
    expect(def!.rarity).toBe('unique');
    expect(def!.size).toBe('grand');
    expect(isFrontierCharmItemId('charm_crownspire_signet')).toBe(true);
  });

  it('charm_titan_bulwark has max_health and move_speed bonuses', () => {
    const def = FRONTIER_CHARM_DEFINITIONS_BY_ID.get('charm_titan_bulwark');
    expect(def).toBeDefined();
    expect(def!.rarity).toBe('rare');
    expect(def!.size).toBe('large');
    const kinds = def!.bonuses.map((b) => b.kind);
    expect(kinds).toContain('max_health');
    expect(kinds).toContain('move_speed');
  });

  it('charm_wayfarers_mark has move_speed_on_road bonus', () => {
    const def = FRONTIER_CHARM_DEFINITIONS_BY_ID.get('charm_wayfarers_mark');
    expect(def).toBeDefined();
    expect(def!.size).toBe('small');
    const kinds = def!.bonuses.map((b) => b.kind);
    expect(kinds).toContain('move_speed_on_road');
  });

  it('material_titan_heart exists with unique rarity', () => {
    const def = FRONTIER_MATERIAL_DEFINITIONS_BY_ID.get('material_titan_heart');
    expect(def).toBeDefined();
    expect(def!.rarity).toBe('unique');
    expect(isFrontierMaterialItemId('material_titan_heart')).toBe(true);
  });

  it('rune_titan_strength exists with rare rarity', () => {
    const def = FRONTIER_RUNE_DEFINITIONS_BY_ID.get('rune_titan_strength');
    expect(def).toBeDefined();
    expect(def!.rarity).toBe('rare');
    expect(def!.modifies).toBe('melee_damage');
    expect(isFrontierRuneItemId('rune_titan_strength')).toBe(true);
  });
});

describe('M7 new skills (Titan boss skills)', () => {
  it('titan-smash resolves with area delivery', () => {
    const def = resolveSkillDefinition('titan-smash');
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.base.damage).toBeGreaterThan(100);
  });

  it('colossus-stomp resolves with area delivery and duration', () => {
    const def = resolveSkillDefinition('colossus-stomp');
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.delivery.areaRadius).toBeGreaterThan(8);
    expect(def!.delivery.durationMs).toBeGreaterThan(0);
  });

  it('new skills do not require a tome tag', () => {
    for (const id of ['titan-smash', 'colossus-stomp'] as const) {
      const def = resolveSkillDefinition(id);
      expect(def!.requiredTomeTag).toBeUndefined();
    }
  });
});
