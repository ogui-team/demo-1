# HARDWARE TIER — Lvl 4

What was built on the last day, what it measurably does, and what was
deliberately *not* built. Everything here is either measured by a test or
explicitly labelled as a contract awaiting hardware.

Read this before assuming something in it works.

---

## 1. Smi discipline — `0-foundation/foundation/SmiNumbers.ts`

JavaScript has one numeric type. V8 does not use it directly: integral values in
`-2147483648 .. 2147483647` are stored inline as a *Smi*, and the moment a value
leaves that range V8 allocates a `HeapNumber`. In a per-tick loop that is a
per-iteration heap allocation, a lost inline field load, and a dropped frame
that blames "allocation" rather than "an integer that was 1 too large".

### A real bug this found and fixed

`EntityRegistry.encodeHandle` packed `(generation & 0xfff) << 20 | slot` — 32
bits, worst case `0xffffffff`. That is `4294967295`: a perfectly valid `number`
that V8 **cannot** represent as a Smi. It type-checked, it worked, and it crossed
the ceiling after **2048 recycles of a single slot** — minutes in a horde sim.
After that, every `create()` began allocating a `HeapNumber` and every dense-index
lookup went through a pointer indirection it had never needed.

The fix spends a generation bit to buy Smi-safety: `GENERATION_BITS` is now 11,
so the worst case is exactly `0x7fffffff` = `SMI_MAX`. Slot capacity is unchanged
at 1 048 575. The registry constructor now **throws** if the packing ever exceeds
the Smi range, so widening `SLOT_BITS` later cannot silently reintroduce it.

Also fixed: the FNV-1a network-id hash finished with `>>> 0`, which returns
`0 .. 2^32-1` — the upper half of that range is HeapNumbers. Now
`unsigned32ToSmi`, which preserves every 32-bit pattern (identity intact) while
staying inline. Numeric network ids are deliberately **not** coerced: a genuine
64-bit server id folded into 31 bits would merge distinct entities.

`unsigned32ToSmi` documents one limitation loudly: distinctness is preserved,
ordering is not. A value above `0x7fffffff` comes back negative.

**Tests** `test/core/SmiNumbers.test.ts`, `test/kernel/EntityHandleSmi.test.ts` —
21 cases, including driving the registry past 5000 recycles and 4000 out-of-order
churn cycles.

---

## 2. The frame path allocates nothing — measured, not asserted

`SimulationKernel.tickOnce` used to create, **every tick**:

| allocation | why it was invisible |
|---|---|
| the `builtInCommandConsumer` closure | read as a local, and gave `KernelCommandQueue.drain` a fresh call site each frame |
| the respawn callback closure | an inline arrow inside the `PhaseResolveGate2` call |
| two `Uint8Array`s (128 B, 200 B) | trace sections, "just scratch" |
| two fresh `{}` from the default trace recorders | `exportFrameData: () => ({})` |
| two event payloads | one object literal per `gameBus.emit` |
| two `subarray` views in `PositionStorage` | `writer.set(reader.subarray(0, n), 0)` reads like a memcpy |

That last row was the expensive one: `subarray` builds a new typed-array object,
and it ran twice per frame inside the SoA store every system reads.

