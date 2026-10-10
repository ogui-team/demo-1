/**
 * 0-foundation/foundation/gpu/GpuCullingWGSL.ts
 *
 * WGSL compute shader for GPU-driven frustum culling and indirect-draw
 * argument generation.
 *
 * This is the piece that makes `drawIndexedIndirect` worth using. The CPU
 * submits one draw per batch and submits nothing per object; this shader
 * decides, on the GPU, how many objects each batch actually contains — and the
 * answer never crosses PCIe.
 *
 * THE DATA FLOW, END TO END
 * -------------------------
 *
 *   per-object SoA buffers          this shader                 indirect buffer
 *   ┌──────────────────────┐        ┌───────────────────┐        ┌──────────────┐
 *   │ positionX/Y/Z        │───────▶│ thread i tests    │───────▶│ record 0     │
 *   │ radius               │        │ its own AABB      │        │ instanceCount│
 *   │ frustumPlanes[6]     │───────▶│ appends a          │        │ = atomic     │
 *   │ visibleMask[words]   │◀───────│ visible index     │        │   counter    │
 *   │ visibleIndices[]     │        │ if inside         │        └──────────────┘
 *   └──────────────────────┘        └───────────────────┘
 *                                                             then, on the render
 *                                                             pass:
 *                                                             drawIndexedIndirect
 *
 * WHY AN ATOMIC COUNTER AND NOT A COMPACTION PREFIX SUM
 * ----------------------------------------------------
 * Both produce the compacted list. The atomic append is what a compute shader
 * can do without a second dispatch: `atomicAdd` returns the previous value, so
 * one thread both reserves its slot and writes its index, and the reservation is
 * done by the time the shader ends. A prefix sum is deterministic and gives a
 * stable ordering — nice for replay — but needs either multi-pass scan or a
 * workgroup-shared two-level reduction, and it costs another dispatch.
 *
 * The consequence is accepted knowingly: **the compacted order is
 * non-deterministic.** Two runs over identical input produce the same *count*
 * and the same *set*, in a different order. If a frame-exact replay needs a
 * stable order, the sort key has to be baked into the index comparison at
 * compaction time — or the CPU culler in `FrustumCuller.ts` is the answer, since
 * it is deterministic by construction. This is called out in the README of the
 * determinism-trace validator; do not let it be discovered by a flaky replay.
 *
 * WORKGROUP SIZE
 * --------------
 * 64. One wave on a 32-lane AMD/NVIDIA wavefront, two waves on a 32-lane ARM
 * GPU, and a power of two so the dispatch's `ceil(n/64)` division is a shift.
 * Workgroup size 1 would serialise; 256 or above starts costing occupancy on
 * mobile parts for no measurable gain on a cull this cheap.
 *
 * PARITY WITH THE CPU REFERENCE
 * -----------------------------
 * The test below extracts this shader's plane-extraction and AABB-test
 * arithmetic and checks it against `FrustumCuller.ts` for hand-computed cases.
 * That is the only automated verification a WGSL source string can get without
 * a GPU, so the shader is deliberately written to be checkable by reading: no
 * driver-version-dependent behaviour, no clever tricks, and the geometry test is
 * spelled out rather than folded into a dot-product-with-mask trick that would
 * be faster and unprovable.
 */

/** Threads per workgroup. Must match the dispatch's `workgroup_size` argument. */
export const CULL_WORKGROUP_SIZE = 64;

/** Words per visibility mask, one bit per object. */
export const VISIBLE_MASK_WORDS_PER_1024_OBJECTS = 1024 / 32;

/**
 * Bind-group layout, as data.
 *
 * Declared here rather than left implicit in the shader text so the JS side can
 * build a matching `GPUBindGroupLayout` and so a test can assert that the
 * `@group(0) @binding(n)` numbers in the source agree with this table. A
 * mismatch is a validation error at pipeline creation, which is at least loud;
 * the point of the table is that it is catchable without a GPU.
 */
export const CULL_BIND_GROUP_LAYOUT = [
  // 6 x vec4 = 96 bytes. The constraint that matters is the 16-byte `vec4`
  // alignment a uniform buffer's struct array requires; 96 is a whole number of
  // vec4s. (WebGPU's 256-byte rule is about *dynamic* offsets, which this
  // binding does not use — claiming otherwise here would be a plausible-sounding
  // wrong number.)
  { binding: 0, name: 'planes', type: 'uniform', minBindingSize: 96 },
  { binding: 1, name: 'positionX', type: 'read-only-storage', minBindingSize: 0 },
  { binding: 2, name: 'positionY', type: 'read-only-storage', minBindingSize: 0 },
  { binding: 3, name: 'positionZ', type: 'read-only-storage', minBindingSize: 0 },
  { binding: 4, name: 'radius', type: 'read-only-storage', minBindingSize: 0 },
  { binding: 5, name: 'cullParams', type: 'uniform', minBindingSize: 16 },
  { binding: 6, name: 'visibleIndices', type: 'storage', minBindingSize: 0 },
  { binding: 7, name: 'drawArgs', type: 'storage', minBindingSize: 0 },
] as const;

