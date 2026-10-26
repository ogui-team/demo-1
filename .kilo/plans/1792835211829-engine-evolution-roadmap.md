# Engine Evolution Roadmap — Tooling, Frame Pacing, Netcode, Command Bus

## Context

Browser 3D engine v0.3.2 (three.js r0.152, webpack 5 + ts-loader, TS strict, multiplayer server, shared-contracts). Already present and reusable: `SimulationKernel`, `BinarySnapshotCodec`, `SpatialHashGrid` (client + server), `UndoRedoSystem`, `ChunkSeedWorkerPool`, `AoiBroadcaster`, `PerformanceBudgets`, `RenderOriginShift`. Missing: a `CommandBus`, a headless sim runner, an engine manifest codegen, and a visual-hierarchy dump. The request is large; this plan sequences it by ROI and keeps each milestone independently shippable and testable.

Layer law is unchanged: new modules land in `1-kernel` (CommandBus, sim harness host) or `scripts/` (codegen), never widen lower-layer imports. Server owns authority; client reads snapshots.

## Ausklügel Refinements (Hidden Traps)

These five refinements are load-bearing; each is a concrete failure mode already seen in this repo (later pass undoing a builder, black-hole classifier, silent no-op). They must be in the plan, not in a footnote.

### Refinement A — Command transactionality (M1)

Gizmo drag and inspector scrub fire ~60 mousemove/s. Emitting a `SetTransformCommand` per event floods the undo stack (300 micro-steps, Ctrl+Z moves 0.001 mm) and the network bus.

CommandBus contract becomes:
- `execute(cmd)` — normal, undoable, replicable.
- `executeTransient(cmd)` — updates scene + entity preview only; **not** pushed to undo stack, **not** serialized to network.
- `commit(cmd)` — on mouseup/blur, pushes a single `[initialState → finalState]` undoable command.

Drag flow: `executeTransient` during move; `commit(new SetTransformCommand(id, startPos, finalPos))` on release. Network replication only on `commit`.

### Refinement B — Re-entrancy & scope on module scratchpads (M2)

A module-scope `const _v1 = new THREE.Vector3()` is shared across every function in the file; a helper that also uses `_v1` silently corrupts the caller's data. Doctrine rules:
- Math utilities must never allocate or use ambient scratches; they take an explicit destination: `getForwardVector(out: THREE.Vector3): THREE.Vector3`.
- Scratchpads are `private readonly _tempMoveTarget = new THREE.Vector3()` on the system instance, or distinctly named module consts (`_tempVelocity`), never generic `_v1` across function boundaries.
- Lint rule `validate-zero-allocation.mjs` also flags generic `_v1/_v2/_box` module consts and helper calls that receive no `out` param.

### Refinement C — Keyframe resync for delta compression (M3)

A dropped/out-of-order delta packet leaves the client without a base state, so packet N+1 diverges. `BinarySnapshotCodec` rule:
- Full snapshot (keyframe) on join, reconnect, and every K ticks (default K=60 = 1 s at 60 Hz).
- Intermediate ticks emit dirty-masked deltas relative to the last confirmed base.
- Client tracks `baseTick`; on gap or ack timeout, requests/awaits next keyframe before applying deltas.

### Refinement D — NullRenderer boundary (M5 & M6)

`npm run sim` without WebGL/DOM crashes the moment anything touches `EntityRenderer.syncEntity()` or `WebGLRenderer`. Introduce `NullRenderer implements EntityRendererPort` in `0-foundation` (new file `client/src/0-foundation/render/NullRenderer.ts` or `packages/shared-contracts` if port is shared). `sim-runner` composes `SimulationKernel` with `NullRenderer`; target 10,000 ticks/s in pure Node, no happy-dom, no WebGL shim. `dumpVisualHierarchy()` returns the scene-graph structure as data (bounding spheres, camera, sockets, layers) without rendering.

### Refinement E — Fixed-timestep accumulator for prediction (M9)

Variable `requestAnimationFrame` dt (16.6 / 18.2 / 15.9 ms) vs server fixed ticks (50 ms or 16.666 ms) produces false corrections (jitter sawtooth). Client prediction runs inside:
```
accumulator += renderDelta;
while (accumulator >= FIXED_DELTA) { simulatePredictedTick(FIXED_DELTA); accumulator -= FIXED_DELTA; }
```
Client and server ticks then have 1:1 mathematical parity. Reuse existing `MovementIntegrateSystem` fixed step.

## Answers to Open Questions

1. **CommandBus location:** `client/src/1-kernel/core/CommandBus.ts`. Pure interfaces (`Command`, `CommandContext`, `CommandId`) in `packages/shared-contracts/src/commands/` (new dir) so client + server validate/serialize without dragging Three.js into contracts. Confirmed.
2. **Manifest reads/writes:** static fields `static readonly reads = [...]`, `static readonly writes = [...]` on each system class. No decorators (webpack 5 + ts-loader drift risk). Codegen parses via `ts.createSourceFile()`.
3. **Sim harness script language:** support both `--script "..."` (ad-hoc) and `--file <path>` (regression suites, TS path aliases resolved).

