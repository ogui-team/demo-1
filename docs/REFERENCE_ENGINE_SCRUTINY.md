# Reference-engine scrutiny — Aurelia vs the AAA class

**Created:** 2026-10-28
**Status:** plan + first pass. Phase 0 (axes and evidence) done; Phases 1–4 pending.
**Supersedes:** nothing. It is the *comparative* layer on top of
`docs/SCALE_AUDIT_30_POINTS.md` (which is a capability audit, not a comparison).
**Rule of the document:** no axis without a command. A row whose measurement
cell has no reproducible command is marked `UNMEASURED`, and `UNMEASURED` is the
work queue, not a verdict.

---

## 0. The thing that makes this useful instead of demoralising

We are not going to "catch up to GTA VI", and any plan that phrases the goal
that way is a plan to lose. Three different kinds of gap are hiding behind that
sentence, and only one of them is engineering:

| Kind | What it is | Example in this repo | Can a session close it? |
|---|---|---|---|
| **A — technique gap** | A mechanism the reference has and we do not, or have unwired | no occlusion culling; terrain streaming not on the gameplay path; mob rigs drawn as 22 meshes each | **Yes.** Days to weeks. |
| **B — content gap** | Same mechanism, no content fed into it | `AnimationSystem` is built, correct, and almost nothing carries a clip because there are no model files | **No.** Needs authoring hours, not code. |
| **C — not a gap** | The reference is solving a problem at a scale we do not have | VAT instancing for thousands of animated characters, when gameplay holds ~557 k triangles and 340 server mobs | **Don't.** Adopting it is how the 1.1 fps showcase stage happened. |

The single most expensive mistake available here is spending a sprint on a
**C** because it is the thing the reference is famous for. `AGENTS.md` §3 already
has the doctrine for this ("no technique is judged by its own prerequisite"),
and `docs/UNWIRED_PRIMITIVES.md` is the existing list of four C-shaped modules
we built and correctly refused to wire.

**What the references are actually for:** each one is a named, public answer to
a named problem. We take the *problem* and the *technique name*, then measure
our own number. We never take their number, because we cannot measure it.

---

## 1. Method — five phases, each with an artefact

| Phase | Question | Artefact | Exit condition |
|---|---|---|---|
| **0. Axes** | What are we even comparing? | this file, §2 | every axis has reference + our evidence + a command |
| **1. Instruments** | Can we measure our half? | §3 | each of the three instruments writes an artefact to `.artifacts/` |
| **2. Measure** | Where are we, on hardware? | scorecard filled | zero `UNMEASURED` cells on the A-gap axes |
| **3. Rank** | What is worth fixing? | §4 | rank is by *player-visible ÷ session-cost*, with numbers |
| **4. Fix one** | Prove the loop works | a PR + a regression test | the axis's number moved and a test pins it |

Phase 1 exists because **every performance number currently on record came from
a software rasteriser**. `docs/BASELINE_FLYTHROUGH_TRIANGLES.md` says it in its
own words: "Microsoft Basic Render Driver", "SwiftShader", "must never be
compared against a frame time from a machine with a GPU". Until that is fixed,
every performance verdict below is a hypothesis wearing a table's clothes.

---

## 2. Scorecard

Verdict vocabulary — fixed, so it cannot drift into vibes:

- `AHEAD` — we do something the reference class generally does, and we do it well.
- `PAR` — comparable, at our scale.
- `BEHIND` — an A-gap: mechanism missing or unwired.
- `CONTENT` — a B-gap: mechanism present, nothing feeding it.
- `UNMEASURED` — no reproducible command yet. **This is the work queue.**
- `N/A` — a C-gap. Named so nobody re-proposes it.

### 2.1 World streaming and partition — `BEHIND` (streaming) / `PAR` (partition)

**Reference problem.** GTA-class worlds are loaded by spatial partition with a
per-object LOD chain, because a 10 km world cannot be one mesh. GTA V shipped a
multi-level LOD system with low-poly imposters; the class-public name for the
mechanism is world partition + per-object LOD + streaming budget.

