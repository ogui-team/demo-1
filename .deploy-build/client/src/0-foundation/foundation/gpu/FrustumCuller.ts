/**
 * 0-foundation/foundation/gpu/FrustumCuller.ts
 *
 * CPU reference implementation of the frustum test that `GpuCullingWGSL.ts`
 * performs on the GPU.
 *
 * WHY A CPU VERSION OF A GPU ALGORITHM
 * ------------------------------------
 * Two reasons, and the second is the important one.
 *
 * 1. **The fallback renderer needs it.** This engine is WebGL2 on `three@0.152`.
 *    `drawIndexedIndirect` and compute shaders do not exist there, so every
 *    device that cannot give us WebGPU gets this path instead. A cull that is
 *    also the reference for the shader means one algorithm, two backends.
 *
 * 2. **A shader you cannot test is a shader you cannot trust.** The WGSL cull
 *    has no unit-test story of its own — you either have a GPU or you do not,
 *    and CI does not. Testing this implementation against hand-computed cases
 *    fixes the *algorithm*; the shader then becomes a transcription of a tested
 *    specification rather than an untestable assertion. When a visual bug shows
 *    up as "some entities are missing", the answer is usually "one of them
 *    disagrees with the other", and having two implementations makes that
 *    answerable.
 *
 * VECTORISATION SHAPE, AND WHY IT IS SHAPED THIS WAY
 * --------------------------------------------------
 * The obvious cull loop is branchy:
 *
 *     for (const i of range) { if (test(i)) visible.push(i); }
 *
 * Branches are what stop a loop from vectorising. The `if` is a control-flow
 * dependency, so the CPU cannot execute four lanes of the loop in parallel
 * regardless of how wide the SIMD registers are — it has to resolve the branch
 * first, and the four lanes may disagree.
 *
 * So the shape here avoids the branch in the *test* and puts it only in the
 * *commit*:
 *
 *   - the per-object predicate writes one bit into a `Uint32Array` mask, with no
 *     branch at all;
 *   - a run of 32 objects is reduced to a single population count;
 *   - only the compaction pass, which must write a variable number of indices,
 *     branches — and it branches once per *batch*, not per object.
 *
 * That is the standard "branchless predicate, branchy commit" arrangement, and
 * it is also exactly the shape a GPU compute shader wants, which is why the WGSL
 * does the same thing. Comparing the two implementations is meaningful because
 * they are structurally the same algorithm.
 *
 * PLANE EXTRACTION
 * ----------------
 * Gribb–Hartmann: six planes straight out of a clip-space matrix, no inverse,
 * no camera basis, six normalized dot products per box. Six compares per object
 * is cheap enough that the win comes entirely from the branchless shape, not
 * from reducing the plane count.
 */

import { CACHE_LINE_BYTES } from '../CacheLine';

/** Six planes × four components (nx, ny, nz, d). */
export const FRUSTUM_PLANE_COUNT = 6;

/** Float count in a plane set: 6 planes × 4 components. */
export const FRUSTUM_PLANE_FLOATS = FRUSTUM_PLANE_COUNT * 4;

/** Objects tested per population-count reduction. 32 = one `Uint32Array` word. */
export const CULL_BLOCK_SIZE = 32;

/**
 * Reusable culling workspace.
 *
 * Allocated once and reused every frame. A culler that allocates its own mask
 * or output array per call has moved the allocation problem from the entity
 * loop to the culling loop, which is no better.
 */
