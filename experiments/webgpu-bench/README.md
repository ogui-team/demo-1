# WebGPU bench — SoA + instanced indirect draw

A minimal, **verified** experiment: 100 000 entities over a
SharedArrayBuffer, drawn with one `drawIndirect`.

```
src/buffers.ts     SoA schema + canary-guarded region layout
src/metrics.ts     Memory Sentinel: guard words, write + assert
src/update.ts      integrate + reflect (count derived from the view)
src/indirect.ts    the indirect-draw buffer
src/shaders.ts     vertex/fragment WGSL
src/bench.ts       the engine: pipeline, upload, frame, probe
src/main.ts        browser bootstrap only
verify.mjs         browser verification (needs a WebGPU adapter)
```

`gpu-usage.ts` was a `GpuConstants` copy and is deleted. The flags come from
`@engine/0-foundation/gpu/GpuConstants` — see the note below.

| What | Owner | Imported as |
|---|---|---|
| WebGPU usage flags | `GpuConstants`, 0-foundation | `@engine/0-foundation/gpu/GpuConstants` |
| Deterministic PRNG | `Pcg32RandomImpl`, shared contracts | `../../packages/shared-contracts/src/sdk/deterministic-utils` |
| Bit-exact state hash | `KernelStateHash`, the kernel | `@engine/1-kernel/core/kernel/KernelStateHash` (test only) |

## What is proven, and where

| Claim | Proof |
|---|---|
| SoA layout, guard words, byte offsets | `test/experiments/WebgpuBenchSoA.test.ts` |
| Escaped writes are detected | same, 2 mutation-checked cases |
| Instance buffer size / usage | `test/experiments/WebgpuBenchRenderPath.test.ts` |
| Indirect buffer carries `(6, N, 0, 0)` | same, read back from the mapped range |
| SoA → instance mapping is not transposed | same, reads the handle passed to `writeBuffer` |
| One draw per frame, one pipeline ever | same |
| Canvas sizing + adapter cap | same |
| Sentinel runs inside the frame | same, plus a corruption case |
| Scale 1 → 100 000 | `test/experiments/WebgpuBenchScale.test.ts` |
| Same seed ⇒ same bits, same state hash | same, 100 frames, via `KernelStateHash` |

Every suite is mutation-checked: the defect each one guards has been
reintroduced and the suite re-run.

## Run

```bash
npm install
npx tsc --noEmit            # strict, incl. noUncheckedIndexedAccess
npx vite build
npx vitest run --config ../../test/vitest.config.ts test/experiments   # 48 tests
node verify.mjs             # browser; exits 3 where no adapter exists
npm run dev                 # http://localhost:5173, needs cross-origin isolation
```

## Measured

100 000 entities, CPU side only (update + 3.2 MB upload), in vitest:

```
update+upload 2.104 ms/frame (960.0 MB uploaded over 300 frames)
```

Reported, not gated — see the note in the scale test about why.

## The three things this experiment does NOT own

| What | Who owns it | Imported as |
|---|---|---|
| WebGPU usage flags | `GpuConstants`, 0-foundation | `@engine/0-foundation/gpu/GpuConstants` |
| Deterministic PRNG | `Pcg32RandomImpl`, shared contracts | `../../packages/shared-contracts/src/sdk/deterministic-utils` |
| Bit-exact state hash | `KernelStateHash`, the DOD kernel | `@engine/1-kernel/core/kernel/KernelStateHash` |

A first version of this experiment carried its own `gpu-usage.ts`, its own
`mulberry32` and its own FNV-1a byte hash. All three were written without
checking, and the repo already had all three — the first was a verbatim copy of
`GpuConstants`, table and spec citation included. That is the duplication
AGENTS.md §2 names as a bug, and all three are now gone.

Two of the three are imported only where they are legitimate: the state hash by
the test, not the bench. Reaching from a browser experiment into the kernel
drags a file that does not compile under `noUncheckedIndexedAccess`, and a bench
that needs the kernel to be measured is measuring the wrong thing.

## The GPU could not be reached here

Headless Chromium reports `navigator.gpu` present and `requestAdapter()` null
on this machine, for bundled Chromium, system Chrome and system Edge, across
fourteen flag combinations. `verify.mjs` therefore exits **3** — an environment
limit, kept distinct from 1 = "GPU present and the pipeline failed".

The render path is not left unverified: `createBench()` takes its device from
its caller, so `test/experiments/helpers/benchEnv.ts` drives it with a recording
double and the right calls are asserted. That suite runs everywhere.

## Design notes that cost something to learn

- **COOP/COEP are not optional.** `SharedArrayBuffer` does not exist without
  them, and a `ArrayBuffer` fallback silently strips the canary audit.
- **`?? 0` is a bug, not a guard.** Under `noUncheckedIndexedAccess` it turns an
  out-of-range index into a black quad. The invariant is established once in
  `createBuffers` and asserted at the call sites instead.
- **Two owners for the entity count is a desync.** The loop bound in `update.ts`
  is derived from the view's length.
- **The instance stride is 32, not the legal 28.** 28 bytes is a per-backend
  question this project cannot answer yet; 4 bytes per entity is not.
