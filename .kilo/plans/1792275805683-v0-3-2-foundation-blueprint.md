# v0.3.2 Foundation Blueprint

## Goal

Harden the engine foundation for **100k autonomous entities at 60fps** on a mid-tier desktop, with simulation moved off the main thread, while keeping gameplay behavior and SDK compatibility intact.

## Decisions (from audit + user answers)

- **Scale target:** 100k entities / 60fps.
- **Threading:** COOP/COEP cross-origin isolation is acceptable; physics/AI/spatial simulation moves to Web Workers over `SharedArrayBuffer` + `Atomics`.
- **Priority:** Foundation hardening before new gameplay/content.
- **Physics backend:** Keep Rapier as authoritative; legacy solver remains fallback only.
- **Scope boundary:** Client-side worker offload and hot-path sanitation first. Server AOI (`SpatialHashGrid`, 100m cells) stays single-threaded in v0.3.2; only client-facing transform/state paths change.
- **Spatial ownership:** One SoA spatial index owns all dynamic-body queries. No second reader of "which body does this entity draw / occupy".

## Current-State Summary

- Main loop is a single `requestAnimationFrame` loop on the UI thread (`GameLoop.ts`); update and render callbacks all run there.
- Kernel combat path is already SoA (`SimulationKernel`, `PositionStorage`, etc.) and zero-alloc oriented.
- `PhysicsSystem` stores bodies in `Map<string, PhysicsBody>` of `Vector3` objects and performs **O(N²) all-pairs detection** in `_detectAndResolve`; ray/overlap queries iterate all bodies.
- Two overlapping spatial structures exist: `SpatialGridSystem` (64m, `Map<string, Set<string>>`, debug/overlay) and `SpatialPartitionSystem` (16m, `Map<string, Set<string>>`, queries). Both allocate string keys, sets, and cloned entries on hot paths.
- `FrontierCrowdSystem` already demonstrates the target pattern: flat `Int32Array` linked-list grid, preallocated SoA buffers, zero allocations in `update()`.
- `CullingSystem` is O(entries) per pass with no hierarchy; floating-origin space handling is explicit and must be preserved.
- Only one worker exists (`ChunkSeedWorker`); `SharedArrayBuffer`/`Atomics` are otherwise unused in production.

## Red Flags

1. **Main-thread saturation:** Simulation, physics, AI, culling, and networking all compete with rendering/input on one thread.
2. **O(N²) physics:** `_detectAndResolve` is quadratic over all bodies; unsuitable for 100k.
3. **Allocation-heavy spatial queries:** `SpatialPartitionSystem.queryRadius` allocates result arrays and clones `SpatialEntry`/position objects; `update()` allocates a `Set` and clones tags.
4. **String-keyed identity in hot paths:** Entity IDs flow through Maps/Sets and cell string keys, increasing hash/GC cost.
5. **Dual spatial ownership:** Two systems with similar names and different cell sizes invite drift; only one is query-capable.
6. **Physics output allocation:** `PhysicsSystem.update` returns a fresh `Map<string, Vector3>` every frame.

## Solo-Dev Leverage Notes

- Reuse the existing `FrontierCrowdSystem` linked-list grid pattern instead of introducing a new spatial library.
- Keep one owner per mapping (spatial index, physics broadphase, render visual source).
- Prefer incremental migration with tests over a big-bang rewrite.
- Do not add enterprise abstractions (generic ECS frameworks, plugin layers) beyond current `@engine/*` boundaries.

## Implementation Plan

### Phase 0 — Baseline and guardrails

1. Add a repeatable 100k-entity benchmark scenario in the existing harness/test path, measuring update time, GC/allocation counts, and frame time.
2. Record current baseline numbers before changing behavior.
3. Keep `validate:architecture`, `validate:authority`, doctrine gate, and type-check as required gates for every phase.

### Phase 1 — Unified zero-allocation spatial index (client)

