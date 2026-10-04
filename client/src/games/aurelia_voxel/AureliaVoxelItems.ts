/**
 * AureliaVoxelItems
 * =================
 * The bridge between the slice's numeric item ids and the engine grid's string
 * ids.
 *
 * The two catalogues are separate systems and were not merged:
 *   - `FALLBACK_ITEM_CATALOG` in `InventoryGridManager` — the client's own list
 *   - the server's `itemCatalog` — the authoritative one
 *   - `VoxelItems` in the slice — blocks, tools, materials
 *
 * Rather than editing either existing catalogue, this module declares the
 * mapping once under a `voxel_` namespace. `InventoryGridManager.ensureFallbackCatalog`
 * back-fills unknown ids on demand, so a brand new item id works with no server
 * round-trip and no catalog migration — the item shows up with a generated
 * label until the server catalogue learns about it.
 *
 * The namespace is the point: a `voxel_` id can never collide with a Frontier
 * id, and a slice item can be identified as a slice item in a log or an admin
 * panel without a lookup table.
 */

import { ITEM, type ItemId } from '../minecraft_slice/VoxelItems';

/** Prefix every mapped id carries. */
export const VOXEL_ITEM_PREFIX = 'voxel_';

/**
 * Slice item id -> engine grid item id.
 *
 * Built once, from the same constants the rest of the slice uses, so adding an
 * item to `VoxelItems` makes it placeable in Aurelia without touching this file.
 * The reverse map is derived in the same pass because the tool needs both
 * directions and a second loop over a 40-entry list is free at module load.
 */
export const VOXEL_ITEM_IDS: ReadonlyMap<ItemId, string> = (() => {
  const map = new Map<ItemId, string>();

  // `ITEM` ALREADY contains a mirror for every placeable block (GRASS_BLOCK,
  // STONE_BLOCK, LOG, …), because a block item and its block are one catalogue
  // entry in the slice. An earlier version of this file ALSO derived ids from
  // `BLOCK`, at `BLOCK_ITEM_BASE + blockId - 1`, and that loop overwrote 13 of the
  // 38 entries with the wrong item: `ITEM.STONE_BLOCK` resolved to
  // `voxel_sand_block`, `ITEM.LOG` to `voxel_leaves_block`, and one engine id
  // appeared twice. A duplicate engine id does not throw — it silently makes two
  // different slice items collapse into one, and the wrong one shows up in the
  // player's inventory.
  for (const name of Object.keys(ITEM) as Array<keyof typeof ITEM>) {
    map.set(ITEM[name], `${VOXEL_ITEM_PREFIX}${name.toLowerCase()}`);
  }

  return map;
})();

/** Engine grid item id -> slice item id. */
export const VOXEL_ITEM_IDS_REVERSE: ReadonlyMap<string, ItemId> = (() => {
  const reverse = new Map<string, ItemId>();
  for (const [numeric, engine] of VOXEL_ITEM_IDS) reverse.set(engine, numeric);
  return reverse;
})();

/** The engine id for a slice item, or null when the item has no mapping. */
export function toEngineItemId(itemId: ItemId): string | null {
  return VOXEL_ITEM_IDS.get(itemId) ?? null;
}

/** The slice item for an engine id, or null. */
export function toSliceItemId(engineItemId: string): ItemId | null {
  return VOXEL_ITEM_IDS_REVERSE.get(engineItemId) ?? null;
}

/** Every mapping as a plain object, which is what `AureliaVoxelTool` accepts. */
export function itemIdMap(): Partial<Record<number, string>> {
  const out: Partial<Record<number, string>> = {};
  for (const [numeric, engine] of VOXEL_ITEM_IDS) out[numeric] = engine;
  return out;
}
