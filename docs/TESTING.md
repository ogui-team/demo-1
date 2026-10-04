# Test & measurement: what actually checks what

A map of this repository's verification surface, written because three of its
entries were found to be check-shaped and check-nothing, and the only way to avoid
a fourth is to say plainly which is which.

## The rule used here

> A test that reports success without testing anything is **worse than no test**:
> it is read as "this has been covered". A gap is honest; a false signal is not.

## Green, and real

| Command | What it covers |
| --- | --- |
| `npm run type-check` | Every file under `client/src` and `server/src`, strict. The strongest single signal in the repository, because it cannot be fooled by a stub. |
| `npm test` | The vitest suite. Note that it runs `validate:hardening` first — see the next table. |
| `test/render/TerrainChunkStreaming.test.ts` | Runs both terrain self-test modules and turns each case into its own `it`. |
| `test/render/TerrainChunkRender.test.ts` | The interleaved layout, the index range per LOD, and the origin transform. |
| `test/render/TerrainChunkChurn.test.ts` | The **real** pool, store, policy and scheduler together, with the observer crossing sector boundaries. |

### Churn: the case the pool's own self-test cannot reach

`TerrainChunkPool.selftest.ts` acquires and releases slots on a fixed set of keys.
That proves the pool is correct. It cannot prove a streaming *system* is, because
the failures that matter only appear when the observer crosses a sector boundary
and the resident set has to follow it: the set stops following, slots leak while it
follows, or buffers get reallocated per chunk instead of reused.

`TerrainChunkChurn.test.ts` drives all four real modules together. The only stub
is the mesh factory — and that is not a workaround, it is the store's contract: it
never constructs a three.js object itself, so a stub is exactly what belongs there.

It pins, among others:

- the observer's own sector becomes resident, and the origin sector is **released**
  once the observer moves four sectors out
- a stationary observer reaches a steady state and then attaches **nothing** — the
  failure being the plan that keeps re-requesting what it already has, invisible
  frame to frame and ruinous over a session
- slots do not leak across a walk out and back
- buffers are **reused** across a walk, checked by object identity of the shared
  arrays, which is the only way the zero-allocation claim can be checked
- an undersized pool **sheds and counts** rather than throwing

### What it found on its first run: metres against sector indices

`TerrainResidencyPolicy.plan()` passed the observer's position in **metres** and
the candidate's **sector index** to the same distance helper, which subtracts
`CHUNK_RADIUS_METRES` and therefore requires metres on both sides. At the world
origin the two agree closely enough to look correct, so all 51 self-test cases near
spawn passed. Walk one sector and every candidate measured as ~16 km away, every
one fell outside the 6 km horizon, and **the resident set emptied completely**.

The visible symptom would have been a total blackout the moment a player left
spawn — in a subsystem whose entire purpose is not to do that. It survived because
the path had never been executed by anything, and because the one test that would
have caught it asserted against a self-contained dummy.

The fix converts the sector index to metres at both call sites. The regression is
pinned twice: the walk test above, and one that visits six addresses including
`(0,0)`, `(-3,7)` and `(40,-25)` — the shape of the bug, which passes at the origin
and fails everywhere else.

### The terrain self-tests became executable

`TerrainChunkPool.selftest.ts` and `TerrainResidencyPolicy.selftest.ts` were
written, correct, and **never executed by anything**: they are plain modules
exporting `run…SelfTest()`, and the client vitest environment does not collect
them. Each file said so in its own header.

That stopped mattering while the pipeline was unwired. It mattered the moment the
pipeline was assembled: the first integration run had a real bug in
`TerrainChunkRenderer` — a chunk's index range was always the finest tier's, so
coarse chunks read vertices out of the **next** chunk's shared buffer — that no
test in the repository could have found, because none of them imported the
renderer.

## Green, and about nothing

### `npm run test:stress` — **removed**

It slept for two seconds and printed a fabricated result:

```js
await new Promise((r) => setTimeout(r, duration));
const result = generateMockTestResult(key, Math.random() > 0.05);
…  "✅ GATE 0A PASS"  …
```

No browser, no frame, no measurement. `Math.random()` decided the outcome, and the
output claimed to be evidence about engine stability. It was wired to npm scripts
and phrased as a gate, so it looked like the strongest evidence available.

