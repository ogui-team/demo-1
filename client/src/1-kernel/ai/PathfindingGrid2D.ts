/**
 * PathfindingGrid2D — grid-based A* pathfinding for monster navigation.
 *
 * A rectangular grid of walkable/blocked cells. A* finds the shortest path
 * between two cells, with optional diagonal movement and a movement-cost map
 * (e.g. terrain slow zones). Path smoothing collapses collinear segments so
 * monsters cut corners instead of moving strictly cell-to-cell.
 *
 * Deterministic: all coordinates are integers, tie-breaking is stable. No
 * Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type NavCell = { readonly x: number; readonly y: number };

export interface PathfindingOptions {
  /** Allow diagonal movement (8 directions). Default true. */
  readonly allowDiagonal?: boolean;
  /** Diagonal movement cost multiplier vs orthogonal (sqrt(2) default). */
  readonly diagonalCost?: number;
  /** Maximum nodes to search before giving up. Default 2000. */
  readonly maxNodes?: number;
  /** When true, a blocked destination still returns the closest reachable path. */
  readonly allowFallback?: boolean;
}

interface GridNode {
  x: number;
  y: number;
  g: number; // cost from start
  h: number; // heuristic to goal
  f: number; // g + h
  closed: boolean;
  parentX: number;
  parentY: number;
}

interface PathRequest {
  readonly start: NavCell;
  readonly goal: NavCell;
  readonly options: PathfindingOptions;
}

const DEFAULT_OPTIONS: Required<PathfindingOptions> = {
  allowDiagonal: true,
  diagonalCost: Math.SQRT2,
  maxNodes: 2000,
  allowFallback: true,
};

/** Result of a pathfinding query. */
export interface PathResult {
  readonly ok: boolean;
  /** The path as an array of cells from start to goal (inclusive). Empty when not ok. */
  readonly path: NavCell[];
  readonly nodesExamined: number;
  /** Reason when ok === false. */
  readonly reason: 'startBlocked' | 'goalBlocked' | 'noPath' | 'sameCell' | 'outOfBounds';
}

function cellKey(x: number, y: number): string {
  return `${x},${y}`;
}

export class PathfindingGrid2D {
  private readonly width: number;
  private readonly height: number;
  /** walkable[x + y*width] — true when the cell can be walked on. */
  private readonly walkable: Uint8Array;
  /** movement cost multiplier per cell (1.0 = normal). */
  private readonly costMap: Float32Array;
  private readonly options: Required<PathfindingOptions>;

