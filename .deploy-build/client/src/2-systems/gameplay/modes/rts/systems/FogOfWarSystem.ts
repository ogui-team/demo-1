import type { IDisposable } from '../lifecycle';

export type FogCellState = 0 | 1 | 2;

export interface FogOfWarOptions {
  width?: number;
  height?: number;
  updateInterval?: number;
}

export class FogOfWarSystem implements IDisposable {
  private readonly width: number;
  private readonly height: number;
  private readonly cells: Uint8Array;
  private readonly updateInterval: number;
  private timer = 0;

  constructor(options: FogOfWarOptions = {}) {
    this.width = options.width ?? 128;
    this.height = options.height ?? 128;
    this.updateInterval = Math.max(0.05, options.updateInterval ?? 0.1);
    this.cells = new Uint8Array(this.width * this.height);
  }

  initialize(): void {
    this.cells.fill(0);
  }

  update(dt: number): void {
    this.timer += dt;
    if (this.timer < this.updateInterval) return;
    this.timer = 0;
    // TODO: Rasterize sight sources into the fog grid in a deterministic way.
  }

  getFogCells(): Uint8Array {
    return this.cells;
  }

  setCell(x: number, y: number, state: FogCellState): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    this.cells[y * this.width + x] = state;
  }

  dispose(): void {
    this.timer = 0;
  }
}