**Our state.** The *good* half is genuinely strong and already measured:
`TerrainChunkPool` / `TerrainChunkStore` / `TerrainChunkScheduler` /
`TerrainChunkRenderer` / `TerrainResidencyPolicy`, with LOD rings at 512 m /
2048 m / 6144 m, eviction hysteresis, swap-remove storage and a capacity ceiling.
That is a better chunk lifecycle than most shipped indie engines have.

**What changed on 2026-10-28: the gameplay terrain is no longer one mesh.** The
single `PlaneGeometry(10000, 10000, 512, 512)` became 16 × 16 chunks of 625 m,
sliced from ONE global height/colour lattice. The picture is unchanged on
purpose: the lattice does not move, the UVs stay global 0..1 across the whole
world (a per-chunk 0..1 would re-tile the ground texture once per block and turn
every chunk edge into a texture seam), and `flatShading` is what makes the
per-chunk boundary normals unreadable — so a seam is impossible *by construction*
rather than by two independent samples agreeing.

**Measured, not asserted.** Three vantages a player stands at, a real 60° player
wedge at eye height, and the chunk bounding spheres the cull pass actually tests:

| vantage | chunks submitted | terrain triangles | share of 524,288 |
|---|---|---|---|
| spawn meadow | 68 | 139,264 | 26.6 % |
| Verdant Deep | 58 | 118,784 | 22.7 % |
| Castle Gate | 70 | 143,360 | 27.3 % |

A 3.7–4.4× cut against the 100 % the single mesh paid from every angle, for 255
more meshes registered and at most 70 submitted. The chunk count is itself
ratcheted (`< 110` in the test), because chunking trades a culling win for a
batching loss and the batching loss is real past a certain size: at 16 chunks per
axis the economics work, at 64 they would not.

**Command.** `npx vitest run --config test/vitest.config.ts
test/client/engine/world/FrontierTerrainChunking.test.ts` — 7 cases: the chunk
inventory adds up to exactly 524,288 triangles, every vertex lands on the old
19.53 m lattice at the analytic height, EXACT seam equality across > 10,000
shared boundary vertices, global UVs, one shared material with `flatShading`,
chunk-sized bounding spheres, and the measurement above.

**What is still missing — and it is the hard half.** Chunks give the frustum
something to reject; they do not give the world a LOD chain or a residency
budget. Every chunk is full resolution, all 256 are resident from boot, and the
bake still costs the same **~999 ms of the 1.4 s build** because it is the same
lattice. `StreamedTerrain` — the pool/scheduler/renderer with the 512 m / 2048 m /
6144 m LOD rings — is *still* constructed in exactly one place,
`FlythroughCameraSystem.ts:1017`, on the cinematic demo's private path.

**Honest scoping.** The partition half of this gap is now closed and measured;
the streaming half is not, and it is the biggest remaining structural A-gap. It
does now have a landing site: the chunks are the units a residency policy would
own, and collision plus walkability already run off the analytic height function
rather than the mesh, which is what lets a chunk be swapped without touching
physics. That is a milestone, not a session.

### 2.2 Occlusion and visibility — `BEHIND`

**Reference problem.** A city worth of geometry, most of it behind something.
GTA/BF class answer: hardware occlusion queries or HZB + portals/BVH, layered
on top of frustum culling.

**Our state.** `CullingSystem` runs three predicates (distance, frustum sphere,
`forceHidden`) at **10 Hz**, over pre-computed spheres, non-allocating. Shadow
rejection is per-light via the real three.js frustum (this was the 2026-10-05
regression: clearing `frustumCulled` disabled per-light shadow culling too).

**The gap.** No HZB, no portals, no BVH — no *geometry* occlusion at all.

There is a second, different thing that looks like it and is not: entity
dissolve. `EntityRenderer.applyDitherOcclusionHook` installs a dither `discard`,
`feel/DitherOcclusion` holds the curve, and `DriverOcclusionPass.ts` is the
driver that decides which entity to fade and when (by distance, deliberately not
by line-of-sight — its header explains why reusing the gameplay DDA march for
rendering would make a mob behind a tree it can see through invisible).

