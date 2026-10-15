import { describe, expect, it } from 'vitest';
import {
  getWeaponDefinition,
  resolveCombatWeaponKey,
  WEAPON_PRESETS,
} from '@shared/contracts';

/**
 * LOC-001 — the Combat Knife is the Combat Knife, not the Macuahuitl.
 *
 * What was wrong: the grid catalog's Combat Knife is `weapon_knife`, and
 * `COMBAT_ITEM_ID_ALIASES` mapped the bare `knife` to `macuahuitl`. The toolbar
 * resolved it, the combat key registered, the weapon fired — and the HUD read
 * `getWeaponDefinition(resolveCombatWeaponKey('weapon_knife')).name`, which was
 * 'Macuahuitl'. Two names for one item in a game where a player is looking at
 * exactly one of them.
 *
 * It was never JUST a name. 'Macuahuitl' is an obsidian club — 58 damage, 1.55
 * swings a second, 3.2 m reach. The Combat Knife is 45 damage, 2.0 swings a
 * second, 1.0 m reach. The alias handed the player stat block of a different
 * weapon, and every number the HUD, the smith and the tooltip printed agreed
 * with it.
 *
 * Per AGENTS.md §3: A CORRECT ANSWER TO A QUESTION NOBODY ASKED. The alias was
 * right — it routed the id to a preset so the item registered as a weapon — and
 * the routing decision it made was wrong, silently.
 */

describe('LOC-001 — Combat Knife resolves to itself', () => {
  it('resolves the grid id to the knife preset, not to the club', () => {
    expect(resolveCombatWeaponKey('weapon_knife')).toBe('knife');
  });

  it('does NOT resolve to macuahuitl', () => {
    // The assertion that names the bug. An alias is a mapping, so the way to test
    // one is to name what it must no longer be.
    expect(resolveCombatWeaponKey('weapon_knife')).not.toBe('macuahuitl');
  });

  it('the weapon HUD reads "Combat Knife"', () => {
    // The exact call the HUD makes: `getWeaponDefinition(getEquipped()).name`.
    const key = resolveCombatWeaponKey('weapon_knife');
    expect(key).not.toBeNull();
    expect(getWeaponDefinition(key!).name).toBe('Combat Knife');
  });

  it('carries the knife numbers, not the club numbers', () => {
    // Why this was a gameplay bug and not a cosmetic one.
    const knife = getWeaponDefinition('knife');
    expect(knife.damage).toBe(45);
    expect(knife.fireRate).toBe(2.0);
    expect(knife.range).toBe(1.0);
  });

  it('is registered in the preset pool as a weapon of its own', () => {
    expect(Object.keys(WEAPON_PRESETS)).toContain('knife');
    // And it is a MELEE weapon, which is what makes the reach numbers above real.
    expect(getWeaponDefinition('knife').damageType).toBe('melee');
  });

  it('the other aliases still resolve, because one obsolete entry is not a broken table', () => {
    // The rifle spelling is a real spelling difference with no preset behind it,
    // so it must keep mapping. Removing the knife entry must not look like
    // clearing the table.
    expect(resolveCombatWeaponKey('weapon_rifle_ar')).toBe('rifle');
    expect(resolveCombatWeaponKey('weapon_macuahuitl')).toBe('macuahuitl');
  });

  it('the macuahuitl is still itself, and unchanged', () => {
    // The preset the alias pointed at is still a preset. Nothing was renamed;
    // a mapping was deleted.
    const club = getWeaponDefinition('macuahuitl');
    expect(club.name).toBe('Macuahuitl');
  });

  it('an unknown weapon id still resolves to null', () => {
    // The safe failure. A typo must not silently become a real weapon.
    expect(resolveCombatWeaponKey('weapon_not_a_weapon')).toBeNull();
  });
});
