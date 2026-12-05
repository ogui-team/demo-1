import { describe, expect, it } from 'vitest';
import {
  FRONTIER_CHARM_DEFINITIONS_BY_ID,
  FRONTIER_MATERIAL_DEFINITIONS_BY_ID,
  FRONTIER_RUNE_DEFINITIONS_BY_ID,
  isFrontierCharmItemId,
  isFrontierMaterialItemId,
  isFrontierRuneItemId,
  resolveCombatWeaponKey,
  getWeaponDefinition,
} from '@shared/contracts';
import { resolveSkillDefinition, type SkillId } from '@shared/contracts';

const sid = (id: string): SkillId => id as SkillId;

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
    const def = resolveSkillDefinition(sid('titan-smash'));
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.base.damage).toBeGreaterThan(100);
  });

  it('colossus-stomp resolves with area delivery and duration', () => {
    const def = resolveSkillDefinition(sid('colossus-stomp'));
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.delivery.areaRadius).toBeGreaterThan(8);
    expect(def!.delivery.durationMs).toBeGreaterThan(0);
  });

  it('new skills do not require a tome tag', () => {
    for (const id of ['titan-smash', 'colossus-stomp'] as const) {
      const def = resolveSkillDefinition(sid(id));
      expect(def!.requiredTomeTag).toBeUndefined();
    }
  });
});

describe('M7 new weapons (Crownspire, Wayfarer, Titan, Warden, Merchant)', () => {
  const newWeapons = ['crownsword', 'wayfarer_reis', 'titan_breaker', 'warden_stave', 'merchant_dagger'];

  it('every new weapon resolves via resolveCombatWeaponKey', () => {
    for (const id of newWeapons) {
      expect(resolveCombatWeaponKey(`weapon_${id}`)).toBe(id);
    }
  });

  it('every new weapon has a definition in WEAPON_PRESETS', () => {
    for (const id of newWeapons) {
      const def = getWeaponDefinition(id);
      expect(def.name).toBeTruthy();
      expect(def.damage).toBeGreaterThan(0);
    }
  });

  it('crownsword is a heavy melee weapon', () => {
    const def = getWeaponDefinition('crownsword');
    expect(def.type).toBe('hitscan');
    expect(def.damageType).toBe('melee');
    expect(def.damage).toBeGreaterThan(50);
  });

  it('wayfarer_reis is a ranged projectile weapon', () => {
    const def = getWeaponDefinition('wayfarer_reis');
    expect(def.type).toBe('projectile');
    expect(def.range).toBeGreaterThan(30);
  });

  it('titan_breaker is the hardest-hitting melee weapon', () => {
    const def = getWeaponDefinition('titan_breaker');
    expect(def.damage).toBeGreaterThan(60);
  });

  it('warden_stave has splash damage', () => {
    const def = getWeaponDefinition('warden_stave');
    expect(def.projectile?.splashRadius).toBeGreaterThan(0);
  });

  it('merchant_dagger is fast melee', () => {
    const def = getWeaponDefinition('merchant_dagger');
    expect(def.fireRate).toBeGreaterThan(2);
    expect(def.damage).toBeLessThan(25);
  });
});

describe('M7 new archetype skills (vanguard/ranger/arcanist)', () => {
  it('shield-bash resolves with area delivery (vanguard control)', () => {
    const def = resolveSkillDefinition(sid('shield-bash'));
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.tags).toContain('vanguard');
    expect(def!.tags).toContain('control');
  });

  it('volley-shot resolves with multiple projectiles (ranger)', () => {
    const def = resolveSkillDefinition(sid('volley-shot'));
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('projectile');
    expect(def!.delivery.projectileCount).toBeGreaterThan(1);
    expect(def!.tags).toContain('ranger');
  });

  it('arcane-barrage resolves with area fire damage (arcanist)', () => {
    const def = resolveSkillDefinition(sid('arcane-barrage'));
    expect(def).toBeDefined();
    expect(def!.delivery.type).toBe('area');
    expect(def!.tags).toContain('arcanist');
    expect(def!.tags).toContain('fire');
    expect(def!.base.damage).toBeGreaterThan(40);
  });

  it('all new archetype skills do not require a tome tag', () => {
    for (const id of ['shield-bash', 'volley-shot', 'arcane-barrage'] as const) {
      const def = resolveSkillDefinition(sid(id));
      expect(def!.requiredTomeTag).toBeUndefined();
    }
  });
});
