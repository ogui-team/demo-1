/**
 * The grind item vocabulary — the structure test.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * The fourteen-id failure (`server/src/data/itemCatalog.ts`
 * documents it at length) was a drop table referencing ids
 * that existed nowhere: the roll succeeded, the drop sat on
 * the ground looking lootable, and the pickup was refused
 * with a reason nobody saw. This file pins the new families
 * against that failure in both directions:
 *
 *   - every authored charm, material and rune resolves in
 *     BOTH catalogs (server and client), because a drop is
 *     rolled on one side and rendered on the other;
 *   - the classifier agrees with `isFrontierAffixableItem`
 *     about what a weapon and an armour are, so the affix
 *     predicate and the family classifier can never disagree
 *     about the same id;
 *   - every zone's loot axes resolve to items the registries
 *     know, so a zone bonus drop is never the same failure
 *     wearing a district's name.
 *
 * The catalog imports are DELIBERATE relative paths, the same
 * trick `frontierLootAffixMask.test.ts` uses for the client's
 * affix effect table: the drift between the two catalogs and
 * the shared definitions is exactly what a test can see and a
 * compiler cannot.
 */

import { describe, expect, it } from 'vitest';
import {
  AURELIA_SPAWN_ZONES,
  FRONTIER_CHARM_AREA,
  FRONTIER_CHARM_DEFINITIONS,
  FRONTIER_CHARM_DEFINITIONS_BY_ID,
  FRONTIER_CHARM_SIZES,
  FRONTIER_MATERIAL_DEFINITIONS,
  FRONTIER_MATERIAL_DEFINITIONS_BY_ID,
  FRONTIER_RUNE_DEFINITIONS,
  FRONTIER_RUNE_DEFINITIONS_BY_ID,
  canPlaceCharmInArea,
  charmAreaCellIndex,
  classifyFrontierItem,
  frontierItemFootprint,
  frontierZoneTierForLevel,
  isFrontierAffixableItem,
  isFrontierCharmItemId,
  isFrontierMaterialItemId,
  isFrontierRuneItemId,
  isFrontierZoneLootItemId,
  zoneLootAxesFor,
} from '@shared/contracts';
import { FALLBACK_ITEM_CATALOG } from '../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager';
import { ITEM_CATALOG } from '../../server/src/data/itemCatalog';

const CLIENT_IDS = new Set(FALLBACK_ITEM_CATALOG.map((item) => item.id));
const SERVER_IDS = new Set(ITEM_CATALOG.map((item) => item.id));

const CHARM_IDS = FRONTIER_CHARM_DEFINITIONS.map((charm) => charm.id);
const MATERIAL_IDS = FRONTIER_MATERIAL_DEFINITIONS.map((material) => material.id);
const RUNE_IDS = FRONTIER_RUNE_DEFINITIONS.map((rune) => rune.id);

describe('classifyFrontierItem', () => {
  it('classifies every authored charm, material and rune by registry membership', () => {
    for (const id of CHARM_IDS) expect(classifyFrontierItem(id)).toBe('charm');
    for (const id of MATERIAL_IDS) expect(classifyFrontierItem(id)).toBe('material');
    for (const id of RUNE_IDS) expect(classifyFrontierItem(id)).toBe('rune');
  });

  it('classifies gear by the prefix convention the affix predicate owns', () => {
    expect(classifyFrontierItem('weapon_bow')).toBe('weapon');
    expect(classifyFrontierItem('armor_chain')).toBe('armor');
    // The classifier and the affix predicate are one agreement,
    // stated twice: whatever one calls gear, the other calls
    // affixable, and whatever one calls anything else, the other
    // calls unaffixable. A drift here is an elite that drops
    // affixed charms — or plain weapons — depending on which
    // copy of the convention you read.
    for (const id of [...CHARM_IDS, ...MATERIAL_IDS, ...RUNE_IDS]) {
      expect(isFrontierAffixableItem(id)).toBe(false);
    }
    expect(isFrontierAffixableItem('weapon_bow')).toBe(true);
    expect(isFrontierAffixableItem('armor_chain')).toBe(true);
  });

  it('reports the catalog\'s own bucket for everything else, and never throws', () => {
    for (const id of ['gold_small', 'health_potion_sm', 'rune_shard', 'ammo_9mm', '']) {
      expect(classifyFrontierItem(id)).toBe('misc');
    }
    // Hostile input is a "no family" answer, not a crash: the
    // classifier runs on save-file and wire data.
    for (const junk of [null, undefined, 0, {}, 'constructor', '__proto__']) {
      expect(() => classifyFrontierItem(junk as string)).not.toThrow();
      expect(classifyFrontierItem(junk as string)).toBe('misc');
    }
  });

  it('is a total function over both catalogs: every catalog id classifies', () => {
    for (const id of CLIENT_IDS) {
      const family = classifyFrontierItem(id);
      expect(['weapon', 'armor', 'charm', 'rune', 'material', 'misc']).toContain(family);
    }
  });
});

