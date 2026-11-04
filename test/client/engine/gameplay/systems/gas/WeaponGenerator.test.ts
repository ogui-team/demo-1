import { describe, expect, it } from 'vitest';
import {
  generateWeapon,
  generateWeaponSeeded,
  GENERATABLE_WEAPON_KEYS,
} from '../../../../../../client/src/2-systems/gameplay/systems/gas/WeaponGenerator';
import type { ItemInstance } from '../../../../../../client/src/2-systems/gameplay/systems/gas/CombatTypes';
import { Pcg32RandomImpl } from '@shared/contracts';

describe('WeaponGenerator', () => {
  it('exposes at least one generatable weapon key', () => {
    expect(GENERATABLE_WEAPON_KEYS.length).toBeGreaterThan(0);
  });

  it('generates a valid item instance from a weapon template', () => {
    const random = new Pcg32RandomImpl(12345);
    const instance = generateWeapon('base_pistol', 1, random);

    expect(instance).not.toBeNull();
    if (!instance) return;
    expect(instance.templateId).toBe('base_pistol');
    expect(instance.level).toBe(1);
    expect(instance.rarity).toBeDefined();
    expect(Array.isArray(instance.affixes)).toBe(true);
    expect(typeof instance.uuid).toBe('string');
    expect(instance.uuid.length).toBeGreaterThan(0);
  });

  it('is deterministic: same seed produces the same weapon', () => {
    const a = generateWeaponSeeded('base_pistol', 5, 999);
    const b = generateWeaponSeeded('base_pistol', 5, 999);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    if (!a || !b) return;
    expect(a.uuid).toBe(b.uuid);
    expect(a.rarity).toBe(b.rarity);
    expect(a.affixes.length).toBe(b.affixes.length);
    expect(a.currentAmmo).toBe(b.currentAmmo);
  });

  it('returns null for unknown template keys', () => {
    const random = new Pcg32RandomImpl(1);
    expect(generateWeapon('does_not_exist', 1, random)).toBeNull();
  });

  it('respects a forced rarity override', () => {
    const random = new Pcg32RandomImpl(1);
    const instance = generateWeapon('base_pistol', 1, random, 'Legendary');

    expect(instance).not.toBeNull();
    if (!instance) return;
    expect(instance.rarity).toBe('Legendary');
  });

  it('rolls affixes within the rarity budget', () => {
    const random = new Pcg32RandomImpl(42);
    const instance = generateWeapon('base_pistol', 10, random, 'Rare');

    expect(instance).not.toBeNull();
    if (!instance) return;
    expect(instance.affixes.length).toBeLessThanOrEqual(2);
    for (const affix of instance.affixes) {
      expect(affix.tier).toBeDefined();
      expect(affix.rollMultiplier).toBeGreaterThan(0);
    }
  });

  it('produces different weapons for different seeds', () => {
    const a = generateWeaponSeeded('base_pistol', 1, 1);
    const b = generateWeaponSeeded('base_pistol', 1, 2);

    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    if (!a || !b) return;
    expect(a.uuid).not.toBe(b.uuid);
  });
});
