/**
 * 2-systems/gameplay/systems/grid/GridChain.ts
 * Fixed-step segment chain — snake body with grid-aligned movement.
 *
 * Used by: Meong (q2_meong) — snake body is a reusable segment chain.
 *
 * Each segment follows the one ahead at a fixed grid step. The head moves in
 * grid units, and body segments trail behind with a one-step delay per segment.
 */

export interface GridChainConfig {
  /** Grid step size, in metres. */
  stepSize: number;
  /** Maximum number of segments in the chain. */
  maxSegments: number;
}

export const DEFAULT_GRID_CHAIN_CONFIG: GridChainConfig = {
  stepSize: 0.7,
  maxSegments: 50,
};

export interface GridChainSegment {
  x: number;
  z: number;
}

export interface GridChainState {
  /** Head position. */
  head: { x: number; z: number };
  /** Body segments, oldest first (index 0 is the tail). */
  segments: GridChainSegment[];
  /** Segment count. */
  length: number;
}

export class GridChain {
  private readonly config: Required<GridChainConfig>;
  private segments: GridChainSegment[];
  private heading: { x: number; z: number };

  constructor(config: GridChainConfig = DEFAULT_GRID_CHAIN_CONFIG) {
    this.config = { ...DEFAULT_GRID_CHAIN_CONFIG, ...config };
    this.segments = [];
    this.heading = { x: 0, z: 1 };
  }

  /** Initialize the chain with a starting position and heading. */
  init(startX: number, startZ: number, headingX: number, headingZ: number): void {
    this.segments = [{ x: startX, z: startZ }];
    this.heading = { x: headingX, z: headingZ };
  }

  /** Move the head one step in the current heading direction. */
  step(): void {
    const head = this.segments[0];
    const newHead = {
      x: head.x + this.heading.x * this.config.stepSize,
      z: head.z + this.heading.z * this.config.stepSize,
    };

    // Shift all segments: new head at front, drop tail if over max.
    this.segments.unshift(newHead);
    if (this.segments.length > this.config.maxSegments) {
      this.segments.pop();
    }
  }

  /** Set the heading direction (normalized). */
  setHeading(x: number, z: number): void {
    const len = Math.hypot(x, z);
    if (len > 0) {
      this.heading = { x: x / len, z: z / len };
    }
  }

  /** Grow the chain by one segment (adds at tail). */
  grow(): void {
    const tail = this.segments[this.segments.length - 1];
    this.segments.push({ x: tail.x, z: tail.z });
  }

  /** Check if the head collides with any body segment. */
  selfCollides(): boolean {
    const head = this.segments[0];
    for (let i = 1; i < this.segments.length; i++) {
      if (Math.abs(head.x - this.segments[i].x) < 0.1 && Math.abs(head.z - this.segments[i].z) < 0.1) {
        return true;
      }
    }
    return false;
  }

  getState(): GridChainState {
    return {
      head: { ...this.segments[0] },
      segments: [...this.segments],
      length: this.segments.length,
    };
  }

  reset(): void {
    this.segments = [];
    this.heading = { x: 0, z: 1 };
  }
}