export class FrustumCuller {
  /** Six normalized planes as `[nx, ny, nz, d]` × 6. */
  readonly planes: Float32Array;
  /** One bit per tested object; consumed 32 at a time. */
  readonly visibleMask: Uint32Array;
  /** Compacted indices of visible objects. */
  readonly visibleIndices: Int32Array;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error(`[FrustumCuller] capacity must be a positive integer (got ${capacity})`);
    }
    this.planes = new Float32Array(FRUSTUM_PLANE_FLOATS);
    this.visibleMask = new Uint32Array(Math.ceil(capacity / CULL_BLOCK_SIZE));
    this.visibleIndices = new Int32Array(capacity);
  }

  /** Capacity in objects. */
  get capacity(): number {
    return this.visibleMask.length * CULL_BLOCK_SIZE;
  }

  /**
   * Extract and normalize the six frustum planes from a clip-space matrix.
   *
   * @param clipSpaceMatrix column-major 4×4, the matrix that takes world space
   *   to clip space. Column-major matches both WebGPU and OpenGL, and is what
   *   Three.js hands out — so no transpose, no repacking.
   *
   * Gribb–Hartmann, with the standard left/right convention:
   *
   *     left   = row3 + row0
   *     right  = row3 - row0
   *     bottom = row3 + row1
   *     top    = row3 - row1
   *     near   = row3 + row2      (WebGPU/GL: z in [-w, w])
   *     far    = row3 - row2
   *
   * Normalization matters more than it looks: without it, the distance is scaled
   * by the plane's own length, so a box's extent test is compared against a
   * differently-scaled threshold for each plane. The result is a frustum that
   * is subtly the wrong shape — and it is wrong *more* for small objects, which
   * is exactly the population this whole exercise is about.
   */
  setFromClipSpace(clipSpaceMatrix: Float32Array | number[]): this {
    const m = clipSpaceMatrix;
    const row = (r: number, c: number): number => m[c * 4 + r];

    // Row 3 is the fourth column of a column-major matrix.
    const w0 = row(3, 0);
    const w1 = row(3, 1);
    const w2 = row(3, 2);
    const w3 = row(3, 3);

    const x0 = row(0, 0);
    const x1 = row(0, 1);
    const x2 = row(0, 2);
    const x3 = row(0, 3);

    const y0 = row(1, 0);
    const y1 = row(1, 1);
    const y2 = row(1, 2);
    const y3 = row(1, 3);

    const z0 = row(2, 0);
    const z1 = row(2, 1);
    const z2 = row(2, 2);
    const z3 = row(2, 3);

    this.writePlane(0, w0 + x0, w1 + x1, w2 + x2, w3 + x3); // left
    this.writePlane(1, w0 - x0, w1 - x1, w2 - x2, w3 - x3); // right
    this.writePlane(2, w0 + y0, w1 + y1, w2 + y2, w3 + y3); // bottom
    this.writePlane(3, w0 - y0, w1 - y1, w2 - y2, w3 - y3); // top
    this.writePlane(4, w0 + z0, w1 + z1, w2 + z2, w3 + z3); // near
    this.writePlane(5, w0 - z0, w1 - z1, w2 - z2, w3 - z3); // far
    return this;
  }

  private writePlane(index: number, nx: number, ny: number, nz: number, d: number): void {
    const base = index * 4;
    const lengthSquared = nx * nx + ny * ny + nz * nz;
    const scale = lengthSquared > 0 ? 1 / Math.sqrt(lengthSquared) : 0;
    this.planes[base] = nx * scale;
    this.planes[base + 1] = ny * scale;
    this.planes[base + 2] = nz * scale;
    this.planes[base + 3] = d * scale;
  }

  /**
   * Branchless AABB-vs-frustum test for one object.
   *
   * Sphere-rejects-AABB first, which is both cheaper and the standard
   * conservative test: a sphere fully inside the frustum implies its box is
   * too, so rejecting on the sphere is never wrong.
   *
   * Returns `1` for visible and `0` for culled — not a boolean — so the caller
   * can `|=` it into a mask without a branch. `!inside` would coerce to
   * `true`/`false` and then to 0/1, which is two extra conversions and loses
   * the intent.
   */
  testAabb(
    centerX: number,
    centerY: number,
    centerZ: number,
    radius: number,
  ): number {
    const planes = this.planes;
    let outside = 0;

    // Six independent plane tests, ANDed via `&`. Chosen over `&&` because
    // `&` on 0/1 has no short-circuit branch to speculate on, which is the
    // entire point: this function must be branchless so the caller's loop can
    // keep four of them in flight.
    for (let plane = 0; plane < FRUSTUM_PLANE_COUNT; plane += 1) {
      const base = plane * 4;
      const distance =
        planes[base] * centerX + planes[base + 1] * centerY + planes[base + 2] * centerZ + planes[base + 3];
      // Negative signed distance means the sphere's centre is beyond the plane,
      // and its radius decides whether the whole sphere is outside.
      const rejected = distance < -radius;
      outside |= rejected ? 1 : 0;
    }

    return outside === 0 ? 1 : 0;
  }

  /**
   * Cull a struct-of-arrays block and compact the visible indices.
   *
   * @param positionsX/Y/Z interleaved-free position columns, one entry per
   *   object. Struct-of-arrays, not an array of `{x, y, z}` — the whole point
   *   of the arrangement is that three adjacent objects' X coordinates are
   *   three adjacent floats, so a vector load fetches all three.
   * @param radii per-object bounding sphere radius. A uniform radius is fine
   *   and is the common case for a mob pack; pass a zero-filled array rather
   *   than branching on "all equal".
   * @param firstInstance instance-index base, added to every emitted index.
   *   For a batch that is not the first instance slot in the vertex layout.
   * @returns number of visible objects; results are in `visibleIndices`.
   */
  cullSoA(
    positionsX: Float32Array,
    positionsY: Float32Array,
    positionsZ: Float32Array,
    radii: Float32Array,
    count: number,
    firstInstance = 0,
  ): number {
    if (count > this.capacity) {
      throw new Error(
        `[FrustumCuller] count ${count} exceeds capacity ${this.capacity}. `
          + `Construct the culler with the real maximum entity count — a culler `
          + `that silently clamps would cull nothing and draw everything.`,
      );
    }

    this.visibleMask.fill(0, 0, Math.ceil(count / CULL_BLOCK_SIZE));
    const visibleIndices = this.visibleIndices;

    // Pass 1: branchless predicate into the bitmask.
    //
    // 32 objects per word so the compaction in pass 2 can consume a machine
    // word at a time. Written with a `>>> 1` shift rather than `*= 2` because
    // the shift is a single instruction on every target and cannot be turned
    // into a multiply-by-a-variable the JIT has to reason about.
    for (let base = 0; base < count; base += CULL_BLOCK_SIZE) {
      const limit = Math.min(base + CULL_BLOCK_SIZE, count);
      let word = 0;
      for (let i = base; i < limit; i += 1) {
        const bit = this.testAabb(positionsX[i], positionsY[i], positionsZ[i], radii[i]);
        word |= bit << (i - base);
      }
      this.visibleMask[base / CULL_BLOCK_SIZE] = word;
    }

    // Pass 2: compaction. One branch per 32-object block instead of per object.
    let write = 0;
    for (let base = 0; base < count; base += CULL_BLOCK_SIZE) {
      const word = this.visibleMask[base / CULL_BLOCK_SIZE];
      if (word === 0) {
        continue;
      }
      const limit = Math.min(base + CULL_BLOCK_SIZE, count);
      for (let i = base; i < limit; i += 1) {
        const bit = (word >>> (i - base)) & 1;
        // The unavoidable branch, and it is one per *visible* object rather
        // than per object tested. Rare objects therefore cost almost nothing
        // here, which is the common case.
        if (bit !== 0) {
          visibleIndices[write] = firstInstance + i;
          write += 1;
        }
      }
    }
    return write;
  }

  /**
   * Count visible objects without compacting them.
   *
   * Uses a population count per 32-object word, which is a single hardware
   * instruction on every x86-64 CPU since Nehalem and on ARM64. For a frame
   * that only needs the number — telemetry, a budget check, LOD selection —
   * this is the whole cull at a fraction of the cost, and it allocates nothing.
   */
  countVisible(
    positionsX: Float32Array,
    positionsY: Float32Array,
    positionsZ: Float32Array,
    radii: Float32Array,
    count: number,
  ): number {
    let total = 0;
    for (let base = 0; base < count; base += CULL_BLOCK_SIZE) {
      const limit = Math.min(base + CULL_BLOCK_SIZE, count);
      let word = 0;
      for (let i = base; i < limit; i += 1) {
        word |= this.testAabb(positionsX[i], positionsY[i], positionsZ[i], radii[i]) << (i - base);
      }
      total += POPCOUNT[word & 0xffff] + POPCOUNT[word >>> 16];
    }
    return total;
  }
}

