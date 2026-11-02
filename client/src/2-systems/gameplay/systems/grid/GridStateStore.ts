/**
 * 2-systems/gameplay/systems/grid/GridStateStore.ts
 * Persistent grid state with dirty flags — painted tiles live in a store.
 *
 * Used by: Streemerz (q2_streemerz) — painted tiles in a grid store.
 *
 * A 2D grid of cells, each with a state value and a dirty flag. The dirty flag
 * lets the renderer know which cells changed since the last frame, avoiding
 * full-grid scans.
 */

export interface GridCell {
  state: number;
  dirty: boolean;
}

export interface GridStateStoreConfig {
  width: number;
  height: number;
  cellSize: number;
  defaultState: number;
}

export const DEFAULT_GRID_STATE_STORE_CONFIG: GridStateStoreConfig = {
  width: 32,
  height: 32,
  cellSize: 1.0,
  defaultState: 0,
};

export class GridStateStore {
  private readonly config: Required<GridStateStoreConfig>;
  private readonly cells: GridCell[];
  private readonly dirtyCells: Set<number> = new Set();

  constructor(config: GridStateStoreConfig = DEFAULT_GRID_STATE_STORE_CONFIG) {
    this.config = { ...DEFAULT_GRID_STATE_STORE_CONFIG, ...config };
    this.cells = new Array(this.config.width * this.config.height);
    for (let i = 0; i < this.cells.length; i++) {
      this.cells[i] = { state: this.config.defaultState, dirty: false };
    }
  }

  /** Convert world position to grid cell index. Returns null if out of bounds. */
  worldToCell(x: number, z: number): number | null {
    const cx = Math.floor(x / this.config.cellSize);
    const cz = Math.floor(z / this.config.cellSize);
    if (cx < 0 || cx >= this.config.width || cz < 0 || cz >= this.config.height) return null;
    return cz * this.config.width + cx;
  }

  /** Get cell state at grid coordinates. */
  getState(cx: number, cz: number): number | null {
    const idx = this.worldToCell(cx * this.config.cellSize, cz * this.config.cellSize);
    if (idx === null) return null;
    return this.cells[idx].state;
  }

  /** Set cell state and mark dirty. */
  setState(x: number, z: number, state: number): boolean {
    const idx = this.worldToCell(x, z);
    if (idx === null) return false;
    if (this.cells[idx].state !== state) {
      this.cells[idx].state = state;
      this.cells[idx].dirty = true;
      this.dirtyCells.add(idx);
    }
    return true;
  }

  /** Get all dirty cell indices since last clear. */
  getDirtyIndices(): number[] {
    return Array.from(this.dirtyCells);
  }

  /** Clear all dirty flags. Call this after rendering dirty cells. */
  clearDirty(): void {
    for (const idx of this.dirtyCells) {
      this.cells[idx].dirty = false;
    }
    this.dirtyCells.clear();
  }

  /** Check if a cell is dirty. */
  isDirty(x: number, z: number): boolean {
    const idx = this.worldToCell(x, z);
    if (idx === null) return false;
    return this.cells[idx].dirty;
  }

  /** Fill the entire grid with a state. */
  fill(state: number): void {
    for (let i = 0; i < this.cells.length; i++) {
      this.cells[i].state = state;
      this.cells[i].dirty = true;
      this.dirtyCells.add(i);
    }
  }

  get width(): number {
    return this.config.width;
  }

  get height(): number {
    return this.config.height;
  }

  get cellSize(): number {
    return this.config.cellSize;
  }

  reset(): void {
    for (let i = 0; i < this.cells.length; i++) {
      this.cells[i] = { state: this.config.defaultState, dirty: false };
    }
    this.dirtyCells.clear();
  }
}
