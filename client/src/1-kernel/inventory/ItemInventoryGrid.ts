/**
 * ItemInventoryGrid — Diablo-2-style 2D grid inventory container.
 *
 * A fixed-width grid of cells. Items occupy a width×height rectangle of cells
 * and may be rotated (90°) when the rotated footprint fits. The grid tracks
 * which item id owns each cell so placement, removal, and queries are O(1) per
 * cell touched.
 *
 * Deterministic: all coordinates, sizes, and rotations are plain integers.
 * No DOM, no rendering, no wall-clock.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type GridCoord = { readonly x: number; readonly y: number };
export type ItemSize = { readonly width: number; readonly height: number };

export interface GridItem {
  /** Stable item id. */
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** 0 = upright, 1 = rotated 90°. */
  readonly rotation: 0 | 1;
  /** Top-left cell of the item's footprint. -1,-1 when not placed. */
  readonly x: number;
  readonly y: number;
}

export interface PlaceResult {
  readonly ok: boolean;
  /** Grid coords of the placed item (top-left). */
  readonly x: number;
  readonly y: number;
  /** Rotation used. */
  readonly rotation: 0 | 1;
  /** Reason when ok === false. */
  readonly reason: 'outOfBounds' | 'collision' | 'duplicate' | 'unknown';
}

export interface ItemInventoryGridOptions {
  readonly width: number;
  readonly height: number;
}

export class ItemInventoryGrid {
  private readonly width: number;
  private readonly height: number;
  /** cell → item id occupying it, null when empty. */
  private readonly cells: Array<string | null>;
  /** item id → placed GridItem. */
  private readonly items = new Map<string, GridItem>();

  constructor(options: ItemInventoryGridOptions) {
    this.width = Math.max(1, options.width);
    this.height = Math.max(1, options.height);
    this.cells = new Array(this.width * this.height).fill(null);
  }

  /** Grid width in cells. */
  get gridWidth(): number {
    return this.width;
  }

  /** Grid height in cells. */
  get gridHeight(): number {
    return this.height;
  }

  /** Number of items currently placed. */
  get itemCount(): number {
    return this.items.size;
  }

  /** Number of empty cells. */
  get emptyCellCount(): number {
    let empty = 0;
    for (let i = 0; i < this.cells.length; i += 1) {
      if (this.cells[i] === null) empty += 1;
    }
    return empty;
  }

  /** Whether an item with this id is currently placed. */
  hasItem(id: string): boolean {
    return this.items.has(id);
  }

  /** Get a placed item by id. */
  getItem(id: string): GridItem | null {
    return this.items.get(id) ?? null;
  }

  /** All placed items. */
  get itemsPlaced(): readonly GridItem[] {
    return [...this.items.values()];
  }

  /**
   * Compute the footprint of an item at (x, y) with the given rotation.
   * Returns null when the footprint would leave the grid.
   */
  private footprint(
    id: string,
    x: number,
    y: number,
    rotation: 0 | 1,
  ): { cells: number[]; width: number; height: number } | null {
    const item = this.items.get(id);
    if (!item) return null;
    const w = rotation === 0 ? item.width : item.height;
    const h = rotation === 0 ? item.height : item.width;
    if (x < 0 || y < 0 || x + w > this.width || y + h > this.height) return null;
    const occupied: number[] = [];
    for (let dy = 0; dy < h; dy += 1) {
      for (let dx = 0; dx < w; dx += 1) {
        occupied.push((y + dy) * this.width + (x + dx));
      }
    }
    return { cells: occupied, width: w, height: h };
  }

  /**
   * Check whether an item can be placed at (x, y) with the given rotation,
   * without actually placing it. Respects existing occupants (an item may be
   * "moved" to its own current cells without colliding with itself).
   */
  canPlaceAt(
    id: string,
    x: number,
    y: number,
    rotation: 0 | 1 = 0,
  ): { ok: boolean; reason?: PlaceResult['reason'] } {
    const item = this.items.get(id);
    if (!item) return { ok: false, reason: 'unknown' };

    const fp = this.footprint(id, x, y, rotation);
    if (!fp) return { ok: false, reason: 'outOfBounds' };

    for (const cell of fp.cells) {
      const occupant = this.cells[cell];
      if (occupant !== null && occupant !== id) {
        return { ok: false, reason: 'collision' };
      }
    }
    return { ok: true };
  }

  /**
   * Place an item at (x, y) with the given rotation. Returns a PlaceResult.
   * Fails when out of bounds, colliding with another item, or the id is already
   * placed elsewhere.
   */
  placeAt(
    id: string,
    x: number,
    y: number,
    rotation: 0 | 1 = 0,
  ): PlaceResult {
    const item = this.items.get(id);
    if (!item) return { ok: false, x, y, rotation, reason: 'unknown' };
    if (item.x !== -1 || item.y !== -1) {
      return { ok: false, x: item.x, y: item.y, rotation: item.rotation, reason: 'duplicate' };
    }

    const check = this.canPlaceAt(id, x, y, rotation);
    if (!check.ok) {
      return { ok: false, x, y, rotation, reason: check.reason ?? 'unknown' };
    }

    const fp = this.footprint(id, x, y, rotation)!;
    for (const cell of fp.cells) this.cells[cell] = id;
    this.items.set(id, { ...item, x, y, rotation });
    return { ok: true, x, y, rotation, reason: 'unknown' };
  }