That third of the design was wired, opt-in via `?occlusion=1`, and then **the
render-loop merge deleted the `onUpdate` block holding its only tick**.
`EngineBootstrapCore.ts:455-477` records the removal as deliberate: hook
installed with no driver means every material carries a `discard` branch and a
uniform nothing writes — pure cost, zero effect. So today the driver file exists
and nothing ticks it.

That is worth naming for what it is: not a missing feature, but a **later pass
removing the only call site of a finished builder** — the exact shape
`AGENTS.md` §3 opens with. Whether to restore it is a question for the
instrument, not for sentiment: it is a cheap entity-level fade, not occlusion
culling, and it is not on the critical path to anything in §4.

**Command.** `.artifacts/` draw-call reading per vantage, inside the loop.

**Honest scoping.** At 1,093 static worst-case draw calls against a 2,700 budget
(2,501 of which is the static world plus a full 64-mob pack), an occlusion system
may buy nothing. Do not build it before instrument I1 says the frame is
submission-bound.

### 2.3 Submission cost and instancing — `PAR`

**Reference problem.** Thousands of props, one draw call each is instant death.

**Our state.** Measured, and armed: worst vantage (Castle Gate) **1,093 draw
calls / 238 k triangles / 256 shadow casters / 110 materials** against budgets of
2,700 / 390 k / 400 / 140. Instanced props are batched per (geometry × material ×
region) and — after the 2026-10-10 fix — chunked at **256 m** rather than
sector-sized, which took shadow submission from 2,501 instances to 76 and
main-pass from 30,485 to 5,369. The world now holds **7,773 `InstancedMesh`
batches and 8,371 shadow casters**; the cull pass is what keeps 256 of them
visible at the castle, so the caster ceiling in `PerformanceBudgets.ts` is a
ratchet on BATCH SIZE as much as on scene composition. It is annotated as such,
because the next person to move `PROP_CHUNK_SIZE` will move that number.

**Verdict rationale.** ~1.1 k draw calls for a 10 km static world is a number that
would not embarrass a shipped mid-size title. **But the static world is not the
frame.** A full pack adds 1,408 draw calls — 22 meshes per mob — for a frame of
roughly **2.5 k**, and *that* is the submission problem this axis now has. It is a
batching problem, not a culling one: 64 mobs drawn as 64 batched rigs instead of
1,408 meshes would put the whole match back under a thousand. This axis is
therefore *closed on props and open on characters*, which is why L2 (animation
content) and mob-rig batching are the two levers that share a milestone.

### 2.4 Frame budget discipline — `AHEAD` (on discipline), `UNMEASURED` (on hardware)

**Reference problem.** 16.6 ms, on console, every frame, no excuses.

**Our state.** `PerformanceBudgets.ts` holds four render ceilings that **throw**
(`assertRenderBudgets`), armed at a real measurement with the arithmetic written
out in the docblock, plus a self-check that a budget table cannot be
un-enforceable, plus a test that re-derives the numbers from the real world.
There is an adaptive-resolution loop with a deadband, a median window, a settle
window and a warm-up — each of which is proven by a test that fails when the
part is removed — and a deliberate refusal to auto-downgrade a player-facing
setting.

Most engines at this scale have a number in a spreadsheet. This has a gate that
fails a build. **AHEAD.**

**Re-armed 2026-10-28**, because the gate did its job and fired: terrain
chunking cut the worst-vantage triangle measurement from 566,362 to 238,784, and
the band in `RenderBudgetMeasurement.test.ts` correctly refused a 700,000 ceiling
against it. The four ceilings are now 2,700 draw calls / 390,000 triangles / 400
shadow casters / 140 materials, each with its arithmetic in the docblock and two
of the deltas attributed to another agent's in-flight prop batching rather than
to this wave — a budget comment that claims credit for a drop it did not cause is
the next reader's wrong starting point.

