import type { IDisposable } from '../lifecycle';

export type FogCellState = 0 | 1 | 2;

export interface FogOfWarOptions {
  width?: number;
  height?: number;
  updateInterval?: number;
}

export interface FogSightSource {
  /** World-space X of the sight source. */
  readonly x: number;
  /** World-space Z of the sight source. */
  readonly z: number;
  /** Radius in world metres. Converted to cell units by `metresPerCell`. */
  readonly radius: number;
  /** Higher values override lower ones when cells overlap. */
  readonly priority: number;
}

/**
 * World metres per fog cell. Fixed so the raster is deterministic: every source
 * maps to the same cells regardless of frame time or update cadence.
 */
export const FOG_METRES_PER_CELL = 2;

export class FogOfWarSystem implements IDisposable {
  private readonly width: number;
  private readonly height: number;
  private readonly cells: Uint8Array;
  private readonly updateInterval: number;
  private timer = 0;
  /** Pending sight sources, cleared each raster pass. */
  private sources: FogSightSource[] = [];

  constructor(options: FogOfWarOptions = {}) {
    this.width = options.width ?? 128;
    this.height = options.height ?? 128;
    this.updateInterval = Math.max(0.05, options.updateInterval ?? 0.1);
    this.cells = new Uint8Array(this.width * this.height);
  }

  initialize(): void {
    this.cells.fill(0);
  }

  /**
   * Register a sight source for the next raster pass. Sources accumulate until
   * `update()` runs, so multiple systems can contribute in one tick.
   */
  addSightSource(x: number, z: number, radius: number, priority: number = 1): void {
    this.sources.push({ x, z, radius, priority });
  }

  update(dt: number): void {
    this.timer += dt;
    if (this.timer < this.updateInterval) return;
    this.timer = 0;

    // Deterministic raster: every cell starts unrevealed (0). Sources are
    // applied in priority order; higher priority wins on overlap.
    this.cells.fill(0);
    const sources = [...this.sources].sort((a, b) => b.priority - a.priority);
    this.sources.length = 0;

    for (const src of sources) {
      const cx = Math.floor(src.x / FOG_METRES_PER_CELL);
      const cz = Math.floor(src.z / FOG_METRES_PER_CELL);
      const cr = Math.ceil(src.radius / FOG_METRES_PER_CELL);
      const minX = Math.max(0, cx - cr);
      const maxX = Math.min(this.width - 1, cx + cr);
      const minZ = Math.max(0, cz - cr);
      const maxZ = Math.min(this.height - 1, cz + cr);
      const r2 = (src.radius * src.radius) / (FOG_METRES_PER_CELL * FOG_METRES_PER_CELL);

      for (let x = minX; x <= maxX; x += 1) {
        const dx2 = (x - cx) * (x - cx);
        if (dx2 > r2) continue;
        for (let z = minZ; z <= maxZ; z += 1) {
          const dz2 = (z - cz) * (z - cz);
          if (dx2 + dz2 <= r2) {
            const cell = z * this.width + x;
            if (this.cells[cell] < src.priority) {
              this.cells[cell] = src.priority;
            }
          }
        }
      }
    }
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
    this.sources.length = 0;
  }
}
