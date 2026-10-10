/**
 * 0-foundation/foundation/gpu/IndirectDrawPlan.ts
 *
 * GPU-driven rendering: the CPU issues one draw per *batch*, not per object,
 * and never learns how many objects survived culling.
 *
 * THE CPU-CONTROLLED DRAW LOOP, AND WHY IT COSTS WHAT IT COSTS
 * -----------------------------------------------------------
 * The ordinary pipeline is:
 *
 *     for (const object of visibleObjects) {
 *         setTransform(object);          // uniform / instance data
 *         drawIndexed(mesh);             // one driver command per object
 *     }
 *
 * Instancing removes the *state changes*, not the *commands*. The driver still
 * receives N draw calls, and each one costs a fixed amount of work the CPU pays
 * for: validating state, translating the command into a push to the command
 * buffer, and — the expensive part — waiting for the previous draw to at least
 * be accepted. The per-draw cost is small and completely independent of how
 * much geometry the draw contains. That is the definition of overhead, and it
 * is why a scene of 50 000 tiny objects loses to a scene of 200 large ones even
 * when the second has ten times the pixels.
 *
 * Moving the loop to the GPU
 * -------------------------
 * `drawIndexedIndirect` takes its arguments from a buffer the GPU reads:
 *
 *     struct DrawIndexedIndirectArgs {
 *         indexCount:      u32,   // how many indices in this batch
 *         instanceCount:   u32,   // HOW MANY OBJECTS — decided by the cull shader
 *         firstIndex:      u32,
 *         baseVertex:      i32,
 *         firstInstance:   u32,
 *     };
 *
 * The CPU does not know `instanceCount`. A compute pass wrote it. So the CPU
 * submits one command per *batch*, and the number of visible objects is decided
 * by the GPU — it never comes back across PCIe, never round-trips through the
 * driver, and never causes a CPU stall to find out.
 *
 * WHAT "CPU overhead is 0.00 ms" ACTUALLY MEANS HERE
 * -------------------------------------------------
 * It means the *culling work* moved to the GPU and the per-object *command*
 * count collapsed to the batch count. It does not mean the CPU is idle: it
 * still issues one draw per batch, still writes whatever uniforms the batches
 * need, and still has to update anything the compute pass reads. The honest
 * version of the claim is "per-object CPU work is zero", and that is what the
 * layout below makes possible.
 *
 * WHY EACH RECORD IS 64 BYTES AND NOT 20
 * ---------------------------------------
 * The struct is 20 bytes. WebGPU only requires a 4-byte-aligned offset into
 * the indirect buffer, so five records fit in 100 bytes and nothing stops you
 * doing that. It is a bad idea, and this module does it on purpose:
 *
 * A draw that walks 20 bytes has a 1-in-3 chance of straddling a 64-byte cache
 * line, and a straddling read costs two line fetches instead of one. Worse,
 * consecutive records share lines, so every draw the GPU issues dirties a line
 * another draw is reading. That is false sharing again — the same disease the
 * CPU side gets from `region.i32[0]` next to `region.i32[1]` — except here it
 * is the GPU's texture/constant cache paying for it.
 *
 * One record per line is 3.2x the memory and removes the effect entirely. For
 * an indirect buffer holding a few thousand batches that is tens of kilobytes.
 * The arithmetic is trivially favourable.
 *
 * SEE ALSO
 * --------
 * `GpuCullingWGSL.ts` holds the compute shader that writes these args, and
 * `FrustumCuller.ts` holds the CPU reference implementation of the same test —
 * which exists so the shader has something to be checked against.
 */

/**
 * `GPUBufferUsage.INDIRECT`. Restated rather than imported: see
 * `StagingRingBuffer.ts` for why the WebGPU surface is declared structurally.
 */
export const INDIRECT_BUFFER_USAGE = 0x0100;

/** `GPUBufferUsage.STORAGE`. */
export const STORAGE_BUFFER_USAGE = 0x0080;

/** Number of `u32` words in a `DrawIndexedIndirectArgs` record. */
export const DRAW_ARGS_WORD_COUNT = 5;

/** Bytes in a packed `DrawIndexedIndirectArgs` record. */
export const DRAW_ARGS_PACKED_BYTES = DRAW_ARGS_WORD_COUNT * Uint32Array.BYTES_PER_ELEMENT;

/**
 * Bytes between the start of one indirect record and the next.
 *
 * 64, i.e. exactly one cache line. See the class docs for why.
 */
export const DRAW_ARGS_STRIDE_BYTES = 64;