describe('the three families exist in BOTH catalogs', () => {
  it('keeps the Wisp Torch definition aligned in both inventory catalogs', () => {
    const clientTorch = FALLBACK_ITEM_CATALOG.find((item) => item.id === 'torch');
    const serverTorch = ITEM_CATALOG.find((item) => item.id === 'torch');
    expect(clientTorch).toEqual(expect.objectContaining({
      type: 'misc',
      gridW: 1,
      gridH: 2,
      maxStack: 1,
    }));
    expect(serverTorch).toEqual(expect.objectContaining({
      type: clientTorch?.type,
      gridW: clientTorch?.gridW,
      gridH: clientTorch?.gridH,
      maxStack: clientTorch?.maxStack,
    }));
  });

  // The fourteen-id failure, one family at a time. A definition
  // without a catalog entry is a drop that can be rolled but
  // never picked up; a catalog entry without a definition is an
  // item that renders but carries no meaning.
  it('resolves every charm in the client and the server catalog', () => {
    for (const id of CHARM_IDS) {
      expect(CLIENT_IDS.has(id)).toBe(true);
      expect(SERVER_IDS.has(id)).toBe(true);
    }
  });

  it('resolves every material in the client and the server catalog', () => {
    for (const id of MATERIAL_IDS) {
      expect(CLIENT_IDS.has(id)).toBe(true);
      expect(SERVER_IDS.has(id)).toBe(true);
    }
  });

  it('resolves every rune in the client and the server catalog', () => {
    for (const id of RUNE_IDS) {
      expect(CLIENT_IDS.has(id)).toBe(true);
      expect(SERVER_IDS.has(id)).toBe(true);
    }
  });

  it('mirrors the authored stack caps into both catalogs', () => {
    const clientById = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    const serverById = new Map(ITEM_CATALOG.map((item) => [item.id, item]));
    for (const material of FRONTIER_MATERIAL_DEFINITIONS) {
      expect(clientById.get(material.id)?.maxStack).toBe(material.maxStack);
      expect(serverById.get(material.id)?.maxStack).toBe(material.maxStack);
    }
  });

  it('mirrors the authored rune stack caps into both catalogs', () => {
    const clientById = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    const serverById = new Map(ITEM_CATALOG.map((item) => [item.id, item]));
    for (const rune of FRONTIER_RUNE_DEFINITIONS) {
      expect(clientById.get(rune.id)?.maxStack).toBe(rune.maxStack);
      expect(serverById.get(rune.id)?.maxStack).toBe(rune.maxStack);
    }
  });
});