  constructor(width: number, height: number, options: PathfindingOptions = {}) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.walkable = new Uint8Array(this.width * this.height);
    for (let i = 0; i < this.walkable.length; i += 1) this.walkable[i] = 1;
    this.costMap = new Float32Array(this.width * this.height);
    for (let i = 0; i < this.costMap.length; i += 1) this.costMap[i] = 1;
  }

  /** Grid width in cells. */
  get gridWidth(): number {
    return this.width;
  }

  /** Grid height in cells. */
  get gridHeight(): number {
    return this.height;
  }

  /** Whether a cell is walkable. */
  isWalkable(x: number, y: number): boolean {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return false;
    return this.walkable[y * this.width + x] === 1;
  }

  /** Mark a cell walkable or blocked. */
  setWalkable(x: number, y: number, walkable: boolean): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    this.walkable[y * this.width + x] = walkable ? 1 : 0;
  }

  /** Mark a rectangular region blocked or walkable. */
  setRegion(x0: number, y0: number, x1: number, y1: number, walkable: boolean): void {
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        this.setWalkable(x, y, walkable);
      }
    }
  }

  /** Movement cost multiplier for a cell (default 1). */
  setCost(x: number, y: number, cost: number): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    this.costMap[y * this.width + x] = Math.max(0.1, cost);
  }

  /** Get movement cost multiplier for a cell. */
  getCost(x: number, y: number): number {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) return 1;
    return this.costMap[y * this.width + x];
  }

  /**
   * Find a path from start to goal. Returns a PathResult.
   * Cells are clamped into bounds; start/goal outside bounds => outOfBounds.
   */
  findPath(start: NavCell, goal: NavCell, options: PathfindingOptions = {}): PathResult {
    const opt = { ...this.options, ...options };

    if (!this.inBounds(start.x, start.y) || !this.inBounds(goal.x, goal.y)) {
      return { ok: false, path: [], nodesExamined: 0, reason: 'outOfBounds' };
    }

    if (start.x === goal.x && start.y === goal.y) {
      return { ok: true, path: [{ x: start.x, y: start.y }], nodesExamined: 1, reason: 'sameCell' };
    }

    if (!this.isWalkable(start.x, start.y)) {
      return { ok: false, path: [], nodesExamined: 0, reason: 'startBlocked' };
    }

    if (!this.isWalkable(goal.x, goal.y)) {
      if (!opt.allowFallback) {
        return { ok: false, path: [], nodesExamined: 0, reason: 'goalBlocked' };
      }
      // Fallback: search anyway, will return closest reachable.
    }

    const open: GridNode[] = [];
    const closed = new Set<string>();
    const gScore = new Map<string, number>();
    const parent = new Map<string, { x: number; y: number }>();

    const startKey = cellKey(start.x, start.y);
    gScore.set(startKey, 0);
    open.push({ x: start.x, y: start.y, g: 0, h: this.heuristic(start.x, start.y, goal.x, goal.y), f: 0, closed: false, parentX: start.x, parentY: start.y });

    let bestNode: GridNode | null = null;
    let bestF = Infinity;
    let nodesExamined = 0;

    const dirs = this.options.allowDiagonal
      ? [
          { dx: 0, dy: -1, cost: 1 },
          { dx: 0, dy: 1, cost: 1 },
          { dx: -1, dy: 0, cost: 1 },
          { dx: 1, dy: 0, cost: 1 },
          { dx: -1, dy: -1, cost: this.options.diagonalCost },
          { dx: 1, dy: 1, cost: this.options.diagonalCost },
          { dx: -1, dy: 1, cost: this.options.diagonalCost },
          { dx: 1, dy: -1, cost: this.options.diagonalCost },
        ]
      : [
          { dx: 0, dy: -1, cost: 1 },
          { dx: 0, dy: 1, cost: 1 },
          { dx: -1, dy: 0, cost: 1 },
          { dx: 1, dy: 0, cost: 1 },
        ];

    while (open.length > 0 && nodesExamined < opt.maxNodes) {
      // Pop lowest f (stable tie-break by insertion order).
      let bestIdx = 0;
      for (let i = 1; i < open.length; i += 1) {
        if (open[i].f < open[bestIdx].f) bestIdx = i;
      }
      const current = open.splice(bestIdx, 1)[0];
      nodesExamined += 1;

      const ck = cellKey(current.x, current.y);
      if (closed.has(ck)) continue;
      closed.add(ck);

      if (current.x === goal.x && current.y === goal.y) {
        return {
          ok: true,
          path: this.reconstruct(parent, current.x, current.y, start.x, start.y),
          nodesExamined,
          reason: 'sameCell',
        };
      }

      // Track best reachable node for fallback.
      if (current.f < bestF) {
        bestF = current.f;
        bestNode = current;
      }

      for (const d of dirs) {
        const nx = current.x + d.dx;
        const ny = current.y + d.dy;
        if (!this.inBounds(nx, ny)) continue;
        if (!this.isWalkable(nx, ny)) continue;
        const nk = cellKey(nx, ny);
        if (closed.has(nk)) continue;

        const moveCost = d.cost * this.getCost(nx, ny);
        const tentativeG = current.g + moveCost;
        const prevG = gScore.get(nk);
        if (prevG !== undefined && tentativeG >= prevG) continue;

        gScore.set(nk, tentativeG);
        parent.set(nk, { x: current.x, y: current.y });
        const h = this.heuristic(nx, ny, goal.x, goal.y);
        open.push({ x: nx, y: ny, g: tentativeG, h, f: tentativeG + h, closed: false, parentX: current.x, parentY: current.y });
      }
    }

    // No path found.
    if (opt.allowFallback && bestNode) {
      return {
        ok: true,
        path: this.reconstruct(parent, bestNode.x, bestNode.y, start.x, start.y),
        nodesExamined,
        reason: 'sameCell',
      };
    }
    return { ok: false, path: [], nodesExamined, reason: 'noPath' };
  }

  /** Smooth a path by removing collinear intermediate cells. */
  smoothPath(path: ReadonlyArray<NavCell>): NavCell[] {
    if (path.length <= 2) return [...path];
    const smoothed: NavCell[] = [{ ...path[0] }];
    let cursor = 0;
    while (cursor < path.length - 1) {
      let farthest = cursor + 1;
      // Jump as far as possible while staying collinear with cursor.
      for (let j = cursor + 2; j < path.length; j += 1) {
        if (this.collinear(path[cursor], path[farthest], path[j])) {
          farthest = j;
        } else {
          break;
        }
      }
      smoothed.push({ ...path[farthest] });
      cursor = farthest;
    }
    return smoothed;
  }

  /** Straight-line distance check between two cells (no obstacles). */
  lineOfSight(a: NavCell, b: NavCell): boolean {
    const x0 = a.x, y0 = a.y;
    const x1 = b.x, y1 = b.y;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let x = x0, y = y0;
    while (true) {
      if (!this.isWalkable(x, y)) return false;
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
    return true;
  }

  /** Neighbor cells of a cell (orthogonal + optional diagonal). */
  neighbors(x: number, y: number): NavCell[] {
    const out: NavCell[] = [];
    const dirs = this.options.allowDiagonal
      ? [-1, 0, 1]
      : [-1, 0, 1];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx === 0 && dy === 0) continue;
        if (!this.options.allowDiagonal && dx !== 0 && dy !== 0) continue;
        const nx = x + dx, ny = y + dy;
        if (this.inBounds(nx, ny) && this.isWalkable(nx, ny)) {
          out.push({ x: nx, y: ny });
        }
      }
    }
    return out;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private inBounds(x: number, y: number): boolean {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }

  private heuristic(ax: number, ay: number, bx: number, by: number): number {
    const dx = Math.abs(ax - bx);
    const dy = Math.abs(ay - by);
    if (this.options.allowDiagonal) {
      return Math.min(dx, dy) * this.options.diagonalCost + Math.abs(dx - dy);
    }
    return dx + dy;
  }

  private reconstruct(
    parent: Map<string, { x: number; y: number }>,
    x: number,
    y: number,
    sx: number,
    sy: number,
  ): NavCell[] {
    const path: NavCell[] = [];
    let cx = x, cy = y;
    while (true) {
      path.push({ x: cx, y: cy });
      if (cx === sx && cy === sy) break;
      const p = parent.get(cellKey(cx, cy));
      if (!p) break;
      cx = p.x;
      cy = p.y;
    }
    path.reverse();
    return path;
  }

  private collinear(a: NavCell, b: NavCell, c: NavCell): boolean {
    // Cross product of (b-a) and (c-a); zero means collinear.
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) === 0;
  }
}
