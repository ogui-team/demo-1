/**
 * 2-systems/gameplay/systems/terrain/DestructibleBlockGrid.ts
 * Destructible block terrain — occupancy grid, not removed meshes.
 *
 * Used by: Underground (q2_underground) — dug dirt is a block grid.
 *
 * A 2D grid of blocks, each either solid or empty. Digging removes a block
 * from the grid; the mesh is a visual representation of the grid state.
 */

export interface DestructibleBlockGridConfig {
  width: number;
  height: number;
  blockSize: number;
}

export const DEFAULT_DESTRUCTIBLE_BLOCK_GRID_CONFIG: DestructibleBlockGridConfig = {
  width: 16,
  height: 16,
  blockSize: 1.0,
};

export interface BlockCell {
  solid: boolean;
}

export class DestructibleBlockGrid {
  private readonly config: Required<DestructibleBlockGridConfig>;
  private readonly blocks: BlockCell[];

  constructor(config: DestructibleBlockGridConfig = DEFAULT_DESTRUCTIBLE_BLOCK_GRID_CONFIG) {
    this.config = { ...DEFAULT_DESTRUCTIBLE_BLOCK_GRID_CONFIG, ...config };
    this.blocks = new Array(this.config.width * this.config.height);
    for (let i = 0; i < this.blocks.length; i++) {
      this.blocks[i] = { solid: true };
    }
  }

  /** Convert world position to block index. Returns null if out of bounds. */
  worldToBlock(x: number, z: number): number | null {
    const bx = Math.floor(x / this.config.blockSize);
    const bz = Math.floor(z / this.config.blockSize);
    if (bx < 0 || bx >= this.config.width || bz < 0 || bz >= this.config.height) return null;
    return bz * this.config.width + bx;
  }

  /** Check if a block at world position is solid. */
  isSolid(x: number, z: number): boolean {
    const idx = this.worldToBlock(x, z);
    if (idx === null) return false;
    return this.blocks[idx].solid;
  }

  /** Dig (remove) a block at world position. Returns true if a block was removed. */
  dig(x: number, z: number): boolean {
    const idx = this.worldToBlock(x, z);
    if (idx === null) return false;
    if (this.blocks[idx].solid) {
      this.blocks[idx].solid = false;
      return true;
    }
    return false;
  }

  /** Restore a block at world position. */
  restore(x: number, z: number): boolean {
    const idx = this.worldToBlock(x, z);
    if (idx === null) return false;
    this.blocks[idx].solid = true;
    return true;
  }

  /** Get the world position of a block's centre. */
  blockCenter(bx: number, bz: number): { x: number; z: number } {
    return {
      x: (bx + 0.5) * this.config.blockSize,
      z: (bz + 0.5) * this.config.blockSize,
    };
  }

  get width(): number {
    return this.config.width;
  }

  get height(): number {
    return this.config.height;
  }

  get blockSize(): number {
    return this.config.blockSize;
  }

  reset(): void {
    for (let i = 0; i < this.blocks.length; i++) {
      this.blocks[i] = { solid: true };
    }
  }
}