## Updated Sequence

| Milestone | Deliverable | Key Safeguard |
|---|---|---|
| M0 | Measurement & Budgets | Baseline GC & memory capture |
| M1 | CommandBus (Editor & Gizmo) | `executeTransient` vs `commit` (Refinement A) |
| M2 | Zero-Alloc Math Rule | AST lint + out-param convention; re-entrancy guard (Refinement B) |
| M3 | Binary Delta Compression | Keyframe every K ticks (Refinement C) |
| M4 | engine:manifest Codegen | AST static-field scraper, 4 KB manifest |
| M5 | Headless Tick Sim Harness | NullRenderer composition, 10k ticks/s (Refinement D) |
| M6 | Visual State Dump | Read-only scene hierarchy serializer (Refinement D) |
| M7 | Spatial-Hash Culling | World-space invariant vs RenderOriginShift |
| M8 | MeshBuildWorkerPool | Transferable ArrayBuffers, zero-copy |
| M9 | Prediction & Reconciliation | Fixed-timestep accumulator (Refinement E) |

1. Bidirectional Command Bus for editor (fixes Gizmo/Inspector desync, free Undo/Redo, LLM scripting).
2. Zero-Allocation Math rule + lint (eliminate GC stutter).
3. Binary delta compression on the wire (ArrayBuffer dirty masks).
4. `engine:manifest` codegen (AST → `tmp/engine-manifest.json`).
5. Headless tick simulator harness (`npm run sim`).
6. Visual state ASCII/JSON dump (`world.dumpVisualHierarchy()`).
7. Spatial-hash culling + AoI hardening.
8. Web Workers for procedural mesh construction (extend existing pool).
9. Client-side prediction + reconciliation (largest; last).

## Milestone M0 — Foundations & measurement (no behavior change)

- Add `npm run sim` placeholder script and `tmp/` gitignore entry (tmp already used).
- Add `PerformanceBudgets` entries for cull-pass and sim-tick budgets (reuse existing file `client/src/1-kernel/core/PerformanceBudgets.ts`).
- Add baseline perf capture via existing `scripts/capture-baseline.mjs`.
- Validation: `npm run type-check`, `npm run validate:architecture`.

## Milestone M1 — Command Bus (highest ROI)

New module: `client/src/1-kernel/core/CommandBus.ts` (layer 1, below systems).

Contract (transactional, see Refinement A):
- `Command { execute(ctx); undo(ctx); serialize?() }`.
- `CommandBus.execute(cmd)` — normal, undoable, replicable.
- `CommandBus.executeTransient(cmd)` — preview only; no undo push, no network serialize.
- `CommandBus.commit(cmd)` — on mouseup/blur; single `[initial→final]` undoable command.
- Listeners: `onExecuted`, `onUndone` for `EntityRenderer.sync` and HUD.
- Undo/Redo stack backed by existing `UndoRedoSystem` (delegate, do not duplicate).

Migration (incremental, one editor system per PR):
- `SetTransformCommand`, `SpawnPrefabCommand`, `DeleteEntityCommand`, `SetPropertyCommand`.
- Gizmo drag and Inspector inputs both emit `SetTransformCommand` instead of mutating transforms; renderer syncs from entity manager.
- LLM scripting entry point: `window.engineCommands` (dev only) dispatching through the bus.

Guards (new tests):
- `test/client/kernel/CommandBus.test.ts`: execute/undo/redo round-trip, listener notification, serialization.
- `test/client/editor/CommandBusGizmoInspector.test.ts`: gizmo and inspector produce identical scene-graph result.

Validation: `npm run validate:authority` (commands are intents; server still authoritative for gameplay state — editor-only scope).

## Milestone M2 — Zero-Allocation Math Rule

- Doctrine: no `new THREE.Vector3/Sphere/Box3/Matrix4` inside `update/tick/render` of `*System.ts`; math utils take explicit `out` param (Refinement B); scratchpads are instance `private readonly` or distinctly named.
- Lint script `scripts/validate-zero-allocation.mjs` (AST via TS compiler API): scans method bodies named `update|tick|render` in files matching `*System.ts`; reports violations; allowlist via `// zero-alloc-allow: <reason>`.
- Pre-allocated module scratchpads documented in `docs/ZERO_ALLOC.md` (new doc, allowed under docs/).
- Migrate hot systems first: `CullingSystem`, `InterpolationSystem`, `MovementIntegrateSystem`, `EntityRenderer` (per-frame paths).
- Guard: `test/runtime/ZeroAllocationLint.test.ts` feeds a reduced violating snippet and asserts failure; existing `validate-gate-2-zero-allocation.mjs` stays.

## Milestone M3 — Binary Delta Compression

- Extend `packages/shared-contracts/src/network/BinarySnapshotCodec.ts` with dirty-mask bitfield per entity (bit 0 position, bit 1 health, bit 2 anim, bit 3 transform); keyframe every K ticks (Refinement C).
- Server `AoiBroadcaster` emits delta packets (only changed fields) over the existing WebSocket binary frame; full snapshot on join/rebase.
- Client snapshot reader applies deltas; reconciliation path unchanged.
- Measure bandwidth with existing `scripts/measure-snapshot-bandwidth.mjs`; target ≥80% reduction on idle entities.
- Guard: round-trip test `test/server/BinaryDeltaCodec.test.ts` and `test/client/network/DeltaApply.test.ts`.