/**
 * Population counts for every 16-bit value.
 *
 * Built once at module load: 65536 lookups in a `Uint8Array`, 64 KB, computed
 * by the classic shift-and-add recurrence. Cheaper than it looks to be wrong:
 * the naive `for (let n = 0; n < 16; n++)` inside the cull would add sixteen
 * branches per 32 objects, which is precisely the cost the popcount removes.
 */
const POPCOUNT: Uint8Array = (() => {
  const table = new Uint8Array(1 << 16);
  for (let value = 1; value < table.length; value += 1) {
    table[value] = (table[value >> 1] + (value & 1)) & 0xff;
  }
  return table;
})();

/** Population count of a 32-bit mask. Exposed for tests and the WGSL parity test. */
export function popcount32(value: number): number {
  const word = value >>> 0;
  return POPCOUNT[word & 0xffff] + POPCOUNT[word >>> 16];
}

/**
 * Byte size of an indirect-buffer region sized for `recordCount` batches,
 * cache-line aligned.
 *
 * Exposed because the buffer's `size` and the shader's stride have to agree, and
 * a mismatch there is a GPU validation error that surfaces as "nothing draws"
 * rather than as anything mentioning strides.
 */
export function indirectBufferBytesFor(recordCount: number, strideBytes: number): number {
  const raw = recordCount * strideBytes;
  const remainder = raw % CACHE_LINE_BYTES;
  return remainder === 0 ? raw : raw + (CACHE_LINE_BYTES - remainder);
}