**The caveat is the whole point of Phase 1:** the only live frame reading on
record is **51.7 ms = 23.4 update + 28.3 render, 13.6 fps, on a software
rasteriser**. That number is about the machine, not the code, and every
optimisation ranked against it is noise.

**Command.** `npm run scorecard:fps`, `npm run perf:showcase`, and (missing,
see §3) a gameplay-session probe.

### 2.5 Netcode: authority, prediction, reconciliation, lag compensation — `PAR`→`AHEAD`

**Reference problem.** Battlefield-class: the client must feel instant and the
server must never be wrong, at 60 Hz with rewind.

**Our state.** Server-authoritative with client prediction
(`NetworkMovementPrediction`), a reconciliation runtime
(`NetworkSyncReconciliation` / `NetworkSyncRuntime`), visual drift compensation,
`collisionAuthoritySystem` with `deterministic | server_only` modes, and — the
part most projects never build — **server-side history ring buffers**
(`entityHistoryFrames`, `collisionHistoryFrames`) that validate a hit against
the frame the client actually saw.

**Measured.** Per-client bandwidth on `aurelia_frontier` with 340 mobs, 60 Hz
tick, 20 Hz input: **~50 KB/s baseline → 21.0 KB/s** with entity-delta + binary
snapshot (12.5 KB/s on the WORLD_DELTA channel alone), 99.6 % of frames binary.
Both flags default **off**, with the measurement recorded in the audit.

**Verdict.** Structurally this is the strongest thing in the repository, and it
is the axis where the comparison to a shipped shooter is least embarrassing.

### 2.6 Interest management — `PAR`

**Reference problem.** 64 players cannot each receive the whole world.

**Our state.** Entity relevance is a 72 m sphere (`SNAPSHOT_RELEVANCE_RADIUS`),
linear over entities × players. The mob pack — which used to be broadcast to
everyone — now goes through `PerPlayerPackSnapshotRouter`: per-recipient
`PackSnapshotSender`, per-recipient health baseline, radius clamped to the
client's 120 m draw distance so the filter cannot remove a mob the client could
draw, and a uniform grid so the *query* is constant-cost in mob count.

**The residual gap**, stated in the router's own header and not hidden: the
binning and the snapshot build are still O(mobs) per send, and one sender per
player means memory, not CPU, is the ceiling at high player counts.

**Note on the audit.** `SCALE_AUDIT_30_POINTS.md` point 7 still reads as open in
its 2026-10-03 section. It was closed. That is the decay problem in §6.

### 2.7 Animation and combat feel — `CONTENT`

**Reference problem.** Elden Ring-class: every attack is a committed animation
with readable timing, and the hitbox is a consequence of the pose.

**Our state.** Better than the 2026-10-03 audit claims, which is worth saying
plainly: `AnimationSystem` is real. One `THREE.AnimationMixer` per entity, a
clip per state, cross-fade on state change, **advanced by the simulation clock
rather than the wall clock** (so two clients on the same tick show the same
frame and a paused simulation does not animate), footstep events fired on
marker crossings, and a state machine + clip registry + feature flag around it.

**The gap is B, not A.** The system's own header says it: "the procedural path
is the default … it is the path almost every entity takes today". There are no
model files and therefore almost no clips. The engine built the player for
animation and there is nothing to play.

**Command.** Count of entities carrying an `animation` component with a
non-empty clip source, in a live session. That number is the content backlog,
expressed as one integer.

### 2.8 Determinism, replay, save-state — `PAR`

**Reference problem.** BG3-class: a turn can be replayed, a save restores the
world exactly, and a co-op peer that desyncs can be proved wrong.

**Our state.** A determinism shim (time/random/timers), a BITE trace with a
dedicated reconciliation section (`TraceStrideLayout` offset 808), replay tests
in the hardening gate (`validate:replay`), a binary trace exporter with
hardcoded offsets, and a documented determinism matrix
(`docs/03_SYSTEMS/runtime-determinism-matrix.md`).