  /** Remove a placed item and free its cells. Returns the removed item or null. */
  remove(id: string): GridItem | null {
    const item = this.items.get(id);
    if (!item) return null;
    if (item.x === -1 || item.y === -1) return item;

    const fp = this.footprint(id, item.x, item.y, item.rotation);
    if (fp) {
      for (const cell of fp.cells) this.cells[cell] = null;
    }
    this.items.set(id, { ...item, x: -1, y: -1 });
    return item;
  }

  /** Move an already-placed item to a new cell/rotation. Fails on collision. */
  move(id: string, x: number, y: number, rotation: 0 | 1 = 0): PlaceResult {
    const item = this.items.get(id);
    if (!item || item.x === -1 || item.y === -1) {
      return { ok: false, x, y, rotation, reason: 'unknown' };
    }
    // Clear old footprint.
    const oldFp = this.footprint(id, item.x, item.y, item.rotation);
    if (oldFp) {
      for (const cell of oldFp.cells) this.cells[cell] = null;
    }
    const result = this.placeAt(id, x, y, rotation);
    if (!result.ok) {
      // Restore old placement.
      this.placeAt(id, item.x, item.y, item.rotation);
    }
    return result;
  }

  /** Rotate an item 90° in place when the rotated footprint fits. */
  rotate(id: string): PlaceResult {
    const item = this.items.get(id);
    if (!item || item.x === -1 || item.y === -1) {
      return { ok: false, x: -1, y: -1, rotation: 0, reason: 'unknown' };
    }
    const nextRotation: 0 | 1 = item.rotation === 0 ? 1 : 0;
    return this.move(id, item.x, item.y, nextRotation);
  }

  /** Swap two placed items' positions (and optionally rotations). */
  swap(idA: string, idB: string): { ok: boolean; reason?: string } {
    const a = this.items.get(idA);
    const b = this.items.get(idB);
    if (!a || !b || a.x === -1 || a.y === -1 || b.x === -1 || b.y === -1) {
      return { ok: false, reason: 'unknown' };
    }
    // Clear both footprints.
    for (const id of [idA, idB]) {
      const item = this.items.get(id)!;
      const fp = this.footprint(id, item.x, item.y, item.rotation);
      if (fp) for (const cell of fp.cells) this.cells[cell] = null;
    }
    // Try placing A at B's spot and B at A's spot.
    const resA = this.placeAt(idA, b.x, b.y, b.rotation);
    const resB = this.placeAt(idB, a.x, a.y, a.rotation);
    if (!resA.ok || !resB.ok) {
      // Restore original.
      this.placeAt(idA, a.x, a.y, a.rotation);
      this.placeAt(idB, b.x, b.y, b.rotation);
      return { ok: false, reason: 'collision' };
    }
    return { ok: true };
  }

  /** Clear the entire grid. */
  clear(): void {
    for (let i = 0; i < this.cells.length; i += 1) this.cells[i] = null;
    this.items.clear();
  }

  /**
   * Find the first empty top-left cell where an item of the given size fits,
   * scanning row by row. Optionally prefers upright over rotated. Returns null
   * when nowhere fits.
   */
  findEmptySpot(
    width: number,
    height: number,
    preferUpright = true,
  ): { x: number; y: number; rotation: 0 | 1 } | null {
    const rotations: (0 | 1)[] = preferUpright ? [0, 1] : [1, 0];
    for (const rotation of rotations) {
      const w = rotation === 0 ? width : height;
      const h = rotation === 0 ? height : width;
      for (let y = 0; y + h <= this.height; y += 1) {
        for (let x = 0; x + w <= this.width; x += 1) {
          let fits = true;
          for (let dy = 0; dy < h && fits; dy += 1) {
            for (let dx = 0; dx < w; dx += 1) {
              if (this.cells[(y + dy) * this.width + (x + dx)] !== null) {
                fits = false;
                break;
              }
            }
          }
          if (fits) return { x, y, rotation };
        }
      }
    }
    return null;
  }

  /**
   * Auto-pack all placed items into a compact left-aligned arrangement,
   * preserving each item's current rotation. Returns the list of items that
   * moved. Items are repacked in insertion order.
   */
  autoPack(): string[] {
    const moved: string[] = [];
    // Collect items in insertion order.
    const ordered = [...this.items.values()].filter((i) => i.x !== -1 || i.y !== -1);
    // Clear grid.
    for (let i = 0; i < this.cells.length; i += 1) this.cells[i] = null;
    for (const item of ordered) {
      const spot = this.findEmptySpot(item.width, item.height, true);
      if (!spot) continue;
      const res = this.placeAt(item.id, spot.x, spot.y, item.rotation);
      if (res.ok && (res.x !== item.x || res.y !== item.y || res.rotation !== item.rotation)) {
        moved.push(item.id);
      }
    }
    return moved;
  }
}