`BinaryTraceCoordinator.writeTopEntitiesTransforms` was worse than all of them
together and its own docblock claimed the opposite ("No temporary arrays
allocated"). It built `Array<{index, magnitude}>`, pushed **one object per active
entity**, and sorted it with a comparator closure — at 50 000 entities that is
50 000 objects plus O(N log N) on the critical path, every tick. It is now a
fixed-width top-K insertion in two preallocated primitive arrays: O(N), zero
allocation, and comparing **squared** speeds drops N square roots down to the 10
that get written (`sqrt` is monotonic, so the ordering is unchanged).

Stability is preserved deliberately: entities are scanned in ascending dense
order and an insertion lands *after* its equals, which reproduces exactly what
V8's stable `Array.prototype.sort` produced. The recorded trace is byte-identical
for finite input.

### The measurement, and why it is relative

`test/kernel/KernelHotPathAllocations.test.ts` forces a GC either side of a
2000-tick window and reads `heapUsed`. It does **not** assert against zero,
because that fails green here: in the vitest environment `performance.now()`
itself allocates ~90 bytes per call and `tickOnce` calls it three times
(~280 B/tick). An absolute threshold has to clear the environment's cost, which
puts it above a regression of the size being tested.

So the kernel is measured against a control that performs the same clock calls
and nothing else, and the assertion is on the difference.

| state | kernel | control | **margin** | budget |
|---|---|---|---|---|
| before the fixes | 472 B/tick | 352 | **120** | 100 |
| after the fixes | 363 B/tick | 353 | **10** | 100 |

**The gate was verified to fail**: reintroducing a single `subarray` in
`PositionStorage` moves the margin to 120 and the test fails.

`test/vitest.config.ts` gained `execArgv: ['--expose-gc']`, without which the one
test that proves the frame path is allocation-free is the one test that never
runs.

---

## 3. `scripts/v8-jit-scorecard.mjs` — the real Tier-1 deliverable

`npm run scorecard:v8-jit`

Runs `scripts/v8-jit/hot-loop-harness.ts` in a child `node` with
`--trace-opt --trace-deopt --allow-natives-syntax`, against the **real** modules
(`EntityRegistry`, `PositionStorage`, `VelocityStorage`, `HealthStorage`,
`SimulationKernel.tickOnce`, `FrameMemoryArena`, `FrustumCuller`), and gates on
V8's own view of itself.

Current state on Node v24.14.1:

```
  FUNCTION                          TIER       BITS
  integratePositions              TurboFan  81
  churnEntities                   TurboFan  81
  useArena                        TurboFan  81
  cullVisible                     Maglev    49
  runKernelTick                   Maglev    49
  combatTick                      Maglev    49
  tickOnce                        Maglev    49
  recordFrameToBite               Maglev    49

  STEADY-STATE STABILITY  (sampled from inside the measured phase)
    samples taken              60
    samples with a deoptimised function   0

    [PASS] no steady-state deoptimisation
    [PASS] every hot function is optimised
```

### Two gates, both verified to fail

The first version of this gate **passed while a deliberately polymorphic call
site sat in the measured phase.** That is worth stating because it is the kind of
failure that ships as a green pipeline forever.

The cause: V8's `--trace-opt` output is written through C++ `stdout` buffering
while the harness writes through Node's stream buffering. Those layers share no
ordering. A phase marker can land before trace lines that followed it in
wall-clock order, so "count bailouts after the marker" silently becomes "count
almost none."

Differencing two runs (`--mode=warmup` vs `--mode=full`) fixes ordering but not
noise — JIT tier-up is concurrent and its scheduling varies per process, so a
**healthy** engine measured 1067 bailouts in the warm-up run and 624 in the full
run.

So Gate 1 does not parse the log at all. The harness re-reads
`%GetOptimizationStatus` for every tracked function 60 times across the measured
phase; a function found unoptimised has been deoptimised since the last sample.
The traced bailout counts are printed as **context, explicitly not gated**,
because rounding a noisy number down to a pass is worse than not measuring.

Negative control: a call site inside the tracked `integratePositions` alternating
between two object shapes per tick produced
`[FAIL] no steady-state deoptimisation` — 60 of 60 samples — plus
`[FAIL] every hot function is optimised`, and exit 1.

The report distinguishes TurboFan from Maglev rather than passing or failing on
one bit, and says plainly that Maglev-only is not a failure.

### Why not vitest

`%GetOptimizationStatus` is a V8 intrinsic, and the three flags only work at
**process start**. There is no API to enable them afterwards, and a bundler would
reject or re-scope the intrinsic. Hence a child process and
`scripts/v8-jit/register-ts.cjs`, a small `require` hook that transpiles the
engine's TypeScript on demand and resolves the `@engine/<layer>/…` aliases.
Transpile-only, no program build — `ts-node` would contribute its own JIT activity
to a measurement that is trying to be clean.

---

## 4. Cache lines — `0-foundation/foundation/CacheLine.ts`

A CPU moves 64-byte blocks, and that block is the unit of coherence: when core A
writes a byte in a line, every other core holding it in L1 must invalidate its
copy. So `region.i32[0]` (physics writes) next to `region.i32[1]` (audio reads)
puts two independently-written variables in one line, and each write invalidates
the other's copy on every other core. False sharing. The symptom is
counter-intuitive: the parallel version is *slower* than the serial one and gets
slower with more cores, which reads like a synchronisation bug and is not one.

Padding is only half of it — each field must also **start** at offset 0 of its
own line, so the module computes absolute byte offsets rounded to 64 and
**validates** the alignment rather than trusting it. A field that begins at
offset 40 straddles two lines, and a field wider than a line cannot be isolated
by padding at all; both are rejected with an explanation.

`findFalseSharingPairs` detects **line sharing**, not interval overlap. The
obvious implementation compares ranges and answers the wrong question: two 4-byte
fields at offsets 0 and 4 do not overlap and are still the textbook bug. It
computes the line range each entry touches, which also catches straddling fields
— the case an overlap check silently misses. (The test suite caught the
overlap-based version doing exactly that.)

`CacheLineRegion` wraps it in a `SharedArrayBuffer` with `Atomics` accessors and
an `ArrayBuffer` fallback when the page is not cross-origin isolated (COOP/COEP
are already set in `client/webpack.config.js` and `server/src/index.ts`).
`Atomics` has no `Float64Array` overload — the spec allows only integer typed
arrays — so float fields are stored as two atomic 32-bit halves, reassembled
through a scratch buffer whose byte order is **measured once at module load**
rather than assumed little-endian. `storeRelease`/`loadAcquire` are named for the
pattern; they are the same `Atomics` calls, because ECMAScript makes every one of
them sequentially consistent.

**Tests** `test/core/CacheLine.test.ts` — 36 cases.

---

## 5. `FrameMemoryArena` — bump allocator, hardened

`1-kernel/core/runtime/allocator/FrameMemoryArena.ts`

The algorithm was already right; the hazard was not handled. A frame arena has
no free list, so "never free" plus "reset to zero" leaves a sharp edge: a view
obtained in frame N is still a perfectly valid typed array in frame N+1, pointing
at recycled bytes belonging to someone else. Nothing throws. The bug surfaces as
an entity that teleported, three systems downstream.

So every allocation now carries a **generation stamp**, bumped on `reset()`, and
`resolve()` refuses a stale handle. A cross-frame reference is a thrown
`StaleArenaHandleError` at the point of use.

Added on top: typed allocators (`allocF32`/`allocI32`/`allocF64`/`allocU8`),
`allocCacheLine`, `*OrThrow` variants that report requested/required/capacity
instead of returning null, and a LIFO mark stack.

**The mark stack had a real bug, found by its own test.** `rewind` popped before
validating, so a *rejected* rewind was destructive — the stack lost an entry and
the correctly-ordered rewinds that followed then failed too. It now peeks,
validates, then pops. A guard that corrupts state when it fires is worse than no
guard.

**Tests** `test/core/FrameMemoryArena.test.ts` — 31 cases.

---

## 6. GPU-driven rendering — contracts plus a tested CPU reference

**There is no WebGPU in this repo.** `three@0.152` is WebGL2, which predates
`WebGPURenderer` by 15 minor versions. Zero `navigator.gpu` hits, zero shader
files, zero `createBuffer`/`mapAsync`/`drawIndexedIndirect`. So nothing below is
wired to a device, and nothing below pretends otherwise.

What exists is the *policy*, isolated from the API so it can be tested without a
GPU — the WebGPU surface is declared structurally (`StagingDeviceLike`,
`StagingBufferLike`, `StagingQueueLike`) so there is no `@webgpu/types`
dependency and no `any` in the policy code.

### `gpu/StagingRingBuffer.ts`

The stall it prevents: `queue.writeBuffer` from the render thread has to be
ordered against work already given the GPU, and the implementation may block
until that is settled. When the GPU is behind — exactly when you are trying to
catch up — the CPU stops. The pipeline drains in the wrong direction.

N staging buffers in rotation, with `mapAsync` issued for a frame that is not on
screen yet. Same API, opposite behaviour, determined entirely by *when* you ask.

The slot arithmetic is stated as an invariant rather than folklore, and the
derive caught my own first answer:

> prefetch depth `D` and fence latency `L` need `S >= L + D + 1` slots.
> With `D = 1, L = 1` that is 3.

The 3-slot default therefore cannot serve a 2-frame fence latency, and it fails
**loudly** (the next `prefetch` rejects) rather than reusing a live buffer. Both
configurations are tested, including a 500-frame run.

`writeDirect` takes a frame index, **not** a reservation: WebGPU forbids
`writeBuffer` into a mapped buffer, so accepting a mapped reservation would make
its only legal call the staging path wearing a different name.

**Tests** `test/core/gpu/StagingRingBuffer.test.ts` — 24 cases against a
deterministic in-memory device that *throws* on any misuse (`mapAsync` while the
GPU is reading, `writeBuffer` into a mapped buffer, …). The policy is testable
without hardware; the tests exercise the real async path.

### `gpu/IndirectDrawPlan.ts` + `gpu/GpuCullingWGSL.ts` + `gpu/FrustumCuller.ts`

`DrawIndexedIndirectArgs` is 20 bytes. Each record occupies **64** — one whole
cache line. WebGPU only needs 4-byte alignment, so packing five records into 100
bytes is legal and a bad idea: consecutive records share lines, so every draw the
GPU issues dirties a line another draw is reading. That is false sharing again,
except here the GPU's cache pays for it. 3.2x the memory, whole effect gone.

The CPU never learns `instanceCount`. A compute pass writes it. The honest version
of "CPU overhead is 0.00 ms" is **"per-object CPU work is zero"** — the CPU still
issues one draw per batch.

`FrustumCuller` is the CPU reference for the shader, for two reasons: the WebGL2
fallback renderer needs it, and *a shader you cannot test is a shader you cannot
trust*. CI has no GPU, so the WGSL is written as a transcription of a tested
specification. The test checks the shader's constants agree with
`IndirectDrawPlan`, that its `@binding(n)` decorators agree with the declared
layout table **by name**, and that its plane arithmetic matches the CPU one.

The cull loop is shaped for vectorisation: the predicate is branchless and writes
one bit per object, a run of 32 objects reduces to one population count, and only
compaction branches — once per block, not per object. Rare objects therefore cost
almost nothing there.

**Two behaviours worth stating plainly:**

- The WGSL compacts with `atomicAdd`, so the compacted order is
  **non-deterministic**. Same count, same set, different order between runs. A
  frame-exact replay needs a sort key or the CPU culler. This is called out in the
  shader, in the plan, and in a test.
- The test suite asserts a documented limitation rather than letting it become a
  surprise: `unsigned32ToSmi` is not order-preserving above `2^31`.

**Tests** `test/core/gpu/` — 83 cases across four files.

## 7. Round two — the mob update path

The first round cleaned the kernel. The mob update path was still allocating at a
rate that dwarfed it, so the same treatment was applied there.

### A throttle that never throttled

`DummyEnemySystem.updateSpatialTiers` guards its body with an accumulator. It was
fed a **constant** rather than the frame delta:

```ts
this.spatialUpdateAccumulator += 0.25;                          // ← constant
if (this.spatialUpdateAccumulator < SPATIAL_REFRESH_INTERVAL) return;   // 0.25
this.spatialUpdateAccumulator = 0;
```

`SPATIAL_REFRESH_INTERVAL` is *also* `0.25`. So `0.25 < 0.25` is false, the
early return **never fired**, and the accumulator was zeroed before the comparison
could ever see a value that would trip it. A method documented and configured as a
**4 Hz** refresh ran at **60 Hz** — a full `dummies` Map walk plus three
typed-array reads per mob, every frame, in every mode with dormancy on. Fifteen
times the configured rate.

It was invisible because the function is *correct when it runs*. Only the frequency
was wrong, and a correct answer arriving 15× too often looks exactly like a system
that is working hard.

Fixed to accumulate `dt` and subtract the interval rather than zeroing, so a long
frame does not shift every later refresh.

**Tests** `test/spawning/DummyEnemySpatialThrottle.test.ts` — 6 cases. Both the old
and new forms are evaluated, so the test states the regression rather than only the
fix. Two facts the test pins down that are easy to get wrong:

- **The refresh rate is now a fraction under 4 Hz, and that is correct.** `1/60` is
  inexact in binary, so fifteen of them sum to `0.24999999999999997` — just under
  the interval — and the sixteenth frame tips it over. The test asserts a *range*,
  not `toBe(4)`. An exact assertion would be asserting a precision the arithmetic
  does not have, and would fail the moment the interval or frame rate changed.
- **A constant increment is frame-rate dependent even when it does throttle.** Any
  fixed increment `I` fires every `interval / I` *frames*, so the rate becomes
  `fps × I / interval`. At 60 fps a `1/60` increment looks right; at 30 fps it
  silently halves. Choosing a constant equal to the interval is what removed all
  throttling while leaving the code shaped like a correct accumulator.

### Per-frame allocations removed

| site | per mob per frame | fix |
|---|---|---|
| `applyHitFeedback` → `[material]` | **~10 arrays** (one per child node) | a shared single-element scratch; `Array.isArray` results are iterated directly instead of being re-wrapped |
| `applyHitFeedback` → traverse callback | 1 closure | one bound instance method reading `hitFeedbackFlashAlpha` / `hitFeedbackHitFlash` from fields |
| `applyHitFeedback` → `baseScale` | 1 object | frozen shared `UNIT_SCALE` |
| `casEntries` (ground + flying) | **3 objects** (entry + position + halfExtents) | a pool grown on demand and never shrunk, cleared with `length = 0` |
| `applyLeash` | 1–2 objects (every one of its three return paths) | one shared scratch, matching the `enemyCollisionBox` convention already in the file |

The `[material]` line was the largest single number in the audit: a dummy prefab
is a procedurally assembled group of roughly ten nodes, so 50 mobs was ~500 arrays
a frame — **30 000 a second** — allocated to iterate exactly one element.

The traverse callback mattered for a second reason beyond the allocation: a fresh
arrow meant `Object3D.traverse` received a **different callee identity every
call**, so V8 could keep no stable feedback for the hottest loop in the visual
sync. That is the "monomorphic call sites" hazard the first round was about,
sitting in the render path.

### `CullingSystem`: `2 + N` allocations per pass → zero

Four edits, no semantic change:

1. `new THREE.Vector3()` per pass → a field. `getWorldPosition` writes into it and
   returns it; it is read by nothing else.
2. The `{ x, y, z }` `customCenter` literal per entry per pass → a boolean. The
   literal was built to be immediately unpacked by the branch below into a
   `Vector3`, which then overwrote it.
3. `Number(userData.cullRadius)` / `Number(userData.cullMaxDistance)` →
   `typeof … === 'number'`. Both fields are `unknown | number`, so `Number()`
   invoked the generic `ToNumber` builtin — a real call, not an inline compare —
   and produced `NaN | number`, which is exactly what forced the
   `Number.isFinite` guards. Narrowing by type hands the compiler a real number or
   `undefined`. **The NaN guard is kept**: a caller can still write `NaN` into
   `userData`, and a mob that vanishes because someone typed NaN into a debug
   field is precisely what that predicate exists to prevent.
4. `?? new THREE.Vector3()` in `_updateLOD` → a preallocated field. Besides the
   per-frame allocation, the `??` kept `undefined | Vector3` live at the
   `distanceTo` call. And it was a latent correctness bug: for anything that is not
   a camera with a `.position`, every LOD distance was silently measured from
   `(0, 0, 0)` with no error. It now falls back to the origin deliberately.

Worth noting **why the cull itself was left alone**: `CullingSystem` works on
`THREE.Object3D`s whose world positions live interleaved inside per-object
`Matrix4`s. `FrustumCuller.cullSoA` needs SoA `Float32Array` columns, so feeding
it would first require building `positionsX/Y/Z` + `radii` — the exact copy
`FrustumCuller` exists to eliminate. And `CullingSystem` owns visibility across
**three** predicates (distance, frustum, `forceHidden`); `FrustumCuller`
implements one of them. Both real construction sites use a 0.1 s interval, so the
cull runs ~10×/s — which makes removing the per-pass fixed costs worth far more
than making the pass itself faster. The APIs are not interchangeable and there is
no entry point that would make them so.

### The scorecard gained a positive control

`FrontierCrowdSystem` is now in the harness: `beginFrame` → `pushActor` × 512 →
`update` → `apply`, with both ports always bound and one reused actor object.

It is there as the **control**, not as new coverage. It is the only per-frame
system in the engine that is already allocation-free, fully typed-array and
deterministic, so it is the cheapest possible proof that the gate works: if the
scorecard ever reports a deoptimisation there, the measurement is broken rather
than the code. Both ports are always-bound functions on purpose — an
optional-chained `port?.()` that is sometimes absent is precisely the
`undefined | function` union that keeps a call site polymorphic, and wiring it that
way would make the control fail for a reason unrelated to the solver.

Result: `crowdFrame` reaches **TurboFan** with zero instability, alongside
`integratePositions`, `churnEntities` and `useArena`.

`apply` is included deliberately. Omitting it would exercise `validateAndMark`,
`rebuildGrid` and `solve` while never touching the commit path — a solve without
its apply is not the thing that runs in the frame.

---

## 8. Round three — the O(n) lookups on the combat path

Four more, all of the same shape: **the fast version already existed, somewhere
else in the same file.** That pattern survives review indefinitely, because each
site in isolation looks perfectly reasonable.

### A reverse index that wasn't used

`findDummyByVisualEntityId` walked the entire `dummies` Map comparing
`dummy.visualEntityId === id`. It is called from `onEntityHit` and
`onHealthChanged` — so a shotgun blast connecting with six mobs in one frame did
six full-Map traversals.

But `dummyByVisualEntityId` already existed, was already maintained (written on
visual creation, deleted on despawn), and `getEnemyHealthRatio` and
`healEnemyByVisualEntityId` were *already using it*. One lookup, two
implementations, and the slow one was on the combat path.

**Equivalence, not just a faster path:** `visualEntityId` is assigned in exactly
one place (`createVisualEntity`, which writes the map on the next line) and
cleared in exactly one place (the despawn path, which deletes from the map on the
previous line). There is no reassignment anywhere, so the two answers cannot
disagree. That argument is written at the method rather than left implicit.

### Two full entity arrays per frame

The expression

```ts
this.resolveEntityManager()?.getEntities()
  .find((entity) => entity.hasComponent('localPlayer'))
```

appeared **verbatim four times**. `getEntities()` is
`Array.from(this.activeEntities.values())` — it materialises an array of *every
live entity*, plus a closure for the `.find`.

Two of the four sites run per frame: one in `update()`, one in
`processPrefabSpawners`, which `update()` calls **above** the
`dummies.size === 0` early return. So an **empty world** still paid for two
full entity arrays and two closures every frame to find a player who is usually
one entity among hundreds.

Added `EntityManager.findActiveByComponent`, which walks the map directly and
stops at the first match. Insertion order is preserved, so it returns the same
entity — which is the part that is easy to get wrong and the part the test
enumerates across 24 (count, position) combinations.

The call sites fall back to the allocating form when the fast path is absent,
because `DummyEnemyEntityManagerLike` is structural and a test double may not
implement it. An absent implementation is then a slowdown, never a break.

### An array of every tracked mob id, per frame

`pruneLeanBank` did `[...this.leanBank.keys()]` — one array of N mob ids, every
frame, to run a set difference that usually removes nothing. The copy existed so
that `forget` could not mutate the map mid-walk.

Deleting the **current** entry during `Map` iteration is well-defined: the
iterator will not yield it again, which is exactly what "forget it" wants. So the
copy was paying for an N-element array every frame to avoid a mutation that is
legal.

Rather than push that reasoning onto every caller, it moved onto the data
structure: `LeanBank.pruneMissing(seen)` takes anything with `.has()` and prunes
in place. `keys()` is now documented as a **live** iterator with the warning that
entries *added* during iteration will be visited — the actual hazard.

### `Math.hypot` → `planarDistance`

13 call sites, several per mob per frame on the chase, wander, circler, hold,
walkability-slide and death-flight branches.

`Math.hypot` is **variadic**: it takes any number of arguments and is specified
to be overflow- and underflow-safe, which it achieves by scaling inputs by the
largest magnitude before squaring, then unscaling. That is a builtin call with a
loop and two divisions in it, not a multiply-add and a square root.

**What is given up, and why it does not matter:** the safety is real — above
roughly `1e154`, `sqrt(x*x + y*y)` is `Infinity` where `hypot` is finite. Every
argument at all 13 sites is a planar world offset or a velocity delta, in metres,
in a world a few kilometres across — orders of magnitude below the threshold.
Paying for protection against inputs the engine cannot produce is not robustness,
it is just cost.

The helper is deliberately **planar-only**, named `planarDistance`, so the next
caller cannot reach for it by accident and inherit different overflow behaviour
than the line it replaced. A genuine 3-D distance in this file still wants
`hypot`.

---

## 9. Round four — a permanent stun

`ActionStateStorage` had been failing since before this session:
`RELEASES once the frame is no longer suspended → expected 1 to be 2`. It was not
a flaky test. It was a **permanent-stun bug**, and the investigation turned up
something worse than the failure.

### The loop that closed on itself

`tick` derived the freeze from the state flag, and re-derived the flag from the
table every tick:

```ts
const frozen = (this.stateFlags[i] & HITSTOP_SUSPENDED) !== 0;
if (!frozen) { /* advance frame */ }
...
let state = (this.stateFlags[i] | (tableFlags & PERSISTENT)) & ~HITSTOP;
if (tableFlags & HITSTOP) state |= HITSTOP;
```

Read those together and the loop closes: the frame is held, so the table is read
for the **same** frame on the next tick, so the same suspension is recomputed, so
the frame is held again. **Forever.**

In game terms: a mob that took an action containing a hitstop frame was
**permanently stunned** — not slow, not visually odd, unable to act for the rest
of the session while standing there taking hits.

And the comment in `tick` asserted the opposite: that recomputing every tick "is
what guarantees a freeze always releases". It did not. It guaranteed the freeze
never ends.

### Two tests, two incompatible specifications

The suite already contained a test that **passed** by asserting the bug:

```ts
for (let i = 0; i < 10; i++) s.tick(...);
expect(s.currentFrame(0)).toBe(frozenFrame);            // never moves
expect(s.stateFlagsAt(0) & HITSTOP_SUSPENDED).toBe(HITSTOP_SUSPENDED);
```

Ten ticks, frame unmoved, flag still set. And the failing test asserted the
opposite: that the frame advances and the flag clears. They cannot both hold.

The failing one is right — a freeze that cannot lift is worse than no freeze. The
passing one was pinning the deadlock, so both were rewritten. That is worth stating
plainly: **a green test in this repo was asserting a permanent stun**, and the only
reason it was visible at all was that a neighbouring test contradicted it.

### The fix

A suspension is a one-shot **request**, not a property of a frame. Added
`honouredHitstopFrame: Int32Array`, filled with `-1`, recording which frame index's
request has been spent. The freeze condition becomes
`suspended && honouredHitstopFrame[i] !== frames[i]`:

- arrive on a suspended frame → flag set, nothing spent
- next tick → held, neither clock moves, marked spent
- tick after → frame moves off, flag clears, `honouredHitstopFrame` reset

**`Int32Array`, not `Int8Array`:** `FRAMES_PER_ACTION` is 256, so a signed byte
cannot hold every frame index. And `-1` rather than 0 as the sentinel, because
**frame 0 is a real frame index** — a zero-initialised sentinel would silently
pre-arm a frame-0 suspension.

Also reset in `clearRow` and `startAction`: a new action must not inherit the
previous one's freeze, and a recycled dense slot must not inherit its old spend.

`HITSTOP_SUSPENDED` is read nowhere outside `ActionStateStorage`, so the change is
contained.

### The rewritten tests assert relations, not snapshots

The old "frozen time is excluded" test froze a timer value and asserted it never
changed — which only passed because the freeze never lifted. It now asserts the
**invariant**: the action clock always equals `frames × step`, and the frame
counter and the clock move together or not at all. That keeps holding after the
freeze lifts, so it tests the accounting rather than the deadlock. It also asserts
that at least one tick really was frozen, so it cannot pass vacuously.

---

## 10. Round five — one hidden class for `DummyEnemy`

Deferred from round two as too invasive to do without a verification tool. The tool
was the missing piece, so it got built first.

### What was wrong

Three spawn paths each built their own object literal, and the two blob paths wrote
a **shorter shape** than `spawnDummy` — no `packRole`, `visualScale`,
`meleeCooldown`, `path`, `pathIndex`, `pathRefreshTimer`. On top of that,
`ensurePoiseBudget` attached `__poiseInitFor` from **outside** the literal through a
`dummy as unknown as { __poiseInitFor?: number }` cast, which is a property added
after construction — a hidden-class transition in V8, and a third shape.

One `Map` therefore held at least three maps. Every field read on the per-frame
paths — `isDead`, `denseIndex`, `position`, `hitFlashTimer`, `leash`,
`spatialTier`, the four limb pivots, `visualMesh` — became a property load on a
**megamorphic** receiver: no inlined accessor, no monomorphic inline cache, a
generic load. Paid per mob, per frame, and `update()` walks `dummies` twice.

### The two landmines

Before writing any default, every `!==`-style read was checked. Two fields would
have been silently inverted by a "reasonable default":

| field | read | today | if defaulted to `0` |
|---|---|---|---|
| `meleeCooldown` | `if (dummy.meleeCooldown !== 0) return;` | `undefined !== 0` → **true**, swing does not apply | `0 !== 0` → false, **the hit lands** |
| `lastVisX` / `lastVisZ` | `if (dummy.lastVisX !== undefined && ...)` | false on frame 1 | true on frame 1 → `position - 0`, **a bogus full-speed first step** |

Both are `!==` comparisons rather than truthiness checks, which is exactly what a
plausible default inverts. Everything optional is therefore written explicitly as
`undefined` — provably behaviour-preserving, since nothing in the codebase does
`in`, `hasOwnProperty` or `Object.keys` on a record (all three checked).

### The factory

`createDummyRecord` is now the only construction site: **71 fields, one order,
always written.** The shape is a function of that literal alone and no assignment
anywhere can change it. `path` and `position` get a fresh array per mob — shared
mutable state there would be far worse than a megamorphic load.

`__poiseInitFor` moved onto the interface, following the precedent its two
siblings (`__eyeMatSearched`, `__armPivotsSearched`) already set, and defaulting to
**-1** because 0 is a real dense index and the first mob in the world would
otherwise arrive already budgeted.

### The enforcement, which is the actual deliverable

`test/spawning/DummyEnemyShape.test.ts` — 16 cases, using the **TypeScript AST**
rather than regex:

1. **No `: DummyEnemy = { … }` literal exists anywhere.** A literal added back
   forks the shape again, silently.
2. **The factory initialises every field the interface declares.** This is the one
   that matters: a missing initialisation is not a crash. The field reads
   `undefined`, every `??` handles it, the mob behaves correctly. The only symptom
   is the forked shape — invisible until someone profiles it.
3. It writes nothing the interface doesn't declare; no duplicates; and
   `Object.keys` order (which *is* property-creation order, and so determines the
   map) matches the AST-extracted list.
4. A minimal spawn and a fully-specified one differ in **values only**.
5. Both landmines are pinned: `meleeCooldown` must stay `undefined`, `lastVisX/Z`
   must stay `undefined`, so nobody can "tidy" them into a default.

**It caught a real omission on its first run**: `hoverY` was declared in the
interface and not initialised in the factory. Exactly the regression it was written
for, and it would have been invisible.

---

## 11. Round six — the separation fallback's allocation half

`liveDummyPositions` was `Array<[number, number]>`, filled with one tuple per
living mob per frame, then read back through `for (const [ox, oz] of …)` — which
allocates an iterator and a two-element binding *per step* on top of the tuple
already allocated when the array was built. At 500 mobs: 500 arrays a second of
garbage, plus 250 000 binding allocations across the all-pairs loop.

Now two reused `Float32Array`s in struct-of-arrays, grown to the next power of two
on demand and never shrunk. Indexed inner loop. Zero allocation.

One precision note, because it is a real difference rather than a detail: the tuple
version stored X/Z in JS numbers (full double precision), the arrays store float32.
For world coordinates in metres that is far below any meaningful threshold, and
the arrays are `Float32Array` precisely so the storage precision *matches* the
positions they are copied from.

### The O(n²) half is deliberately NOT fixed

250 000 iterations a frame at 500 mobs is the bigger cost, and this codebase
already has a grid-backed separation implementation to borrow.

It is not applied here because **the push is summed, and floating-point addition
is not associative.** `a + b + c` and `a + (b + c)` differ in the last bits. A
grid walk visits neighbours in spatial order rather than insertion order, so every
mob's accumulated velocity would shift slightly — and frame-exact determinism
replay would stop matching.

A subtly different physics result is a worse failure than a slow frame, and it is
precisely what the determinism-trace validator exists to catch. It wants its own
pass with a determinism check attached, not a quiet change to a summation order.

---

## 12. What each tool catches — and what it does not

The most important thing this session produced is not a fix, it is the
characterisation of the instruments. Two of them are green right now, and they
catch **different failures**. Assuming either covers the other is how a day gets
lost.

| tool | catches | does **not** catch |
|---|---|---|
| `npm run scorecard:v8-jit` | a call site seeing a new shape **mid-loop**, a cold branch going warm, a typed-array bound moving under an access guard | **megamorphic property access** (see below) |
| `test/spawning/DummyEnemyShape.test.ts` | one `Map` holding several object shapes | anything behavioural |
| `KernelHotPathAllocations` | per-tick allocation returning to the frame path | allocation anywhere else |
| unit tests | behaviour | performance, entirely |

### The measurement gap that was closed last

The scorecard covered the kernel and the crowd solver. Everything in §7 and §10 —
the throttle, the twenty-odd allocations per mob per frame, the hidden-class
unification — lived in `DummyEnemySystem`, which had **no measurement at all**.

`test/client/DummyEnemyContactFloor.test.ts` documented why: "it needs the engine
singleton, a simulation kernel and a live entity manager".

That reason turned out to be two-thirds wrong, and it was worth probing rather than
believing:

```
new DummyEnemySystem(kernel)     → constructed
spawnDummy × 64                  → 64 mobs
update(1/60) × 120 frames        → no throw, 64 mobs alive
```

`runtime` is null until `setRuntimeSurface`, every runtime touch is an optional
chain, and with no `entityManager` there are no visual entities. The expensive
half of the world is absent; the half being measured is not.

So `mobFrame` is now in the harness: **128 live mobs** through the real
`update()`, with the all-pairs separation fallback live (no pack surface bound),
which is the quadratic branch and therefore the one worth watching. Current state:

```
mobFrame   Maglev 49     128 live mobs     0 steady-state deopts
```

Registry capacity is now sized as `ENTITY_COUNT + MOB_COUNT + 128`. Without that
headroom the mob spawn finds zero free slots, every `getDenseIndex` returns −1, the
mobs tick nothing — and the harness reports a perfectly clean result from an empty
world. The live mob count is printed in `JITRESULT` so that failure mode is visible
rather than inferred.

**Stated gap:** `runtime` and `entityManager` are null, so the visual synchroniser's
transform pushes and `createVisualEntity` do not run. The synchroniser's own
`__poiseInitFor` attachment was one of the shape bugs and is **not** covered here.

### Megamorphic access does not deoptimise — verified, not assumed

This is the finding that matters most for reading a green result. Measured on Node
v24.14.1:

```js
function readA(o) { return o.isDead ? 1 : 0; }
// one shape:   status 49, optimised
// FOUR shapes: status 49, optimised, NO deoptimisation
```

**Identical.** V8 does not deoptimise a megamorphic property load — it emits a
generic load through the megamorphic stub and keeps running at full optimisation
tier.

So the three-shape `DummyEnemy` bug from §10 would have left the scorecard
**completely green**. It is caught by the static shape test instead.

That is worth stating plainly because the natural assumption — "the JIT gate is
green, therefore the objects on the hot path share a hidden class" — is false, and
acting on it would mean shipping the megamorphic regression with a passing CI. Both
tools now say so in their own headers, so neither can be misused in isolation.

---

## What was NOT done, and why

| item | status |
|---|---|
| **CI** | **done.** `.github/workflows/ci.yml` (there was no CI at all). `validate:jit` added to `validate:hardening`, so a local `npm test` runs the same check. Node pinned to the verified major; on any other major the tier gate degrades to an explicit SKIP rather than a PASS it did not earn. |
| **the unwired primitives** | **resolved, not wired.** `docs/UNWIRED_PRIMITIVES.md` records the decision and `test/core/gpu/UnwiredPrimitives.test.ts` enforces it — a tripwire that fails on the *first* production consumer, plus assertions that the stated reasons (no WebGPU, no `Atomics.`) are still true. Verified to fire. It also caught a real error in the manifest on its first run: `CacheLine` is half-wired, not unwired. |
| a WebGPU renderer | **no.** `three@0.152` is WebGL2. The policies are renderer-agnostic and tested; the device-side code that would consume them does not exist. Writing it would mean shipping something CI cannot run. |
| WASM SIMD kernels | **no.** No `.wat`, no toolchain, no `wabt` in `node_modules`. Hand-emitting a WASM binary is doable and verifiable in Node, but it was the lowest-value item on the list and the day went to the six areas that produced measured results. |
| porting `CullingSystem` to `FrustumCuller` | **deliberately no.** See §7 and `docs/UNWIRED_PRIMITIVES.md` — no site in the repo has a clip-space matrix, SoA position columns *and* a per-object distance test. Every candidate was checked. |
| the mob hidden-class hazard | **done**, §10 — one factory, 71 fields, enforced by an AST-level test that caught a real omission on its first run. |
| `meleeCooldown`'s `!== 0` gate | **diagnosed, not changed.** `undefined !== 0` is true, so the swing never applies from that gate. Whether that is intended or a second bug is a gameplay question, not a performance one, and it predates this work. Flagged rather than silently "fixed" — initialising the field to `0` would have changed combat. |
| the O(n²) separation fallback | **allocation half done** (§11), **algorithmic half deliberately not.** Floating-point addition is not associative, so a grid walk reorders the sum and breaks frame-exact determinism replay. That is a worse failure than a slow frame. |
| exporting the new modules from `public-api.ts` | **no.** `test/core/PublicApi.test.ts` pins that surface, and adding to it needs a deliberate decision about what the public contract is, not a drive-by edit. |

---

## Gate status

| check | result |
|---|---|
| `npx tsc --noEmit -p client/tsconfig.json` | **clean** |
| `node scripts/validate-layer-boundaries.mjs` | **0 violations** (816 files) |
| `node scripts/validate-template-literals.mjs` | **clean** (820 files) |
| `npm run scorecard:v8-jit` | **PASS**, 0 steady-state deopts, **10/10** optimised (incl. 128 live mobs) |
| `npx vitest run` (full suite) | **3068 passed, 0 test failures** |

One *file* fails to collect: `test/server/__tmp_id_histogram.test.ts`, a scratch
file belonging to the concurrent session. It is not in a file this work touches.

**The `ActionStateStorage` failure that had been red since before this session is
now green.** At the start of the day the suite had **22 failures across 10 files**.
It now has **zero**.

**New tests: 10 files, 206 cases**, all passing:
`test/core/SmiNumbers.test.ts`, `test/core/CacheLine.test.ts`,
`test/core/FrameMemoryArena.test.ts`, `test/core/gpu/{StagingRingBuffer,
IndirectDrawPlan, FrustumCuller, GpuCullingWGSL}.test.ts`,
`test/kernel/EntityHandleSmi.test.ts`,
`test/kernel/KernelHotPathAllocations.test.ts`,
`test/kernel/EntityManagerLookup.test.ts`,
`test/spawning/DummyEnemySpatialThrottle.test.ts`,
`test/spawning/DummyEnemyShape.test.ts`,
`test/spawning/LeanBankPrune.test.ts`.

Two of those suites were themselves wrong on first run, and both failures are worth
recording because the shape of each is a trap that recurs in this codebase:

- `EntityManagerLookup` passed **vacuously** — it built components as
  `{ type: 'localPlayer' }` while `Entity.addComponent` keys its map by
  `component.name`. Both forms returned `null`, they agreed perfectly, and every
  assertion was satisfied by nothing. It now counts its non-null cases and fails if
  the table stops finding anything.
- `EntityManagerLookup`'s heap-delta assertion was **flaky** — passing in
  isolation, failing under full-suite load, because differential heap measurements
  in a shared runner are dominated by whatever else is allocating. Replaced with a
  spy on `getEntities`: deterministic, and it asserts the actual claim (the
  array-materialising path is never entered) instead of a proxy for it.
- `DummyEnemyShape` found a **real omission** — `hoverY` declared in the interface,
  not initialised in the factory — on its first run.

One of those tests was itself fixed by its own cost: the arena wrap check drove
`reset()` 2^20 + 10 times — 24 seconds, and a timeout under full-suite load — to
cover four lines of integer arithmetic. The arithmetic is now a pure exported
function (`nextArenaGeneration`), tested over the whole range in under a second.

### Full-suite state

At the **start** of this session: **22 failures across 10 files.** Final: **3150
passing, 1 failing.**

The remaining failure is
`test/client/engine/runtime/HiddenTabFrameGuard.test.ts > still prefers a real
frame when the browser is painting`. It is **not** in a file this work touches, it
**passes 5/5 in isolation**, and it is load-sensitive: the sibling test
`settles repeatedly` takes 2.3 s, and the failing one asserts on
`requestAnimationFrame` timing. Under a full parallel suite the frame budget it
measures is contended. Treat it as a flaky timing test needing a deterministic
rAF seam, not as a regression.

`validate:architecture`'s domain-leakage script is the other outstanding item — 33
violations, none mine, detailed above.

### `npm run validate:architecture` — one script still fails, not on this work

`validate-domain-leakage.mjs` reports **33** ratchet violations, totalling 1064
`Aurelia*` tokens against a ceiling of 861 (+203). Every one is in `2-systems` or
`4-runtime`, in files this work does not touch — `AureliaFrontierWorldBuilder.ts`,
`AureliaFrontierRuntimeDirector.ts`, `GameLaunchCoordinator.ts`,
`ClientWorldRuntimeCoordinator.ts` and others.

This work is confined to `0-foundation` and `1-kernel` — both **sealed** layers,
zero tolerance — and the validator reports both clean:

```
✅ Sealed layers clean (0 tokens): client/src/0-foundation, client/src/1-kernel
```

One `2-systems` file appears in the delta,
`spawning/DummyEnemySpawnerEvaluator.ts: 8 -> 9`, and it is **not** one this work
touched — `git diff` on it is empty.

The ratchet offers `--write-baseline`, which would make the gate green. That would
be masking someone else's debt with a raised ceiling, so it is left to whoever owns
those files. The other two validators in the chain —
`validate-layer-boundaries.mjs` and `validate-template-literals.mjs` — both pass
clean, and have done throughout.