**Unverified:** whether a save/load round-trip restores full world state. The
2026-09-28 audit claimed saving destroys world state; that audit's bug section
was independently proven wrong three times, so this claim is `UNMEASURED` until
somebody runs it.

### 2.9 Content authoring and tools — `PAR` (engineering) / `CONTENT` (output)

**Reference problem.** AAA ships because hundreds of people can author
concurrently, and because the tool cannot silently corrupt their work.

**Our state.** In-browser editor with undo/redo as a runtime system, prefab
system with a single `toSpawnDef` mapping, terrain pen, whitebox tool, trigger
volumes, selection and transform gizmos, scene serialization, and — the part
that matters — an authority model for editor→play handoff
(`PlayerPossessionService`).

The tooling is good. The output is thin because there are no people. That is a
B-gap and no amount of engine work changes it.

### 2.10 Audio — `BEHIND` (content, observability)

**Reference problem.** BF/Elden Ring-class: a hundred simultaneous sounds with
priority, distance and ducking, and the mix never clips or drops the wrong one.

**Our state.** Genuinely good spatial work: per-channel
`source → gain → panner → categoryGain → master`, HRTF panning, inverse distance
model, per-category max distance, a reverb bus with dry/wet split per category,
and **deterministic pitch jitter** hashed from `(salt, entityId, sequence)` so
twenty skeletons on one tick do not phase-lock into a single flat hit.

**What the first draft of this section got wrong, and why it matters.** It said
*"the gap, verified by absence: no `maxVoices`, no voice budget, no voice
stealing, no priority class"*, on the strength of a grep for those four names.
Every one of those claims is false. `AudioEngine.ts` has `VOICE_POLICY`
(per-category one-shot budgets and a fixed priority per category), a
`GLOBAL_VOICE_LIMIT` of 32, `_reserveVoice()` called from all three play paths
*before* any node is allocated, `getVoiceStats()` reporting
`active`/`peakActive`/`dropped`/`stolen`/`byCategory`, and **12 passing cases** in
`test/gameplay/AudioVoiceBudget.test.ts`. The mechanism was there; the NAME was
not. **An absence claim is only as strong as the set of names the searcher
happened to guess**, and this document published one that a single
`Select-String "budget" AudioEngine.ts` would have refuted. Every other
"verified absent" in this table is suspect until it states which question it
asked and how it would have recognised the mechanism under a different name.

**The real remaining gap is observability, not the mixer.** `getVoiceStats()` has
**no reader outside its own test**. Nothing surfaces `dropped`, `stolen` or
`peakActive`, so a mix saturating its budget looks exactly like a mix that is
comfortable — the "a field whose docblock asserts a guarantee the code never
provides" shape, one step removed: the numbers are correct and nobody looks. The
render side already sets the pattern (`RenderBudgetDiagnostics` plus a hub
snapshot), and the cull system's `getDiagnostics()` feeds the admin overlay.

**Verdict.** `BEHIND` on authored content and on mix observability. **The voice
accounting itself is present, wired, tested, and is not a gap** — which makes it
the strongest audio claim in this document and the reason the rest of the audio
row should be re-read against the code rather than this prose.

### 2.11 Simulation scale — `PAR`

**Reference problem.** Hundreds of agents, each with steering, pathing and
combat, on one tick.

**Our state.** 340 mobs server-side in SoA (`FrontierPackRuntime`), a 2,048-actor
crowd SoA with a 33×33 linked-list spatial hash and zero per-frame allocation,
3-tier simulation LOD with cell-level sleep/wake, Dijkstra flow fields graduated
from A* on a repeat target, and flocking (cohesion + alignment) folded into the
pre-relaxation sum so the hard step clamp and the NaN impossibility still hold.

This is the axis where the engine behaves like a real one rather than a demo.

### 2.12 Persistent world / save-state — `UNMEASURED`

