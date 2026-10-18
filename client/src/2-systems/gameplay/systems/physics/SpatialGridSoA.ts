/**
 * 2-systems/gameplay/systems/physics/SpatialGridSoA.ts
 *
 * Zero-allocation spatial hash grid over numeric indices.
 *
 * Fixed-size power-of-two bucket table with a bitwise hash, so memory is
 * bounded and constant across the whole 100km^2 world. No string cell keys,
 * no Set/Map allocations on the hot path; queries write into a caller-owned
 * Int32Array and return the count written.
 *
 * Linked-list buckets: cellHeads[bucket] is an entity index, cellNext chains.
 */

export interface SpatialGridSoAConfig {
  capacity: number;
  cellSize?: number;
  /** Power of two. Defaults to 1<<18 (262144). */
  bucketCount?: number;
}

export class SpatialGridSoA {
  readonly capacity: number;
  readonly cellSize: number;
  readonly bucketCount: number;
  readonly mask: number;
  readonly invCellSize: number;

  /** bucket -> head entity index, or -1. */
  private readonly cellHeads: Int32Array;
  /** entity index -> next in bucket, or -1. */
  private readonly cellNext: Int32Array;

  // Caller-owned position storage is NOT owned here; the grid only indexes.
  // But for convenience we keep a parallel position snapshot written by insert().
  private readonly posX!: Float32Array;
  private readonly posZ!: Float32Array;
  private readonly active!: Uint8Array;

  private entityCount = 0;

  private readonly visitStamp: Int32Array;
  private queryId = 0;
  private lastCellsVisited = 0;
  private lastCandidatesExamined = 0;
  private lastMatchesFound = 0;

  constructor(config: SpatialGridSoAConfig | number, cellSize?: number, bucketCount?: number) {
    let cap: number;
    let cs: number;
    let bc: number;
    if (typeof config === 'number') {
      cap = config;
      cs = cellSize ?? 16;
      bc = bucketCount ?? (1 << 18);
    } else {
      cap = config.capacity;
      cs = config.cellSize ?? 16;
      bc = config.bucketCount ?? (1 << 18);
    }
    if (!Number.isInteger(cap) || cap <= 0) throw new Error('[SpatialGridSoA] capacity must be positive integer');
    if (!Number.isInteger(bc) || (bc & (bc - 1)) !== 0) throw new Error('[SpatialGridSoA] bucketCount must be power of two');
    this.capacity = cap;
    this.cellSize = Math.max(1, cs);
    this.invCellSize = 1 / this.cellSize;
    this.bucketCount = bc;
    this.mask = bc - 1;
    this.cellHeads = new Int32Array(bc);
    this.cellHeads.fill(-1);
    this.cellNext = new Int32Array(cap);
    this.cellNext.fill(-1);
    this.visitStamp = new Int32Array(cap);
    this.posX = new Float32Array(cap);
    this.posZ = new Float32Array(cap);
    this.active = new Uint8Array(cap);
  }

  get count(): number {
    return this.entityCount;
  }

  get entries(): number {
    return this.entityCount;
  }

  /** Clear all buckets (memset). */
  clear(): void {
    this.cellHeads.fill(-1);
    this.entityCount = 0;
  }

  reset(): void {
    this.clear();
  }

  /** Hash cell coordinates to a bucket index. */
  private hashCell(cx: number, cz: number): number {
    // bitwise hash per addition #4
    return ((cx * 73856093) ^ (cz * 83492791)) & this.mask;
  }

  /** Insert an entity at (x,z). Returns its dense index (== the provided index). */
  insert(index: number, x: number, z: number, y?: number): void {
    if (index < 0 || index >= this.capacity) return;
    const cx = Math.floor(x * this.invCellSize);
    const cz = Math.floor(z * this.invCellSize);
    const bucket = this.hashCell(cx, cz);
    this.posX[index] = x;
    this.posZ[index] = z;
    this.active[index] = 1;
    this.cellNext[index] = this.cellHeads[bucket];
    this.cellHeads[bucket] = index;
    if (index >= this.entityCount) this.entityCount = index + 1;
  }

  /** Alias. */
  add(index: number, x: number, y: number, z: number): void {
    this.insert(index, x, z, y);
  }

  addEntry(index: number, x: number, z: number): void {
    this.insert(index, x, z);
  }

