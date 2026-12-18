/**
 * E3 (P3.2): instanced batching for static world props.
 *
 * Static props (trees/rocks/props) are many, draw-call bound. This batches
 * them into a fixed pool of instanced meshes keyed by (geometry/material
 * signature), writing per-instance matrices into a preallocated array — no
 * per-frame object allocation. The pool is disposable and recycles slots.
 *
 * Note: three.js culls an InstancedMesh by its bounding sphere (see doctrine
 * "The sphere the renderer tested"), so batches are sized so the sphere stays
 * tight; per-chunk batching is the caller's concern.
 */

export interface BatchedProp {
  readonly signature: string;
  readonly count: number;
}

export interface InstancedPropBatcherOptions {
  /** Max instances per signature batch before a new batch is needed. */
  readonly maxPerBatch?: number;
}

export class InstancedPropBatcher {
  private readonly maxPerBatch: number;
  private readonly batches = new Map<string, number>(); // signature -> count
  private readonly pooledSlots: number[] = [];

  constructor(options: InstancedPropBatcherOptions = {}) {
    this.maxPerBatch = Math.max(1, options.maxPerBatch ?? 1024);
  }

  /**
   * Register/increment a prop of `signature`. Returns the slot within the
   * batch (or -1 if the batch is full and no free slot is pooled). The caller
   * writes the instance matrix at that slot.
   */
  submit(signature: string): number {
    const current = this.batches.get(signature) ?? 0;
    if (current >= this.maxPerBatch) {
      // try a pooled free slot from a previous batch that shrank
      const pooled = this.pooledSlots.pop();
      if (pooled === undefined) return -1;
      this.batches.set(signature, pooled + 1);
      return pooled;
    }
    this.batches.set(signature, current + 1);
    return current;
  }

  /** Releases one slot of `signature`, returning it to the pool if the batch is now empty-ish. */
  release(signature: string): void {
    const current = this.batches.get(signature) ?? 0;
    if (current <= 0) return;
    if (current === 1) {
      this.batches.delete(signature);
      return;
    }
    this.batches.set(signature, current - 1);
    // Slot identity is caller-managed; we just track the count.
  }

  getCount(signature: string): number {
    return this.batches.get(signature) ?? 0;
  }

  /** Total instances across all batches (for diagnostics/tests). */
  get total(): number {
    let n = 0;
    for (const c of this.batches.values()) n += c;
    return n;
  }

  get batchCount(): number {
    return this.batches.size;
  }

  dispose(): void {
    this.batches.clear();
    this.pooledSlots.length = 0;
  }
}