Note: WebTransport (QUIC datagrams) is deferred — WebSocket binary frames first; revisit when browser support is baseline. Head-of-line blocking mitigation via separate unreliable channel is out of scope for this wave.

## Milestone M4 — engine:manifest codegen

- Script `scripts/codegen-manifest.mjs` using TS compiler API:
  - Components: scan `*Component.ts` / component interfaces for fields; record path.
  - Systems: scan `*System.ts` for class metadata, layer from path, `reads`/`writes` from `SystemContract` declarations or `readsComponents`/`writesComponents` static fields (define convention).
  - Events: collect string-literal constants matching `*_EVENT` / event enums.
  - Ports: collect `*Port` interfaces.
- Output `tmp/engine-manifest.json` (~4 KB target; trim to counts + names).
- npm script `codegen:manifest`. Add to `validate:tooling`? No — codegen is build-time, run on demand; add `npm run codegen:manifest` only.
- Guard: `test/runtime/EngineManifest.test.ts` validates schema and that every listed system file exists.

## Milestone M5 — Headless Tick Simulator Harness

- CLI `scripts/sim-runner.mjs` (`npm run sim`) loads TS via ts-node/transpile, creates a headless world using `SimulationKernel` + `EntityManager` with `NullRenderer` (Refinement D); no Renderer/THREE/WebGL/DOM. Target 10,000 ticks/s.
- API surface (minimal): `world.spawn(prefab)`, `world.step(n)`, `world.mountPlayer(p, m)`, assertions via node assert.
- Script arg `--script "..."` eval'd in a sandboxed context with `world` injected; exits non-zero on assertion failure.
- Reuse existing happy-dom-free node runtime; stub `window` only if a dependency requires it (prefer kernel-only code paths).
- Guard: `test/runtime/SimRunner.test.ts` runs a 60-tick mount scenario and asserts position equality.

Constraint: only kernel-layer systems (no render). Document the boundary in `docs/SIM_HARNESS.md`.

## Milestone M6 — Visual State Dump

- Add `world.dumpVisualHierarchy()` (client runtime, render layer) returning JSON + ASCII tree: bounding spheres, active camera, attached sockets, layers, visibility. Read-only; works under NullRenderer as data (Refinement D).
- Scope: read-only traversal of scene graph; no mutation.
- Guard: `test/client/render/VisualHierarchyDump.test.ts` (happy-dom + three.js node) asserts socket attachment and camera presence.

## Milestone M7 — Spatial-hash culling + AoI

- Client `CullingSystem` buckets registered meshes by 16 m cell; frustum test only cells intersecting frustum; keep `space: 'world'|'render'` tagging (existing doctrine).
- Reuse `SpatialHashGrid` pattern; do not break render-space handling.
- Server AoI already grid-based; verify chunk size vs `PerformanceBudgets`; add relevancy test for out-of-bubble entities.
- Guard: `test/client/gameplay/CullingSystem.spatialHash.test.ts` with 500 props, assert intersection count.

## Milestone M8 — Web Workers for procedural meshes (extend pool)

- Extend `ChunkSeedWorkerPool` pattern to a `MeshBuildWorkerPool` for vertex buffer generation (tome/chunk/level geometry).
- Main thread receives transferable `ArrayBuffer`s; no frame drop.
- Guard: smoke test in node (worker_threads) for build correctness.

## Milestone M9 — Client prediction + reconciliation (last, largest)

- Client prediction runs inside a fixed-timestep accumulator (Refinement E); server echoes authoritative state for tick; client reconciles + replays unacked inputs in one frame.
- Server echoes authoritative state for tick; client reconciles + replays unacked inputs in one frame.
- Reuse existing `InputReplay`/correction logging; fix `correctionDistance` sawtooth class (half-height parity already fixed; extend parity tests).
- Guard: `test/client/network/PredictionReconciliation.test.ts` with injected latency.

## Out of scope (this wave)

- WebTransport migration (deferred to M3-followup).
- OffscreenCanvas rendering (browser-only; harness stays node).
- New asset/model files (engine is procedural; none added).
- Replacing three.js version.

## Risks

- Command Bus migration touches shared coordinator files (`ClientWorldRuntimeCoordinator`, `phase5-ui.ts`) — lead-only per AGENTS §9; batch during merge.
- Zero-alloc lint may produce false positives on factory functions; allowlist with reason required.
- Prediction (M9) interacts with floating origin (render space) — must step in/step out per doctrine §4b.

## Validation gate (every milestone)

- `npm run type-check`
- `npm run validate:architecture`
- touched tests via `npx vitest run --config test/vitest.config.ts <files>`
- New scripts added to root `package.json` scripts.

## Open Questions (Resolved)

All three resolved by Ausklügel answers above; no remaining blockers.