  /** Remove an entity from its bucket chain (cold path: despawn). Marks inactive. */
  remove(index: number): void {
    if (index < 0 || index >= this.capacity) return;
    if (this.active[index] === 0) return;
    this.active[index] = 0;
    // Unlink from its bucket chain by scanning; singly-linked lists need the
    // predecessor, so walk until we find `index` as a `cellNext` target.
    const x = this.posX[index];
    const z = this.posZ[index];
    const bucket = this.hashCell(Math.floor(x * this.invCellSize), Math.floor(z * this.invCellSize));
    let cursor = this.cellHeads[bucket];
    let prev: number | null = null;
    while (cursor !== -1) {
      if (cursor === index) {
        if (prev === null) {
          this.cellHeads[bucket] = this.cellNext[index];
        } else {
          this.cellNext[prev] = this.cellNext[index];
        }
        this.cellNext[index] = -1;
        break;
      }
      prev = cursor;
      cursor = this.cellNext[cursor];
    }
  }

  /** Rebuild buckets from parallel position arrays provided by caller. */
  rebuild(xs: Float32Array | number[], zs: Float32Array | number[], count: number): void {
    this.cellHeads.fill(-1);
    this.entityCount = Math.min(count, this.capacity);
    for (let i = 0; i < this.entityCount; i += 1) {
      const x = xs[i];
      const z = zs[i];
      this.posX[i] = x;
      this.posZ[i] = z;
      this.active[i] = 1;
      const cx = Math.floor(x * this.invCellSize);
      const cz = Math.floor(z * this.invCellSize);
      const bucket = this.hashCell(cx, cz);
      this.cellNext[i] = this.cellHeads[bucket];
      this.cellHeads[bucket] = i;
    }
  }

  /**
   * Query radius. Writes matching indices into `out` (caller-owned). Returns count written.
   * @param centerX world x
   * @param centerZ world z
   * @param radius
   * @param out caller-owned Int32Array
   * @param maxCount max to write (defaults to out.length)
   */
  queryRadius(centerX: number, centerZ: number, radius: number, out: Int32Array, maxCount?: number): number {
    return this.query(centerX, centerZ, radius, out, maxCount);
  }

  query(centerX: number, centerZ: number, radius: number, out: Int32Array, maxCount?: number): number {
    const limit = maxCount !== undefined ? Math.min(maxCount, out.length) : out.length;
    const invCell = this.invCellSize;
    const minCx = Math.floor((centerX - radius) * invCell);
    const maxCx = Math.floor((centerX + radius) * invCell);
    const minCz = Math.floor((centerZ - radius) * invCell);
    const maxCz = Math.floor((centerZ + radius) * invCell);
    const radiusSq = radius * radius;

    this.queryId += 1;
    const qid = this.queryId;

    let cellsVisited = 0;
    let candidatesExamined = 0;
    let found = 0;

    for (let cz = minCz; cz <= maxCz; cz += 1) {
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const bucket = this.hashCell(cx, cz);
        cellsVisited += 1;
        let cursor = this.cellHeads[bucket];
        while (cursor !== -1) {
          if (cursor >= 0 && cursor < this.capacity && this.active[cursor] === 1 && this.visitStamp[cursor] !== qid) {
            this.visitStamp[cursor] = qid;
            candidatesExamined += 1;
            const dx = this.posX[cursor] - centerX;
            const dz = this.posZ[cursor] - centerZ;
            if (dx * dx + dz * dz <= radiusSq) {
              if (found < limit) {
                out[found] = cursor;
                found += 1;
              }
            }
          }
          cursor = this.cellNext[cursor];
        }
      }
    }

    this.lastCellsVisited = cellsVisited;
    this.lastCandidatesExamined = candidatesExamined;
    this.lastMatchesFound = found;
    return found;
  }

  /** Alias matching SpatialPartitionSystem naming. */
  queryRadiusInto(centerX: number, centerZ: number, radius: number, out: Int32Array, maxCount?: number): number {
    return this.query(centerX, centerZ, radius, out, maxCount);
  }

  /** Overload accepting {x,z} or Vector3-like. */
  queryRadiusVec(center: { x: number; z: number }, radius: number, out: Int32Array, maxCount?: number): number {
    return this.query(center.x, center.z, radius, out, maxCount);
  }

  getLastQueryStats(): { cellsVisited: number; candidatesExamined: number; matchesFound: number } {
    return {
      cellsVisited: this.lastCellsVisited,
      candidatesExamined: this.lastCandidatesExamined,
      matchesFound: this.lastMatchesFound,
    };
  }

  // 3D variants (use x,z only; y ignored for cell hash but stored)
  queryRadius3D(cx: number, cy: number, cz: number, radius: number, out: Int32Array, maxCount?: number): number {
    return this.query(cx, cz, radius, out, maxCount);
  }
}

// Aliases
export { SpatialGridSoA as SpatialGrid };
export { SpatialGridSoA as SoASpatialGrid };
export default SpatialGridSoA;
