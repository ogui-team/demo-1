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
 * must be a row in the item catalog, because that is the only thing that makes
 * a pickup real. The catalog is one shared contract array since the W15
 * extraction (`packages/shared-contracts/src/gameplay/item-catalog.ts`) and is
 * imported here rather than source-scanned: the old regex searched
 * `InventoryGridManager.ts` for an `id:`/`label:` shape that the extraction
 * removed, matched nothing, and made every id read as dead. It reads the catalog
 * without instantiating the system, for the same reason `WeaponVisualProfiles` does it â€”
 * a roster-versus-registry check that needs a running inventory is a check that
 * runs late and in one place only.
 */

import { describe, expect, it } from 'vitest';
import { FRONTIER_ELITE_DROP_TABLE, FRONTIER_ELITE_DROP_TABLE_IDS } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract';
import { ITEM_CATALOG } from '../../packages/shared-contracts/src/gameplay/item-catalog';
import { WEAPON_PRESETS } from '../../packages/shared-contracts/src/gameplay/weapons';

const DEFINED_ITEM_IDS = new Set(ITEM_CATALOG.map((item) => item.id));

describe('the elite drop table resolves', () => {
  it('reads a catalog that is actually there', () => {
    // The guard for every case below. An empty or renamed catalog would make the
    // dead-id check fail for the wrong reason ("39 dead ids") and let "no id
    // twice" pass over nothing at all -- the source-scan this replaced did
    // exactly that on 2026-11-04.
    expect(
      DEFINED_ITEM_IDS.size,
      'the shared item catalog came back empty - was it moved again?',
    ).toBeGreaterThan(100);
  });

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