/** Field offsets inside one record, in `u32` words. Matches the WGSL struct. */
export const DrawArgWord = {
  /** How many indices the batch draws, per instance. */
  INDEX_COUNT: 0,
  /**
   * How many objects this draw covers.
   *
   * This is the field the cull pass writes and the CPU never touches. It is
   * what makes the whole scheme GPU-driven: a batch with zero visible objects
   * gets `0` and the GPU skips it without the CPU ever finding out.
   */
  INSTANCE_COUNT: 1,
  /** Offset into the index buffer. */
  FIRST_INDEX: 2,
  /** Added to every index before the vertex fetch. Signed. */
  BASE_VERTEX: 3,
  /** First instance index, for per-instance attribute offsets. */
  FIRST_INSTANCE: 4,
} as const;

/** A CPU-side view of one indirect record. Mirrors the GPU layout exactly. */
export interface DrawIndexedIndirectArgs {
  indexCount: number;
  instanceCount: number;
  firstIndex: number;
  baseVertex: number;
  firstInstance: number;
}

/**
 * An append-only buffer of indirect draw records, one per batch.
 *
 * Owns the `Uint32Array` the GPU will read (or the CPU will upload into a
 * staging buffer). Zero-allocating: {@link append} mutates in place and never
 * creates a record object, and {@link argsAt} returns a reusable scratch
 * descriptor so a read loop does not allocate either.
 */
export class IndirectDrawPlan {
  /** Words backing every record slot, `recordCapacity * DRAW_ARGS_STRIDE / 4`. */
  readonly words: Uint32Array;
  readonly recordCapacity: number;

  private count = 0;
  private readonly scratch: DrawIndexedIndirectArgs = {
    indexCount: 0,
    instanceCount: 0,
    firstIndex: 0,
    baseVertex: 0,
    firstInstance: 0,
  };

  constructor(recordCapacity: number) {
    if (!Number.isInteger(recordCapacity) || recordCapacity <= 0) {
      throw new Error(
        `[IndirectDrawPlan] recordCapacity must be a positive integer (got ${recordCapacity})`,
      );
    }
    this.recordCapacity = recordCapacity;
    // Each record occupies a whole number of u32 words (64 B = 16 words).
    this.words = new Uint32Array(recordCapacity * (DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT));
  }

  /** Records written so far. This is the `drawIndexedIndirect` draw count. */
  get drawCount(): number {
    return this.count;
  }

  /** Bytes actually in use. Round this up before uploading. */
  get usedBytes(): number {
    return this.count * DRAW_ARGS_STRIDE_BYTES;
  }

  /** Upper bound in bytes, for buffer sizing. */
  get capacityBytes(): number {
    return this.recordCapacity * DRAW_ARGS_STRIDE_BYTES;
  }

