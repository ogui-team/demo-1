# Unwired primitives — and when to delete them

Four modules built during the Lvl 4 performance pass are **fully tested and not
called by any production code**. A fifth is **half wired**. This file exists so
that is a decision on the record rather than an accident nobody notices for a year.

**If you wire one of these, delete its entry here.** A test enforces that
(`test/core/gpu/UnwiredPrimitives.test.ts`): it asserts no production file imports
these modules or those exports, so the first genuine consumer fails CI until this
file is updated.

---

## Why they are not wired

Each was built against a capability the repository does not have. All four were
verified against the current tree, not assumed:

| module | needs | repo state |
|---|---|---|
| `gpu/StagingRingBuffer.ts` | a WebGPU device | **zero WebGPU.** No `navigator.gpu`, `GPUDevice`, `queue.writeBuffer`, `mapAsync` or `drawIndexedIndirect` outside this module's own tests. `three@0.152.2`, and `WebGPURenderer` landed in r167. `Renderer.ts:33` is `THREE.WebGLRenderer` unconditionally. |
| `gpu/IndirectDrawPlan.ts` | `drawIndexedIndirect` | same |
| `gpu/GpuCullingWGSL.ts` | a compute pipeline + a shader loader | same, and there are **no `.wgsl`/`.glsl` files on disk at all** |
| `CacheLine.ts` (half) | two threads writing one buffer | **zero `Atomics.` calls** outside this module. One `SharedArrayBuffer` exists (`BinaryTraceCoordinator.ts:44`) but it has a single writer and no worker. |

---

## The four, individually

### `gpu/StagingRingBuffer.ts`

Triple-buffered upload ring with `mapAsync` pipelining, over a structural
`StagingDeviceLike` so the policy is testable without hardware.

**Wire it when** a WebGPU renderer exists (three ≥ r167, or raw WebGPU). Then it is
the upload path for every per-frame buffer, and the tests transfer unchanged —
that is why the WebGPU surface is four structural interfaces rather than
`@webgpu/types`.

**Also needs** a real adapter. None was written: it would be the only
`as`-cast WebGPU surface in the codebase, and nothing in CI could run it.

**Delete it if** the project settles on WebGL2 permanently. It is 24 passing tests
and no call sites, and tests for a system that does not exist are a liability.

### `gpu/IndirectDrawPlan.ts`

Cache-line-spaced `DrawIndexedIndirectArgs` records plus a zero-allocating batch
builder. The stride is 64 bytes, not the legal minimum of 4, so consecutive
records never share a line.

**Wire it when** `drawIndexedIndirect` does. It is meaningless before then —
`drawIndexedIndirect` reads these records, and nothing else does.

**Delete it if** no compute-driven rendering is planned. Unlike the staging ring,
this one has no use outside GPU-driven rendering.

### `gpu/GpuCullingWGSL.ts`

The WGSL compute shader that writes the indirect args.

**Its current, real job** is being the *specification* the CPU reference is
checked against: `GpuCullingWGSL.test.ts` verifies the shader's constants agree
with `IndirectDrawPlan`, that its `@binding(n)` decorators agree with the declared
layout table **by name**, and that its plane arithmetic matches `FrustumCuller`'s.
That catches the copy errors that would otherwise need a GPU to find.

**Wire it when** a compute pipeline exists.

**Keep it even then only if** the cull runs on the GPU. If rendering stays
CPU-driven, `FrustumCuller` is the cull and this string is a liability.

### `CacheLine.ts` — HALF WIRED

**Live:** `CACHE_LINE_BYTES` is imported by
`client/src/1-kernel/core/runtime/allocator/FrameMemoryArena.ts:49` for
`allocCacheLine()`. That is a real production consumer and the tripwire test
catches it if it is ever removed.

**Not live:** `CacheLineRegion`, `CacheLineLayoutBuilder`,
`describeCacheLineLayout` and `findFalseSharingPairs` have no caller. The manifest
originally listed the whole module as unwired; the test found the `FrameMemoryArena`
import on its first run and that was a mistake in this document, not in the code.

**Why the region half is not wired into the one existing `SharedArrayBuffer`**:
`BinaryTraceCoordinator` is a 300 KB ring buffer with a **single writer and no
worker** — precisely the case where per-line isolation is pointless. Isolating
fields would also change the `.trace` byte format that `BinaryTraceExporter`
parses at hardcoded offsets, to protect against a concurrency that does not exist.

**Wire it when** a second thread writes to shared memory. The precedent and the
correct home for the worker-facing half is
`client/src/1-kernel/core/workers/ChunkSeedProtocol.ts` — the existing split
between a `self`-free shared half under `1-kernel` and the worker entry under
`client/src/workers/`.

**Delete the region half if** the engine stays single-threaded. This is the most
likely of the five to become unnecessary, and the least painful to drop. Keep
`CACHE_LINE_BYTES` regardless — it is used.

---

## `FrustumCuller` is the exception — it has a job, just not a call site

`gpu/FrustumCuller.ts` is listed with the others but is not the same situation. Its
current role is the **tested reference implementation** for the untestable WGSL
(`gpu/FrustumCuller.ts:16-23`), plus a working CPU frustum cull over
struct-of-arrays data if one is ever wanted.

Every candidate for a production call site was checked against three requirements —
a clip-space matrix, positions in separate `Float32Array` columns, and an existing
per-object distance or frustum test. **No site satisfies all three:**

- `CullingSystem` — has the matrix and the test, but positions live inside
  per-object `Matrix4`, and it implements **three** predicates (distance, frustum,
  `forceHidden`) of which `FrustumCuller` has one. Substituting would change
  results at boundaries. It also runs at **10 Hz**, so per-pass fixed cost
  dominates and a faster inner loop buys nothing.
- `VisibilitySystem`, `FrontierVisibilitySystem`, `FrontierPackPresenter`,
  `RuntimeSimulationDirector` — per-cell `Box3` or AoS records, no SoA columns.
- `FrontierCrowdSystem` — has SoA columns but does separation, not culling, and
  holds no camera matrix.
- `DummyEnemySystem.updateSpatialTiers` — the closest thing in the repo to a
  distance cull over kernel positions, but the stride is interleaved (`×3`), there
  is no camera matrix in scope, and the tier feeds **simulation** (it clears
  `path`, resets `reducedTickAccumulator`), not just rendering.
- `server/src/actor/FrontierPackRuntime` — has SoA columns, but **no camera exists
  server-side**.

So it stays as a specification, which is a real and non-vacuous use.

---

## What was checked, and how

`grep` across `client/src`, `server/src` and `packages/` for `navigator.gpu`,
`GPUDevice`, `createBuffer`, `writeBuffer`, `mapAsync`, `drawIndexedIndirect`,
`@compute`, `SharedArrayBuffer`, `Atomics.`, `new Worker`, `.wgsl`. The two
`createBuffer` hits in `AudioEngine.ts` are Web Audio
(`ctx.createBufferSource()`), not WebGPU.