describe('charm footprints', () => {
  it('renders every charm at its size in both catalogs', () => {
    const clientById = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    const serverById = new Map(ITEM_CATALOG.map((item) => [item.id, item]));
    for (const charm of FRONTIER_CHARM_DEFINITIONS) {
      const size = FRONTIER_CHARM_SIZES[charm.size];
      const footprint = frontierItemFootprint(charm.id);
      expect(footprint).toEqual(size);
      // A charm's grid cells ARE its size. A mismatch here is a
      // charm that renders smaller than it occupies (overlapping
      // neighbours) or larger than it occupies (dead cells).
      expect(clientById.get(charm.id)).toMatchObject({
        gridW: size.w,
        gridH: size.h,
      });
      expect(serverById.get(charm.id)).toMatchObject({
        gridW: size.w,
        gridH: size.h,
      });
    }
  });

  it('gives the three sizes their 1×1, 1×2 and 1×3 footprints', () => {
    expect(FRONTIER_CHARM_SIZES.small).toEqual({ w: 1, h: 1 });
    expect(FRONTIER_CHARM_SIZES.large).toEqual({ w: 1, h: 2 });
    expect(FRONTIER_CHARM_SIZES.grand).toEqual({ w: 1, h: 3 });
  });

  it('charms never stack, materials always do', () => {
    const clientById = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    for (const id of CHARM_IDS) {
      expect(clientById.get(id)?.maxStack).toBe(1);
    }
    for (const material of FRONTIER_MATERIAL_DEFINITIONS) {
      expect(material.maxStack).toBeGreaterThan(1);
    }
  });
});

describe('the charm area and its placement rule', () => {
  it('is the twenty-field grid the brief drew', () => {
    expect(FRONTIER_CHARM_AREA).toEqual({ w: 4, h: 5 });
    expect(FRONTIER_CHARM_AREA.w * FRONTIER_CHARM_AREA.h).toBe(20);
  });

  it('accepts a small charm anywhere inside', () => {
    for (let x = 0; x < FRONTIER_CHARM_AREA.w; x += 1) {
      for (let y = 0; y < FRONTIER_CHARM_AREA.h; y += 1) {
        expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.small, x, y, new Set())).toBe(true);
      }
    }
  });

  it('refuses a grand charm past the bottom edge', () => {
    // h = 3 in a 5-row area: y = 3 would span rows 3,4,5 and
    // row 5 does not exist.
    expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.grand, 0, 3, new Set())).toBe(false);
    expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.grand, 0, 2, new Set())).toBe(true);
  });

  it('refuses an overlap, and only the overlapping cells matter', () => {
    const occupied = new Set<number>([charmAreaCellIndex(1, 0, FRONTIER_CHARM_AREA)]);
    expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.small, 1, 0, occupied)).toBe(false);
    // The same occupied cell does not block a charm that does
    // not touch it.
    expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.small, 2, 0, occupied)).toBe(true);
  });

  it('fills the whole area exactly, and no charm fits a full area', () => {
    // A column holds one grand charm (rows 0-2) and two small
    // ones (rows 3, 4): five cells, no gap. Four columns fill
    // the twenty-field area exactly.
    const occupied = new Set<number>();
    for (const column of [0, 1, 2, 3]) {
      expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.grand, column, 0, occupied)).toBe(true);
      for (let row = 0; row < 3; row += 1) {
        occupied.add(charmAreaCellIndex(column, row, FRONTIER_CHARM_AREA));
      }
      for (const row of [3, 4]) {
        expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.small, column, row, occupied)).toBe(true);
        occupied.add(charmAreaCellIndex(column, row, FRONTIER_CHARM_AREA));
      }
    }
    expect(occupied.size).toBe(FRONTIER_CHARM_AREA.w * FRONTIER_CHARM_AREA.h);
    // Every cell is now taken: no charm fits anywhere.
    for (let x = 0; x < FRONTIER_CHARM_AREA.w; x += 1) {
      for (let y = 0; y < FRONTIER_CHARM_AREA.h; y += 1) {
        expect(canPlaceCharmInArea(FRONTIER_CHARM_AREA, FRONTIER_CHARM_SIZES.small, x, y, occupied)).toBe(false);
      }
    }
  });
});

