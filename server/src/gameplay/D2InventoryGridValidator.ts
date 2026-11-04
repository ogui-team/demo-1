/**
 * D2-style inventory grid validation - server side of d2decomped Phase 4.
 *
 * WHY THIS EXISTS
 * ---------------
 * The shared module (packages/shared-contracts/src/gameplay/d2-inventory-grid.ts)
 * owns the grid geometry and the placement predicate: d2CanPlaceItem, d2ItemCells,
 * d2GridSize, d2ItemFootprint. That is the ONE definition both the client drag
 * preview and the server move validation read. This file is the server-side
 * adapter that validates a proposed placement against the server authoritative
 * inventory, using the shared predicate and the server inventory state.
 *
 * AUTHORITY
 * --------
 * The server decides whether a move is valid. The client preview is advisory.
 * A client that claims a placement is valid is not trusted; the server re-runs
 * the predicate here. The shared predicate is the single source of truth, so
 * client preview and server verdict cannot disagree about which cells an item
 * owns.
 *
 * BLACK-HOLE CLASSIFIER
 * ---------------------
 * Out-of-bounds is false, not a throw. An unknown item id is not placeable,
 * never silently mapped to a default footprint. There is no catch-all default
 * that maps an unrecognised input to a default cell.
 */

import {
  d2CanPlaceItem,
  d2ItemCells,
  d2GridItemCells,
  type D2GridSize,
  type D2ItemFootprint,
  type D2GridItem,
} from '@shared/contracts';

/** Server-side inventory shape the validator reads. */
export interface D2InventoryLike {
  readonly cols: number;
  readonly rows: number;
  readonly items: readonly D2PlacedItem[];
}

/** A placed item as the validator sees it. */
export interface D2PlacedItem {
  readonly instanceId: string;
  readonly x: number;
  readonly y: number;
  readonly footprint: D2ItemFootprint;
}

/** Convert a server inventory into the shared grid size. */
export function d2GridSizeFromInventory(inv: D2InventoryLike): D2GridSize {
  return { w: inv.cols, h: inv.rows };
}

/** Compute the set of occupied cell indices for all items except the one being moved. */
export function d2OccupiedCells(
  inv: D2InventoryLike,
  excludeInstanceId: string | null,
): Set<number> {
  const grid = d2GridSizeFromInventory(inv);
  const occupied = new Set<number>();
  for (const item of inv.items) {
    if (excludeInstanceId !== null && item.instanceId === excludeInstanceId) continue;
    for (const cell of d2GridItemCells(
      { instanceId: item.instanceId, itemId: '', x: item.x, y: item.y, footprint: item.footprint },
      grid,
    )) {
      occupied.add(cell);
    }
  }
  return occupied;
}

/**
 * Validate a proposed placement of an item with `footprint` at (x, y) in `inv`,
 * ignoring the item identified by `excludeInstanceId` (the item being moved).
 *
 * Returns false for out-of-bounds, overlap, or an invalid footprint. Never throws.
 */
export function d2ValidatePlacement(
  inv: D2InventoryLike,
  footprint: D2ItemFootprint,
  x: number,
  y: number,
  excludeInstanceId: string | null = null,
): boolean {
  const grid = d2GridSizeFromInventory(inv);
  const occupied = d2OccupiedCells(inv, excludeInstanceId);
  return d2CanPlaceItem(grid, footprint, x, y, occupied);
}

/**
 * Validate a move of an existing item to a new position.
 *
 * Returns false if the item is not found, the footprint is invalid, or the new
 * position overlaps another item or is out of bounds.
 */
export function d2ValidateMove(
  inv: D2InventoryLike,
  instanceId: string,
  footprint: D2ItemFootprint,
  newX: number,
  newY: number,
): boolean {
  const item = inv.items.find((i) => i.instanceId === instanceId);
  if (!item) return false;
  return d2ValidatePlacement(inv, footprint, newX, newY, instanceId);
}

export type { D2GridSize, D2ItemFootprint, D2GridItem };
export { d2CanPlaceItem, d2ItemCells, d2GridItemCells };