The mechanism question is "can the world be stopped and resumed exactly", and
there is a `WorldPersistence` test surface plus `lobby_1.json` restore filtering
for removed zones. Whether it round-trips *fully* is unmeasured. Out of scope
until Phase 2.

---

## 3. Phase 1 — the three instruments (do these first, in this order)

**I1 — a hardware frame reading.** Run the harness on a machine with a real GPU
and record `WEBGL_debug_renderer_info` in the artefact next to the number.
Without this, §2.1, §2.2 and §2.4 are all guesses.

```
npm run dev            # terminal 1
npm run scorecard:fps  # terminal 2 — artefact under .artifacts/
```

Acceptance: an artefact that names the renderer, the frame time split
(update/render), draw calls and triangles, and the vantage.

**I2 — a gameplay-session frame probe.** *This paragraph used to claim "the
existing harness drives the flythrough stages only". That was false*:
`scripts/gameplay-scorecard.mjs` (`npm run scorecard:gameplay`) boots the real
client, drives `?autostart=freeplay`, clicks the canvas for a real user gesture,
and records the boot lifecycle through to PLAY_ACTIVE, movement and camera look —
including update vs render ms per frame and `WEBGL_debug_renderer_info`. The
gameplay probe exists; what it does NOT record is submission. The facade already
exposes the timing half: `__Engine.getGameLoopStats()` (fps, frameMs, updateMs,
renderMs, dropped), `__Engine.getFrameCostBreakdown()` (a consumed window of
frame wall/cpu averages plus a per-system breakdown), `getEngineRenderer()`.

Acceptance: one artefact for a real `aurelia_frontier` session — frame split,
draw calls, triangles, geometries, textures, programs — with the renderer named.
**Do not read `renderer.info` from a console prompt**: it auto-resets per render
and the engine composites through a render target, so a console read lands on
the composite pass and reports `calls: 1`. Read it inside the loop.

**The instrument that already exists, and is bound to `null`.** This is the
first thing to fix and it is not a build, it is a wiring job — the 2026-10-05
shape, found again by grepping for the thing rather than for its name:

| Fact | Where |
|---|---|
| `EngineDiagnostics` exists, is kernel-layer, and reports `drawCalls: renderer.info.render.calls` | `1-kernel/core/EngineDiagnostics.ts:68` |
| The **live** bootstrap passes `engineDiagnostics: null` into the system context, and that file mentions the field exactly once | `4-runtime/runtime/foundation/EngineBootstrapCore.ts:632` |
| `EngineRuntimeApi` only ever assigns the module-level handle from that context, so `Engine.getEngineDiagnostics()` is `null` in a real session | `EngineRuntimeApi.ts:335`, `:1388` |
| The only construction site is `new EngineDiagnostics(...)` in `EngineBootstrapper.ts:787` — the `Engine.init()` path, which has no call site (three separate files in this tree say so) | `EngineBootstrapper.ts:787` |
| Its two readers are `DebugUI`'s "Rendering Diagnostics" group and the dev console's `systems` command, both of which therefore read `null` | `DebugUI.ts:29`, `registerDeveloperConsoleCommands.ts:698` |

So the engine's only per-frame draw-call number is produced by an object nobody
constructs, and the two things that would display it are pointing at `null`.
**And binding it is not sufficient**: `update()` reads `renderer.info.render.calls`
directly, which three.js resets at the start of *every* `render()` — with this
pipeline's several passes per frame plus a composite, the honest value after the
last pass is the composite's `calls`, not the frame's. The frame total needs the
accumulate-then-restore helper that already exists for the flythrough
(`FlythroughCameraRuntime.ts:228-261`, `renderer.info.autoReset = false` around the
frame) and that helper is runtime-layer, so the kernel-side diagnostics must be
*handed* the total rather than reading `info` itself.

That is why this is an instrument item and not a one-line fix: doing it wrong
produces a number that is worse than the current `null`, because a `1` looks like
a measurement.