1. Introduce `SpatialGridSoA` (or extend `FrontierCrowdSystem`'s grid pattern) with numeric cell IDs, preallocated `Int32Array` linked-list buckets, and caller-owned output buffers.
2. Migrate `SpatialPartitionSystem` queries to the new index; remove string cell keys and per-entry cloning.
3. Migrate `CharacterActorSystem` candidate collection to the new index.
4. Delete or demote `SpatialGridSystem` to a debug/overlay adapter over the new index; do not keep two live owners.
5. Add tests proving query work does not grow with world size and allocation count is zero on the hot path.

### Phase 2 — Physics broadphase and SoA bodies

1. Introduce a body store keyed by entity handle/dense index with parallel arrays for position, velocity, shape, layer, and flags.
2. Replace `Map<string, PhysicsBody>` lookups in `_detectAndResolve` with index-based iteration over active bodies.
3. Use the unified spatial grid for broadphase; only narrow-phase pairs from neighboring cells.
4. Change `PhysicsSystem.update` to write into caller-provided/reused buffers instead of allocating `Map<string, Vector3>`.
5. Keep Rapier authoritative; legacy broadphase only runs when Rapier is unavailable.
6. Add tests for 100k-body broadphase time and collision correctness.

### Phase 3 — Main-thread hot-path sanitation

1. Audit all `onUpdate`/`onRender` callbacks and remove per-frame allocations (Maps, arrays, closures, string keys).
2. Convert spatial/physics query consumers to caller-owned output buffers.
3. Remove `gameBus` emissions from per-entity/per-cell hot loops; batch or move to cold paths.
4. Run V8 JIT scorecard and fix megamorphic call sites introduced by migration.

### Phase 4 — Worker offload (COOP/COEP)

1. Add COOP/COEP headers to webpack dev server and production static hosting config.
2. Define a `SharedArrayBuffer` layout for transforms and simulation state, using the existing `CacheLine`/`TraceStrideLayout` patterns.
3. Move kernel tick + physics broadphase + crowd solve into a simulation worker; main thread consumes interpolated transforms.
4. Keep deterministic inputs (commands, snapshots) flowing through typed arrays; no wall-clock in simulation.
5. Add worker lifecycle, teardown, and fallback when `SharedArrayBuffer` is unavailable.
6. Add determinism/replay tests comparing worker vs main-thread results.

### Phase 5 — Culling and render-side scaling

1. Preserve floating-origin space handling (`space: 'world' | 'render'`).
2. Keep O(entries) frustum/distance culling but remove allocations and unnecessary matrix composes.
3. Ensure instanced prop chunking remains the culling granularity; do not regress to sector-sized batches.
4. Add a 100k-entry culling benchmark and budget check.

### Phase 6 — Validation and release hardening

1. Run `npm run type-check`.
2. Run `npm run validate:architecture`, `validate:authority`, and `validate:doctrine`.
3. Run scale/streaming/replay/drift-bomb tests.
4. Run new 100k benchmarks and record before/after numbers.
5. Update docs with v0.3.2 foundation notes and any new invariants.

## Risks

- Worker migration can break determinism if inputs are not fully captured in typed arrays.
- Rapier WASM initialization in a worker may require asset-path and bundling changes.
- COOP/COEP headers can break third-party embeds; verify deployment config.
- Floating-origin two-space handling must survive transform ownership changes.
- String entity IDs may need a parallel numeric handle layer to avoid large refactors.

## Validation Criteria

- 100k entities run at 60fps in the benchmark scenario.
- Zero allocations on spatial query, physics broadphase, and crowd solve hot paths.
- `validate:architecture`, `validate:authority`, `validate:doctrine`, and type-check pass.
- Replay/determinism tests pass with worker offload enabled and disabled.
- No regression in existing gameplay/editor tests.

## Open Questions

- Should Rapier itself run in the worker, or only the legacy broadphase while Rapier stays main-thread initially?
- What is the maximum acceptable memory budget for 100k entities and prop instances?
- Should server-side simulation/AOI also move to `worker_threads` in v0.3.2 or remain deferred?