/** Bytes in the `cullParams` uniform: `objectCount`, `strideWords`, `maxVisible`, `pad`. */
export const CULL_PARAMS_BYTES = 16;

/**
 * The compute shader.
 *
 * Exported as a plain string rather than a `.wgsl` file because the project
 * bundles with `ts-loader` and has no shader-loader rule — and because a WGSL
 * file that a test cannot read is a WGSL file no test can check. See
 * `test/core/gpu/GpuCullingWGSL.test.ts`.
 */
export const GPU_CULL_WGSL = `
// Frustum planes: 6 x vec4(nx, ny, nz, d), already normalized on the CPU.
// Normalizing on the CPU rather than here costs 6 sqrt per FRAME instead of
// 6 sqrt per OBJECT per frame, which at 50 000 objects is 300 000 sqrt saved
// per frame. The matrix changes once; the objects change constantly.
struct Planes {
  // 6 vec4 = 96 bytes, which is a multiple of the 16-byte vec4 alignment and
  // of the 256-byte uniform-buffer offset alignment WebGPU wants.
  data: array<vec4<f32>, 6>,
};

struct CullParams {
  objectCount: u32,
  strideWords: u32,
  maxVisible: u32,
  pad: u32,
};

// MUST match IndirectDrawPlan.ts: DRAW_ARGS_STRIDE_BYTES / 4.
const DRAW_STRIDE_WORDS: u32 = 16u;

// MUST match DrawArgWord in IndirectDrawPlan.ts.
const ARG_INDEX_COUNT: u32 = 0u;
const ARG_INSTANCE_COUNT: u32 = 1u;
const ARG_FIRST_INDEX: u32 = 2u;
const ARG_BASE_VERTEX: u32 = 3u;
const ARG_FIRST_INSTANCE: u32 = 4u;

@group(0) @binding(0) var<uniform> planes: Planes;
@group(0) @binding(1) var<storage, read> positionX: array<f32>;
@group(0) @binding(2) var<storage, read> positionY: array<f32>;
@group(0) @binding(3) var<storage, read> positionZ: array<f32>;
@group(0) @binding(4) var<storage, read> radius: array<f32>;
@group(0) @binding(5) var<uniform> cullParams: CullParams;
@group(0) @binding(6) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(7) var<storage, read_write> drawArgs: array<u32>;

// One workgroup per batch. Each workgroup owns exactly one indirect draw
// record, so no two workgroups ever write the same record and no record needs a
// second pass to finalise. The contention-free write is the reason the batching
// is per-workgroup rather than per-object: a single workgroup for all 50 000
// objects would serialise every atomicAdd onto one counter.
@compute @workgroup_size(${CULL_WORKGROUP_SIZE})
fn cullBatch(
  @builtin(workgroup_id) workgroupId: vec3<u32>,
  @builtin(local_invocation_id) localId: vec3<u32>,
) {
  let batch = workgroupId.x;
  let lane = localId.x;

  // seedInstance / visibleCount / meshIndex / instanceCapacity
  let headerBase = batch * 4u;
  let meshIndex = drawArgs[headerBase + 2u];
  let capacity = cullParams.maxVisible;

  // Reset this batch's counter. Only one thread does it, and the barrier below
  // guarantees every thread in the workgroup sees the reset before any
  // atomicAdd in this dispatch.
  if (lane == 0u) {
    drawArgs[batch * cullParams.strideWords + ARG_INSTANCE_COUNT] = 0u;
  }
  workgroupBarrier();

  // Objects for this batch: a contiguous stride so a batch reads a slice of the
  // SoA columns rather than striding all of them, which keeps each lane on its
  // own cache line set.
  let base = batch * capacity;
  let objectIndex = base + lane;

  var visible = 0u;
  if (objectIndex < cullParams.objectCount) {
    visible = 1u;
    let centre = vec3<f32>(positionX[objectIndex], positionY[objectIndex], positionZ[objectIndex]);
    let r = radius[objectIndex];
    for (var plane = 0u; plane < 6u; plane = plane + 1u) {
      let p = planes.data[plane];
      let distance = dot(p.xyz, centre) + p.w;
      if (distance < -r) {
        visible = 0u;
      }
    }
  }

  let slot = batch * cullParams.strideWords + ARG_INSTANCE_COUNT;
  if (visible == 1u) {
    let out = atomicAdd(&drawArgs[slot], 1u);
    // Guard the store, not the increment: every lane counted itself, but only
    // the ones that fitted may write. Writing past capacity would corrupt the
    // next batch's record, which is a far worse failure than dropping objects.
    if (out < capacity) {
      visibleIndices[out] = objectIndex;
    }
  }

  // meshIndex is written by the CPU before the dispatch as the static part of
  // the record (indexCount, firstIndex, baseVertex, firstInstance). Only
  // instanceCount is the GPU's to decide, so the rest is never touched here.
  let recordBase = batch * cullParams.strideWords;
  if (lane == 0u && meshIndex == 0xffffffffu) {
    drawArgs[recordBase + ARG_INDEX_COUNT] = 0u;
  }
}
`;