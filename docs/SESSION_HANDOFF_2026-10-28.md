# Session handover — 2026-10-28 (evening)

Scope: the reference-engine scrutiny pass, its first concrete win (terrain
chunking), and the budget re-arm that the win forced. Every number below was
produced in this session by a named command. Read
`REFERENCE_ENGINE_SCRUTINY.md` first for the map; this file is the delta.

---

## 1. What landed

### 1.1 The gameplay terrain is chunked, not one mesh

`client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`:
`PlaneGeometry(10000, 10000, 512, 512)` → **16 × 16 chunks of 625 m**, sliced from
one global height/colour lattice.

Design decisions that matter if you touch it:

- **`TERRAIN_CHUNKS` must divide `TERRAIN_SEGMENTS` exactly.** It does (512/16),
  so no lattice vertex moves. Change either and every silhouette and every
  collision-adjacent reading shifts.
- **One global lattice, sliced — never per-chunk sampling.** A per-chunk sample
  would make seam-freeness a property of the colour function being evaluated
  identically twice. Slicing makes a seam impossible: neighbours read the same
  `Float32Array` cells.
- **UVs are global 0..1 across the whole 10 km**, not per chunk. A per-chunk
  mapping re-tiles the 96×96 ground texture once per block, and every chunk edge
  becomes a texture seam.
- **`flatShading: true` is load-bearing now**, not cosmetic: per-chunk boundary
  normals are averaged from half the neighbours, and flat shading means they are
  never read.
- `worldHalf` / `worldSize` are hoisted consts. Three reasons, and the third is
  the one that bit: the block used them nine times; a mistyped half-width in one
  of twelve places is a silently shifted grid; and `validate:leakage` counts
  every `AURELIA_*` reference against a per-file ratchet (the hoist took the file
  from 119 → 118 tokens instead of +10).

### 1.2 Measured, and mutation-checked

`npx vitest run --config test/vitest.config.ts test/client/engine/world/FrontierTerrainChunking.test.ts`
— 7 cases, all green. The measurement, printed by the suite:

| vantage | chunks submitted | terrain triangles | share of 524,288 |
|---|---|---|---|
| spawn meadow | 68 | 139,264 | 26.6 % |
| Verdant Deep | 58 | 118,784 | 22.7 % |
| Castle Gate | 70 | 143,360 | 27.3 % |

A single mesh submitted 100 % from every angle. Assertions armed at 40 % and 110
chunks.