**I3 — a two-zone bandwidth reading.** `scripts/measure-snapshot-bandwidth.mjs`
already measures one client. Extend it to two clients in **different districts**
so the per-player pack router is proven in bytes rather than in its own header.

Acceptance: bytes/s per client, with the distance between the two players and
the pack-AoI radius recorded, showing the router's saving.

---

## 4. Phase 3 — ranked backlog (provisional, until Phase 2 lands)

Ranked by *player-visible return ÷ session cost*. Re-rank after I1–I3.

| # | Lever | Kind | Cost | Why it ranks here |
|---|---|---|---|---|
| L1 | **Hardware frame reading (I1/I2)** | instrument | S | Every other rank depends on it; it is also cheap |
| L2 | **Animation content for ~6 archetypes** | B | M | The engine already plays clips correctly; six authored rigs change what the game *looks* like more than any shader |
| L3 | **Surface voice stats in the diagnostics overlay** | A | S | The budget exists and is tested; nothing reads `dropped`/`stolen`/`peakActive`, so a saturating mix is invisible |
| L4 | **Batch the mob rigs (22 meshes → 1 call per mob)** | A | M | A full match is ~2.5 k draw calls and 1,408 of them are mob meshes; this is also the prerequisite for drawing a *crowd* of the L2 rigs rather than a handful |
| L5 | **Terrain LOD rings + residency on the gameplay path** | A | L | The partition half landed 2026-10-28 (measured 22.7–27.3 % of the terrain submitted, down from 100 %); streaming is the remainder, and it now has chunks to own |
| L6 | **Grid-based AoI** | A | M | Only matters past a handful of concurrent players; the router already caps the damage |
| L7 | **Occlusion (HZB/queries)** | A | L | Only if I1 shows the frame is submission-bound. At ~2.5 k draw calls for a full match it might be — but mob-rig batching is cheaper and comes first |

Explicitly **not** ranked: skeletal crowd instancing, GPU-driven culling,
WebGPU, cinematic authoring. See §5.

---

## 5. The do-not-adopt list (C-gaps, with the reason recorded)

- **Vertex Animation Textures / skinned InstancedMesh.** The trigger condition
  in the audit is "when `FrontierPackPresenter` draws a prefab instead of a box",
  and that trigger has since fired — but the population is still 340 mobs with
  22-mesh models drawn at authored size. Instancing is a draw-call optimisation;
  the measured draw-call budget is not the constraint.
- **WebGPU renderer.** `three@0.152` has no `WebGPURenderer` (r167+). Four
  finished, tested GPU modules sit unwired in `docs/UNWIRED_PRIMITIVES.md` and
  the reason is one line: the renderer does not exist. Do not build the renderer
  to justify the modules.
- **The 24 km flythrough showcase as a performance baseline.** Its own document
  forbids it: it is a stress case with a single 2.75 M-triangle mesh, and it was
  measured on a software rasteriser.
- **Deferred decals / screen-space blood as an AoE system.** The technique
  exists and is correct (`BloodSplatField`); what is missing is a game system
  that paints ground zones. An API with no consumer is the pattern this repo
  already paid for once.
- **Auto-downgrading player-facing quality settings.** A built
  `QualityTierController.applyAdaptive()` was deleted rather than wired, on
  purpose. Do not restore it.

---

## 6. How this document ages

The failure mode of a comparison doc is that it becomes a museum: correct on the
day it was written, quoted for a year, and wrong for eleven months of that.
Three rules, borrowed from the repo's own doctrine:

1. **Every measurement cell names a command.** No command → `UNMEASURED`.
2. **A verdict is a date-stamped claim, not a property.** Change one and say
   which command changed it.
3. **Two rows in this first pass were already stale before it was written** —
   §2.6 (mob-pack AoI: closed, per `PerPlayerPackSnapshotRouter`) and §2.7
   (animation: `AnimationSystem` exists). Both were stale in the *pessimistic*
   direction, which is the more common one: an audit that lists a gap keeps the
   gap alive in readers' heads long after the code closed it. Re-verify against
   the tree, not against the previous document.
