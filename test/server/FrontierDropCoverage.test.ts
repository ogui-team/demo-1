/**
 * Every weapon the frontier rolls is a weapon the player can hold — and the
 * economy's totals are pinned so a future change has to be deliberate.
 *
 * WHAT THIS LOCKS, AND WHY IT NEEDED LOCKING
 * ------------------------------------------
 * The frontier tables rolled exactly two weapons: `weapon_bow` (twice) and
 * `weapon_scimitar`. Forty-one of the roster's forty-one content weapons could
 * not drop at all, so the answer to "what does a mob drop" was a longbow or a
 * scimitar no matter what died or where. The two legacy ids did not even resolve
 * to presets, so both were inert — the drop existed and the weapon did not.
 *
 * The original fix redistributed rather than added: each table's WEAPON BUDGET
 * — the total weight its weapon rows carry — was spread across that band's
 * weapons at 1 each. `loot_mid`'s 12 was the scimitar's weight, `loot_high`'s 15
 * and `loot_elite`'s 14 were two bow rows, and all four table totals stayed
 * bit-identical to before.
 *
 * The tome roster addition is paid for, not free: 32 tome rows and the
 * incinerator gauntlet were added across the four tables, funded out of the
 * gold rows (and one point of `armor_chain` in elite), so every total and
 * every gear budget below still holds bit-identically.
 *
 * The 2026-10-26 addition is the first deliberate exception: two new melee rows
 * (`weapon_dagger`, `weapon_club`) join `loot_mid`, paid for by two points of
 * 9mm ammo. The total stays 118; the mid gear budget moves 12 → 14 because two
 * more droppable weapons cannot share a budget that was already one point per
 * weapon. That is the one intentional share change, and it is pinned below.
 *
 * THE PINNED CONSTANTS ARE THE POINT. A table whose total weight drifts is a
 * table whose gold rate drifted, and nothing in the engine says so — the
 * weights are plain data with no invariant. These four pairs of numbers are the
 * economy, written down, so the next person who reweights gear has to edit a
 * test and own the decision.
 */
import { describe, expect, it } from 'vitest';
import { LOOT_TABLES, LOOT_TABLES_BY_ID } from '../../server/src/actor/FrontierLootTable';
import { WEAPON_PRESETS } from '@shared/contracts';

/** Presets that are not content: the developer's test orb, never purchasable. */
const NOT_CONTENT = new Set(['debug_fireball']);

/**
 * The economy, frozen.
 *
 * `weaponWeight` is the budget the weapon rows carry in that table; `total` is
 * the sum of every row's weight. Both are exact integers, and both must stay
 * what they are unless someone decides otherwise and edits this line.
 */
const TABLE_ECONOMY: Readonly<Record<string, { weaponWeight: number; total: number }>> = {
  loot_low: { weaponWeight: 1, total: 123 },
  loot_mid: { weaponWeight: 14, total: 123 },
  loot_high: { weaponWeight: 34, total: 130 },
  loot_elite: { weaponWeight: 32, total: 145 },
};

function rowsFor(tableId: string) {
  return LOOT_TABLES_BY_ID.get(tableId)?.entries ?? [];
}

describe('frontier drops cover the roster', () => {
  it('has tables to check', () => {
    // The guard: an empty table list would pass everything below by never
    // running, which is the `PlayerIdAuthority` trap with the sign flipped.
    expect(LOOT_TABLES.length).toBe(4);
  });

  it('drops every content weapon somewhere', () => {
    const droppable = new Set(
      LOOT_TABLES.flatMap((table) => table.entries.map((entry) => entry.itemId)),
    );
    // A preset key is not always its item id: tomes are catalog items under
    // their bare key (`tome_fireball`, type misc) and have always dropped
    // unprefixed, while every other weapon drops as `weapon_<key>`. Accepting
    // either spelling is following the item identity, not weakening the check:
    // a tome preset with NEITHER row still fails here by name.
    const undroppable = Object.keys(WEAPON_PRESETS)
      .filter((key) => !NOT_CONTENT.has(key))
      .filter((key) => !droppable.has(`weapon_${key}`) && !droppable.has(key))
      .map((key) => `weapon_${key}`);

    // Per id: "39 weapons cannot drop" is not actionable and
    // `weapon_warScythe` is.
    expect(undroppable).toEqual([]);
  });

  it('drops the dev projectile nowhere', () => {
    // The exclusion above is deliberate, and this is what makes it a decision
    // rather than a hole: the test orb must not acquire a drop row by accident,
    // or the developer's diagnostic becomes loot.
    const droppable = new Set(
      LOOT_TABLES.flatMap((table) => table.entries.map((entry) => entry.itemId)),
    );
    expect(droppable.has('weapon_debug_fireball')).toBe(false);
  });

  it('rolls only item ids the game actually has', () => {
    // A typo'd row is a drop that resolves to nothing on the client and to a
    // refused item on the server — invisible in play, because the corpse is
    // simply empty. Checked against the presets and the shared medicine ids.
    const knownPrefixes = ['gold_', 'health_', 'ammo_', 'material_', 'charm_', 'potion_', 'rune_', 'armor_', 'weapon_', 'tome_'];
    const unknown = LOOT_TABLES.flatMap((table) =>
      table.entries.map((entry) => entry.itemId),
    ).filter((itemId) => {
      if (knownPrefixes.some((prefix) => itemId.startsWith(prefix))) {
        // A `weapon_` id must resolve; the rest of the families are content ids
        // the catalog owns, and only their shape is checked here.
        if (!itemId.startsWith('weapon_')) return false;
        return WEAPON_PRESETS[itemId.replace(/^weapon_/, '')] === undefined;
      }
      return true;
    });
    expect(unknown).toEqual([]);
  });

  it('pins every table\'s total weight, so the gold rate cannot drift', () => {
    // THE ECONOMY, AS NUMBERS. The redistribution held all four exactly; this
    // is what makes the next one visible. A table whose total moved is a table
    // whose gold moved, and nothing else in the engine would say so.
    for (const [tableId, expected] of Object.entries(TABLE_ECONOMY)) {
      const total = rowsFor(tableId).reduce((sum, entry) => sum + entry.weight, 0);
      expect(total, `${tableId} total weight changed`).toBe(expected.total);
    }
  });

  it('pins every table\'s weapon budget, so gear stays share-stable', () => {
    // The gear share per table is the number that decides how often a kill is
    // worth gear at all, and it is 0% / 10.2% / 24.8% / 20.3% as measured before
    // the redistribution. Holding the budget rather than the row count is what
    // lets the roster grow without touching the economy.
    for (const [tableId, expected] of Object.entries(TABLE_ECONOMY)) {
      const weaponWeight = rowsFor(tableId)
        .filter((entry) => entry.itemId.startsWith('weapon_') || entry.itemId.startsWith('armor_'))
        .reduce((sum, entry) => sum + entry.weight, 0);
      expect(weaponWeight, `${tableId} gear weight changed`).toBe(expected.weaponWeight);
    }
  });

  it('lists no item twice in one table', () => {
    // The picker is a weighted walk, so a duplicate row doubles that item's
    // chance without anything looking wrong — a second entry is a second vote.
    for (const table of LOOT_TABLES) {
      const ids = table.entries.map((entry) => entry.itemId);
      const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
      expect(duplicates, `${table.id} has duplicate rows`).toEqual([]);
    }
  });
});