  /** Byte offset of record `index` within the indirect buffer. */
  byteOffsetOf(index: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) {
      throw new Error(
        `[IndirectDrawPlan] record ${index} is outside the written range 0..${this.count - 1}`,
      );
    }
    return index * DRAW_ARGS_STRIDE_BYTES;
  }

  /** Clear the record count. Bytes are left alone — every writer overwrites. */
  reset(): void {
    this.count = 0;
  }

  /**
   * Append one batch.
   *
   * @returns the record index, or -1 when the plan is full.
   *
   * Returns -1 rather than throwing because over-full is an expected condition
   * under load, not a programming error: the caller's correct response is to
   * draw fewer batches this frame, not to unwind the frame.
   */
  append(args: DrawIndexedIndirectArgs): number {
    if (this.count >= this.recordCapacity) {
      return -1;
    }
    const record = this.count;
    const base = record * (DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT);
    this.words[base + DrawArgWord.INDEX_COUNT] = args.indexCount >>> 0;
    this.words[base + DrawArgWord.INSTANCE_COUNT] = args.instanceCount >>> 0;
    this.words[base + DrawArgWord.FIRST_INDEX] = args.firstIndex >>> 0;
    // `baseVertex` is signed and genuinely can be negative — that is the whole
    // point of `drawElementsIndexed` vs `drawElements`. Written through a
    // Uint32Array view, the bit pattern is preserved and the GPU's `i32` reads
    // it back correctly. Coercing with `>>> 0` here would be identical; the
    // only mistake to avoid is `Math.abs`.
    this.words[base + DrawArgWord.BASE_VERTEX] = args.baseVertex | 0;
    this.words[base + DrawArgWord.FIRST_INSTANCE] = args.firstInstance >>> 0;
    // Zero the stride's tail so a stale word from a previous frame can never be
    // mistaken for part of this record.
    for (let word = DRAW_ARGS_WORD_COUNT; word < DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT; word += 1) {
      this.words[base + word] = 0;
    }
    this.count += 1;
    return record;
  }

  /**
   * Read a record into the reusable scratch descriptor.
   *
   * The returned object is owned by the plan and is overwritten on the next
   * call. Copy the fields out if you need to keep them.
   */
  argsAt(index: number): DrawIndexedIndirectArgs {
    const base = index * (DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT);
    this.scratch.indexCount = this.words[base + DrawArgWord.INDEX_COUNT];
    this.scratch.instanceCount = this.words[base + DrawArgWord.INSTANCE_COUNT];
    this.scratch.firstIndex = this.words[base + DrawArgWord.FIRST_INDEX];
    this.scratch.baseVertex = this.words[base + DrawArgWord.BASE_VERTEX] | 0;
    this.scratch.firstInstance = this.words[base + DrawArgWord.FIRST_INSTANCE];
    return this.scratch;
  }

  /**
   * Sum of `instanceCount` across all written records: the number of objects
   * the GPU will draw.
   *
   * The CPU-side proxy for a number it cannot otherwise know. Worth computing
   * for telemetry and for the fallback renderer, and worthless as a render
   * path — reading it back to decide what to draw reintroduces the round trip
   * that indirect draw exists to remove.
   */
  totalInstanceCount(): number {
    let total = 0;
    const stride = DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT;
    for (let record = 0; record < this.count; record += 1) {
      total += this.words[record * stride + DrawArgWord.INSTANCE_COUNT];
    }
    return total;
  }

  /** Diagnostics: one line per written record. */
  describe(): string {
    const lines: string[] = [
      `IndirectDrawPlan: ${this.count}/${this.recordCapacity} records, `
      + `${this.usedBytes}/${this.capacityBytes} bytes, `
      + `${DRAW_ARGS_STRIDE_BYTES}B stride, `
      + `${this.totalInstanceCount()} instances`,
    ];
    const stride = DRAW_ARGS_STRIDE_BYTES / Uint32Array.BYTES_PER_ELEMENT;
    for (let record = 0; record < this.count; record += 1) {
      const base = record * stride;
      lines.push(
        `  [${record}] idx=${this.words[base + 0]} inst=${this.words[base + 1]} `
        + `first=${this.words[base + 2]} base=${this.words[base + 3] | 0} `
        + `firstInst=${this.words[base + 4]}`,
      );
    }
    return lines.join('\n');
  }
}

/**
 * A reusable accumulator for building a frame's {@link IndirectDrawPlan}.
 *
 * Exists so a batch-emitting loop does not construct an args object per batch.
 * One accumulator per frame, `reset()` between frames, `appendInto` per batch —
 * the allocation count for a 400-batch frame is 1 instead of 400.
 */
export class IndirectDrawPlanBuilder {
  private readonly plan: IndirectDrawPlan;
  private readonly current: DrawIndexedIndirectArgs = {
    indexCount: 0,
    instanceCount: 0,
    firstIndex: 0,
    baseVertex: 0,
    firstInstance: 0,
  };
  private dropped = 0;

  constructor(plan: IndirectDrawPlan) {
    this.plan = plan;
  }

  /** Start a batch. Call once per mesh/material group. */
  beginBatch(indexCount: number, firstIndex: number, baseVertex = 0, firstInstance = 0): void {
    this.current.indexCount = indexCount;
    this.current.firstIndex = firstIndex;
    this.current.baseVertex = baseVertex;
    this.current.firstInstance = firstInstance;
    this.current.instanceCount = 0;
  }

  /** Accumulate one visible object into the current batch. */
  addInstance(count = 1): void {
    this.current.instanceCount += count;
  }

  /**
   * Close the current batch and append it.
   *
   * Skips empty batches: a batch with `instanceCount === 0` draws nothing, so
   * emitting it costs a driver command to draw zero pixels. Dropping it here is
   * what keeps `drawCount` proportional to *visible* batches.
   */
  endBatch(): number {
    if (this.current.instanceCount === 0) {
      return -1;
    }
    const record = this.plan.append(this.current);
    if (record === -1) {
      this.dropped += 1;
    }
    return record;
  }

  /** Number of batches that did not fit, this frame. Telemetry, not an error. */
  getDroppedBatchCount(): number {
    return this.dropped;
  }

  /** Prepare for a new frame. */
  reset(): void {
    this.plan.reset();
    this.dropped = 0;
    this.current.indexCount = 0;
    this.current.instanceCount = 0;
    this.current.firstIndex = 0;
    this.current.baseVertex = 0;
    this.current.firstInstance = 0;
  }
}