describe('charm and material guards', () => {
  it('recognises exactly the authored ids', () => {
    for (const id of CHARM_IDS) expect(isFrontierCharmItemId(id)).toBe(true);
    for (const id of MATERIAL_IDS) expect(isFrontierMaterialItemId(id)).toBe(true);
    for (const id of RUNE_IDS) expect(isFrontierRuneItemId(id)).toBe(true);
    expect(isFrontierCharmItemId('charm_not_a_charm')).toBe(false);
    expect(isFrontierMaterialItemId('material_tempering_shard_2')).toBe(false);
    expect(isFrontierRuneItemId('rune_shard')).toBe(false); // the sellable collectible, not a socket rune
  });
});

describe('zone loot axes', () => {
  it('derives axes for every authored zone, and every pool item is a loot id', () => {
    expect(AURELIA_SPAWN_ZONES.length).toBeGreaterThan(20);
    for (const zone of AURELIA_SPAWN_ZONES) {
      const axes = zoneLootAxesFor(zone);
      expect(axes.zoneId).toBe(zone.id);
      for (const entry of axes.bonusPool) {
        expect(isFrontierZoneLootItemId(entry.itemId)).toBe(true);
      }
      for (const drop of axes.familyDrops) {
        expect(isFrontierZoneLootItemId(drop.itemId)).toBe(true);
      }
      if (axes.signatureItemId) {
        expect(isFrontierZoneLootItemId(axes.signatureItemId)).toBe(true);
      }
    }
  });

  it('maps levels to the same tiers the loot tables speak', () => {
    expect(frontierZoneTierForLevel(1)).toBe('low');
    expect(frontierZoneTierForLevel(2)).toBe('low');
    expect(frontierZoneTierForLevel(3)).toBe('mid');
    expect(frontierZoneTierForLevel(5)).toBe('mid');
    expect(frontierZoneTierForLevel(6)).toBe('high');
    expect(frontierZoneTierForLevel(9)).toBe('high');
    expect(frontierZoneTierForLevel(10)).toBe('elite');
    expect(frontierZoneTierForLevel(17)).toBe('elite');
  });

  it('gives every zone the drop table of its tier', () => {
    const tableByTier = { low: 'loot_low', mid: 'loot_mid', high: 'loot_high', elite: 'loot_elite' } as const;
    for (const zone of AURELIA_SPAWN_ZONES) {
      const axes = zoneLootAxesFor(zone);
      expect(axes.lootTableId).toBe(tableByTier[axes.tier]);
    }
  });

  it('boosts a signature item inside its tier pool rather than appending a second entry', () => {
    // high-kirk replaced elder-grove here when the Verdant Deep corridor was
    // removed (2026-10-10): both were elite-pool districts, and the assertion
    // is about the boost mechanics, not about which district carries it.
    const withSignature = AURELIA_SPAWN_ZONES.find((zone) => zone.id === 'high-kirk');
    expect(withSignature).toBeDefined();
    const axes = zoneLootAxesFor(withSignature!);
    expect(axes.signatureItemId).toBe('charm_martyrs_token');
    const entries = axes.bonusPool.filter((entry) => entry.itemId === 'charm_martyrs_token');
    // Exactly one entry — the boosted base row, not a duplicate.
    expect(entries.length).toBe(1);
    // And the boost is visible: the base high-tier weight is 10.
    expect(entries[0].weight).toBeGreaterThan(10);
  });

  it('is deterministic: the same zone always derives the same axes', () => {
    const zone = AURELIA_SPAWN_ZONES[0];
    expect(zoneLootAxesFor(zone)).toEqual(zoneLootAxesFor(zone));
  });

  it('answers for a zone that has no signature, without inventing one', () => {
    const unsigned = AURELIA_SPAWN_ZONES.find((zone) => zone.id === 'greenford-fields');
    expect(unsigned).toBeDefined();
    const axes = zoneLootAxesFor(unsigned!);
    expect(axes.signatureItemId).toBeNull();
  });
});