It has been replaced rather than patched, because there was nothing to patch — the
measurement code did not exist. The replacement prints an inventory of what is
genuinely runnable, names the browser-only gap, and **exits non-zero** so nothing
can chain a fabricated pass into a release. `--allow` exits 0 if you only wanted the
list.

### `validate:streaming`, `validate:scale` — **real files, self-defined subjects**

`test/client/runtime/StreamingStability.test.ts` and `ScaleValidation.test.ts` are
genuine vitest specs that genuinely pass. But each defines its own subject inside
the test file: `StreamingStability.test.ts` declares its own `StreamingSnapshot`
interface and its own `LifecycleLeakDetector` class, and its only engine import is
`import type` — erased at runtime, so **zero engine code runs**.

The pool's own header records what this cost:

> *They never import the engine, so they have been green since day one while never
> catching a single one of the eleven real bugs found on 2026-09-28.*

They are not lying about themselves — they are testing a leak-detection concept. But
they cannot find a leak in the engine's streaming, because they do not load the
engine's streaming.

**What they would need:** the same assertions pointed at `TerrainChunkPool`,
`TerrainChunkStore` and `TerrainChunkScheduler` — a real acquire/release churn
loop against the real pool, asserting that in-use slots, buffer identities and
record counts return to their starting values. The self-test module already does
the first of those; the churn across **sectors** is what is missing.

## The browser gap, now partly closed

Frame time, GPU time and draw calls only exist inside a page with a live WebGL
context. No Node process can measure any of them, which is why every attempt above
failed.

| Command | What it does |
| --- | --- |
| `npm run test:harness` | Playwright drives a real browser, presses F9, reads the GPU timer, writes a JSON report and two screenshots to `.artifacts/` |
| `npm run test:harness:headed` | The same, visible |
| `npm run perf:showcase` | 12 km, single-mesh stage |
| `npm run perf:streamed` | 24 km, chunked stage |
| `npm run perf:large` | 24 km with a 20 s sampling window |

It reads `window.__flythroughProbe`, published by
`client/src/4-runtime/runtime/flythrough/FlythroughProbe.ts`.

Two decisions worth stating:

- **It reports, it does not assert.** A performance gate needs a baseline from
  committed hardware, and this project's machines vary by an order of magnitude. A
  gate that fails on a slower laptop teaches people to ignore gates.
- **The probe cannot mutate anything.** It starts nothing, changes no field size
  and switches no stage — the harness presses F9 and W for exactly that reason. An
  instrument that can change what it measures will eventually be used to make the
  number look good.

Headless Chromium needs explicit flags for WebGL (`--use-gl=angle
--use-angle=swiftshader --enable-unsafe-swiftshader`), and **SwiftShader does not
expose the timer query**, so a headless run legitimately reports `gpu n/a`. That is
the hardware being honest, not the harness failing. Run `--headed` on a real GPU
for GPU numbers.

## The numbers that came out of this

| Scene | Tris | Draws | GPU | fps |
| --- | --- | --- | --- | --- |
| Main menu, empty | — | — | — | 31 |
| Fly-through, 214k | 214 000 | 10 | — | 31 |
| 12 km field | 1 210 000 | 12 | 29.46 ms | 27 |
| 24.6 km field | 4 000 000 | 10 | 38.94 ms | 22 |
| 24.6 km field, streamed | ~118 000 resident | ~41 sectors | — | — |

The first two rows are the important pair: an **empty scene and a 214 000-triangle
scene report the same 31 fps**. That is the signature of missing every second 60 Hz
vsync, which means the frame costs somewhere between 16.7 and 33.3 ms — and the
entire range between "100 fps is easy" and "100 fps is impossible" lives inside it.

The last row is the point of the streaming work: the resident set is bounded by the
load horizon, not by the world size.

## Still missing

- **No automated fps regression gate.** Deliberate, and explained above.
- **The real `validate:streaming` subject.** Pointed at the engine rather than at a
  concept. `TerrainChunkChurn.test.ts` is a first step — it drives the real
  modules — but it lives in `test/render` and is not wired into the
  `validate:streaming` script, so that script still validates a dummy.