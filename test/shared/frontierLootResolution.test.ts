/**
 * The elite drop table's ids must resolve in the item catalog.
 *
 * THE FAILURE THIS PINS IS IN THE FILE'S OWN DOCBLOCK, and it already happened:
 * the five original melee entries were BARE preset keys â€” `smg`, `rifle` â€” when
 * everything the grid understands carries the `weapon_` prefix. An elite rolled
 * them, granted nothing, and reported success. `WEAPON_PRESETS` keys and
 * `FRONTIER_ELITE_DROP_TABLE` ids are two different vocabularies, the type
 * checker cannot tell them apart, and the consequence of confusing them is a
 * drop that silently does not exist.
 *
 * So this checks the direction that actually bites: every `itemId` in the table
 * must appear as a `defineItem('<id>'` in the inventory, because that is the
 * only thing that makes a pickup real. Read from source rather than by
 * instantiating the system, for the same reason `WeaponVisualProfiles` does it â€”
 * a roster-versus-registry check that needs a running inventory is a check that
 * runs late and in one place only.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FRONTIER_ELITE_DROP_TABLE, FRONTIER_ELITE_DROP_TABLE_IDS } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract';
import { WEAPON_PRESETS } from '../../packages/shared-contracts/src/gameplay/weapons';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const INVENTORY_SOURCE = read(
  '../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts',
);

/** Every `defineItem('id', ...)` in the catalog's source (InventoryGridManager). */
const DEFINED_ITEM_IDS = new Set(
  // Matched on the id:/label: pair, not on id: alone -- the catalog also
  // carries id: inside stats and the affix tables.
  [...INVENTORY_SOURCE.matchAll(/id:\s*'([^']+)',\s*\n\s*label:/g)].map((match) => match[1]),

describe('the elite drop table resolves', () => {
  it('declares every id the inventory knows', () => {
    // Reported per id: "3 ids are dead" is not actionable, and
    // "weapon_halberdEclipse is not defined" is.
    const unknown = FRONTIER_ELITE_DROP_TABLE_IDS.filter((id) => !DEFINED_ITEM_IDS.has(id));
    expect(unknown).toEqual([]);
  });

  it('declares no id twice', () => {
    // A duplicated entry is not a bug the player can see, but it is a weight
    // spent twice, and it is the kind of thing that lands when two people add
    // the same weapon on the same day.
    const seen = new Set<string>();
    const duplicated: string[] = [];
    for (const id of FRONTIER_ELITE_DROP_TABLE_IDS) {
      if (seen.has(id)) duplicated.push(id);
      seen.add(id);
    }
    expect(duplicated).toEqual([]);
  });

  it('gives every entry a positive weight', () => {
    for (const entry of FRONTIER_ELITE_DROP_TABLE) {
      expect(entry.weight, `${entry.itemId} has weight ${entry.weight}`).toBeGreaterThan(0);
    }
  });

  it('keeps the Downs arsenal a minority of the pool', () => {
    // The twelve new classes are content, not a replacement for the table. If
    // they ever total more than a third of the weights the frontier's ordinary
    // loot stops being ordinary, which is a decision nobody has made.
    const total = FRONTIER_ELITE_DROP_TABLE.reduce((sum, entry) => sum + entry.weight, 0);
    const downs = FRONTIER_ELITE_DROP_TABLE
      .filter((entry) => entry.itemId.replace('weapon_', '') in WEAPON_PRESETS)
      .filter((entry) => WEAPON_PRESETS[entry.itemId.replace('weapon_', '')].pickupPrefab?.startsWith('pickup_weapon_'))
      .reduce((sum, entry) => sum + entry.weight, 0);
    expect(downs / total, `the Downs arsenal is ${((downs / total) * 100).toFixed(1)}% of the pool`).toBeLessThan(0.34);
  });
});
