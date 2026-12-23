/**
 * Weapon/tome resolution guard.
 *
 * Every Weapon- or Tome-category item in ITEMS must resolve through
 * `resolveCombatWeaponKey` to a real preset (or a declared alias). A dangling
 * item id — one that equips, rolls affixes, and then fires nothing — is the
 * silent-failure shape this pins. Consumables, ammunition and direct-fire-only
 * entries are excluded by category so the check stays meaningful.
 */
import { describe, expect, it } from 'vitest';
import { ITEMS } from '../../client/src/2-systems/gameplay/systems/gas/data/items';
import {
  resolveCombatWeaponKey,
  WEAPON_PRESETS,
} from '../../packages/shared-contracts/src/gameplay/weapons';

const EQUIPMENT_CATEGORIES = new Set(['Weapon', 'Tome']);

describe('weapon/tome resolution', () => {
  // The grid/toolbar ids are the `weapon_`/`tome_` prefixed entries (see
// `resolveCombatWeaponKey`, which only resolves those prefixes). The `base_*`
// entries are base stat templates, not grid ids — each has a `weapon_`
// counterpart where it is equippable — so they are excluded here rather than
// asserted to resolve.
const GRID_ID = /^(weapon_|tome_)/;
const equipment = ITEMS.filter(
  (item) => EQUIPMENT_CATEGORIES.has(item.category) && GRID_ID.test(item.id),
);

  it('has equipment entries to check', () => {
    expect(equipment.length).toBeGreaterThan(30);
  });

  it('every equipment item resolves to a real preset', () => {
    const unresolved = equipment
      .map((item) => ({ id: item.id, resolved: resolveCombatWeaponKey(item.id) }))
      .filter((entry) => entry.resolved === null || !WEAPON_PRESETS[entry.resolved])
      .map((entry) => entry.id);
    expect(unresolved).toEqual([]);
  });
});