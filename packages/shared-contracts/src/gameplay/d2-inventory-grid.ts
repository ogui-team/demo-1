/**
 * Diablo 2-style inventory grid semantics — shared side of d2decomped Phase 4.
 *
 * WHY THIS LIVES HERE
 * -------------------
 * The D2 inventory is a grid of cells: an item occupies w×h cells at an (x, y)
 * top-left, and nothing may overlap. The client renders the grid, the server
 * validates moves against it, and both must agree on which cells an item owns.
 * A second copy of the cell math on each side is how a drag lands in a different
 * cell offline than online. The arithmetic and the placement rule live here once.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * The ITEM CATALOG. Which item id has which footprint is catalog data (client
 * `FALLBACK_ITEM_CATALOG`, server `itemCatalog.ts`); this module only owns the
 * grid geometry and the placement predicate. A footprint passed in from the
 * catalog keeps the two layers from duplicating each other.
 *
 * DETERMINISM
 * -----------
 * Pure functions, no RNG, no clock. A placement answer depends only on grid,
 * footprint, position and occupied set.
 *
 * BLACK-HOLE CLASSIFIER
 * -------------------
 * Unknown input stays observable: out-of-bounds is `false`, not a throw, and an
 * id this module does not name is simply not placeable — never silently mapped
 * to a default size or dropped into a default cell.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Grid geometry
// ─────────────────────────────────────────────────────────────────────────────

/** Grid dimensions in cells: w columns, h rows. */
export interface D2GridSize {
  readonly w: number;
  readonly h: number;
}

/** An item's footprint in grid cells: w columns, h rows. */
export interface D2ItemFootprint {
  readonly w: number;
  readonly h: number;
}

/** A cell index in row-major order: `y * grid.w + x`. */
export type D2CellIndex = number;

/** The (x, y) of a cell. x is the column, y is the row. */
export interface D2Cell {
  readonly x: number;
  readonly y: number;
}

/** Total cells in a grid. */
export function d2GridCellCount(grid: D2GridSize): number {
  return grid.w * grid.h;
}

/** The row-major index of cell (x, y). Out-of-bounds coordinates yield an index
 * outside [0, cellCount) — callers bounds-check with `d2GridPositionValid`
 * first. */
export function d2GridCellIndex(x: number, y: number, grid: D2GridSize): D2CellIndex {
  return y * grid.w + x;
}

/** The (x, y) of a cell index. */
export function d2CellToXY(index: D2CellIndex, grid: D2GridSize): D2Cell {
  return { x: index % grid.w, y: Math.floor(index / grid.w) };
}

/** Is (x, y) inside the grid? */
export function d2GridPositionValid(x: number, y: number, grid: D2GridSize): boolean {
  return x >= 0 && y >= 0 && x < grid.w && y < grid.h;
}

/** Every cell index an item with `footprint` at (x, y) occupies, row-major. */
export function d2ItemCells(
  footprint: D2ItemFootprint,
  x: number,
  y: number,
  grid: D2GridSize,
): D2CellIndex[] {
  const cells: D2CellIndex[] = [];
  for (let dy = 0; dy < footprint.h; dy += 1) {
    for (let dx = 0; dx < footprint.w; dx += 1) {
      cells.push(d2GridCellIndex(x + dx, y + dy, grid));
    }
  }
  return cells;
}

// ─────────────────────────────────────────────────────────────────────────────
// Placement
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Can an item with `footprint` be placed at (x, y) in `grid` without
 * overlapping `occupied`?
 *
 * PURE and TOTAL: out-of-bounds is `false`, not a throw, because a drag preview
 * asks this every frame with the cursor half outside the grid. `occupied` is a
 * set of `d2GridCellIndex` values.
 *
 * This is the whole placement rule — no rotation, no auto-sort, no slot
 * snapping. An item that does not fit where you put it is a placement the
 * player sees refused, not one the system quietly relocates.
 */
export function d2CanPlaceItem(
  grid: D2GridSize,
  footprint: D2ItemFootprint,
  x: number,
  y: number,
  occupied: ReadonlySet<D2CellIndex>,
): boolean {
  if (!d2GridPositionValid(x, y, grid)) return false;
  if (x + footprint.w > grid.w || y + footprint.h > grid.h) return false;
  for (const cell of d2ItemCells(footprint, x, y, grid)) {
    if (occupied.has(cell)) return false;
  }
  return true;
}

/** An item placed in the grid. */
export interface D2GridItem {
  readonly instanceId: string;
  readonly itemId: string;
  readonly x: number;
  readonly y: number;
  readonly footprint: D2ItemFootprint;
}

/** The cells a placed item occupies. */
export function d2GridItemCells(item: D2GridItem, grid: D2GridSize): D2CellIndex[] {
  return d2ItemCells(item.footprint, item.x, item.y, grid);
}