**Mutation run, for real:** `TERRAIN_CHUNKS = 1` (the old world in every respect
that matters — one mesh, one world-sized sphere, 100 % submitted) fails **5 of
7**: inventory `1 ≠ 256`, the seam case's anti-vacuity control (`0 shared
boundary vertices`, so it refuses to pass), the UV case (`chunk 15,15 is
missing`), the sphere case (`largest chunk sphere is 7076 m`), and the cull case
(`spawn meadow still submits 100.0 %`). The test docblock says which three cases
that run does NOT cover and that they are reasoning, not a recorded run.

### 1.3 Render budgets re-armed

`client/src/1-kernel/core/PerformanceBudgets.ts`. The gate fired correctly — the
band in `RenderBudgetMeasurement.test.ts` refused a 700,000 triangle ceiling
against a 238,784 measurement.

| budget | was | now | armed at |
|---|---|---|---|
| `maxDrawCalls` | 3,150 | **2,700** | 1,093 + 1,408 mob pack + 199 |
| `maxTriangles` | 700,000 | **390,000** | 238,784 + 133,638 + 17,578 |
| `maxShadowCasters` | 1,100 | **400** | 256 + 144 |
| `maxMaterials` | 140 | 140 | 110 + 30 |

Two docblock corrections came out of this, both of which were the file lying
about itself:

- It called two metrics FRAME and two SCENE. All four are measured **after the
  cull**; three are per-frame costs and `materials` is a scene-shaped count.
- `RenderBudgetSample.shadowCasters` claimed SCENE ("the objects the world
  holds") while the measurement counts survivors. The world holds **8,371**
  casters; **256** survive the Castle Gate frustum. The survivor count is what a
  frame pays, so the docblock now says so — and says that the number is a ratchet
  on **batch size** as much as on composition, because a bigger batch has a
  bigger bounding sphere and is rejected less often.

---

## 2. Findings that are NOT mine to fix

### 2.1 The frontier world build is not deterministic across runs

Four builds of the same world, same tree:

```
Castle Gate draw calls : 1,086 / 1,089 / 1,091 / 1,093
Castle Gate triangles  : 238,700 … 238,784
objects in the world   : 9,925 / 9,928 / 9,930 / 9,932
```

~7 objects out of ~9,930, i.e. 0.07 %, varying run to run. That is enough to move
a collider checksum, and it is the likely reason the old budget docblock already
carried a note about two runs disagreeing. **Find the unseeded source** in the
builder or the instanced-prop scatter. Recorded in the budget docblock where a
reader of the numbers will meet it.

### 2.2 Five pre-existing failures, three owners

Verified NOT caused by this session's changes; neither touched file is mine.

| Failure | Evidence | Owner |
|---|---|---|
| `FrontierBuilderGeometryGuard`: `hashes to the same value` (`dcd95c00` vs `007f53f9`) and `places every structure` (`missing: [83]`) | builder builds 426 boxes and the table lists 426; checksum is a function of `addCollider` calls and terrain heights, neither of which this wave touched | whoever is editing `packages/shared-contracts/src/gameplay/constants.ts` (300 lines dirty) and/or the terrain relocation |
| `AureliaFrontierTerrain.test.ts` → `keeps a settlement pad level`: `citadel pad drifted at (0,0)`, 0.3 vs 0 | `AureliaFrontierTerrain.ts` is **modified in the working tree** (365/323 lines, terrain math being relocated to shared-contracts) | same agent |
| `type-check`: `RuntimeMixerPlugin.ts(5)` — `IStatePersistenceService` has no exported member | absent from the dirty `packages/shared-contracts/src/sdk/services.ts`; the file itself is unmodified | the shared-contracts edit |
| `type-check`: `AvatarBuilder.ts(704)` — `Cannot find name 'eyeMaterial'` | the working-tree diff **deletes** the `eyeMaterial` declaration and leaves the `mouth` mesh using it | whoever is mid-edit in `AvatarBuilder.ts` |

Do not "fix" these from this handover. Re-run them once those files settle; the
only one that might survive their changes is 2.1.

---

## 3. Two corrections to the scrutiny document, both mine

Recorded here because the pattern is more valuable than the fix.

### 3.1 "No audio voice budget" was false

The document said, of audio: *"the gap, verified by absence: no `maxVoices`, no
voice budget, no voice stealing, no priority class"* — on the strength of a grep
for those four names. Every claim was wrong. `AudioEngine.ts` has `VOICE_POLICY`
(per-category one-shot budgets and priorities), `GLOBAL_VOICE_LIMIT = 32`,
`_reserveVoice()` called from **all three** play paths before any node is
allocated, `getVoiceStats()` with `active`/`peakActive`/`dropped`/`stolen`/
`byCategory`, and **12 passing cases** in `test/gameplay/AudioVoiceBudget.test.ts`.

The mechanism was there; the name was not. **An absence claim is only as strong
as the names the searcher guessed.** Every remaining "verified absent" in the
document now has to state which question it asked.

The real audio gap is observability: `getVoiceStats()` has **no reader outside
its own test**, so a mix saturating its budget looks identical to a comfortable
one. Backlog L3 is now that, not a mixer.

### 3.2 "The harness drives the flythrough stages only" was false

`scripts/gameplay-scorecard.mjs` (`npm run scorecard:gameplay`) boots the real
client, drives `?autostart=freeplay`, clicks the canvas for a real gesture, and
records the lifecycle to PLAY_ACTIVE plus update/render ms and
`WEBGL_debug_renderer_info`. The gameplay probe exists.

---

## 4. The finding worth the session: the draw-call instrument is bound to null

This is the 2026-10-05 shape ("constructed is not wired"), found by grepping for
the thing rather than its name.

| Fact | Where |
|---|---|
| `EngineDiagnostics` exists and reports `drawCalls: renderer.info.render.calls` | `1-kernel/core/EngineDiagnostics.ts:68` |
| The **live** bootstrap passes `engineDiagnostics: null`, and that file mentions the field exactly once | `EngineBootstrapCore.ts:632` |
| `EngineRuntimeApi` only assigns the handle from that context, so `Engine.getEngineDiagnostics()` is `null` in a real session | `EngineRuntimeApi.ts:335`, `:1388` |
| The only construction is `new EngineDiagnostics(...)` on the `Engine.init()` path, which has no call site (three files say so; `new GameEngine()` appears only in doc comments) | `EngineBootstrapper.ts:787` |
| Its two readers therefore read `null` | `DebugUI.ts:29`, `registerDeveloperConsoleCommands.ts:698` |

**And binding it is not enough.** `update()` reads `renderer.info.render.calls`
directly; three.js resets `info` at the start of *every* `render()`, and this
pipeline issues several passes plus a composite per frame. The honest value after
the last pass is the composite's `calls` — a `1` that looks like a measurement,
which is worse than `null`. The frame total needs the accumulate-then-restore
helper that already exists for the flythrough
(`FlythroughCameraRuntime.ts:228-261`), and that is runtime-layer, so the
kernel-side diagnostics must be **handed** the total rather than reading `info`.

That is instrument I2 from `REFERENCE_ENGINE_SCRUTINY.md` §3, and it is a wiring
job plus a measurement contract, not a new subsystem.

---

## 5. Next moves, in order

1. **Bind `engineDiagnostics` in the live bootstrap and feed it a frame total**
   (§4). Until this exists, every submission verdict in the scrutiny document is
   a vitest measurement of a world nobody is rendering.
2. **Add `renderer.info` (accumulated across passes) to the gameplay scorecard
   artefact**, so one run on real hardware produces frame split + draw calls +
   triangles + renderer name.
3. **Re-run the five failures in §2.2** once the shared-contracts and
   `AvatarBuilder` edits land, and find the unseeded source in §2.1.
4. Backlog order in `REFERENCE_ENGINE_SCRUTINY.md` §4: L1 instrument, L2
   animation content, L3 voice-stat observability, L4 mob-rig batching
   (1,408 of a full match's ~2.5 k draw calls are 64 mobs × 22 meshes).

## 6. Verification commands used

```
npx vitest run --config test/vitest.config.ts test/client/engine/world/FrontierTerrainChunking.test.ts
npx vitest run --config test/vitest.config.ts test/client/render/RenderBudgetMeasurement.test.ts
npx vitest run --config test/vitest.config.ts test/gameplay/AudioVoiceBudget.test.ts test/client/engine/gameplay/systems/AudioSystem.test.ts
npm run validate:architecture   # layers 0, leakage ratchet respected, doctrine OK, zero-alloc OK
npm run validate:authority
```

`npm run type-check` currently fails on §2.2's two foreign errors only.
