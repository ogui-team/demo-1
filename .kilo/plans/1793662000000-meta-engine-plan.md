# Meta-Plan: Everything left to do in the engine

**Goal:** An honest, prioritized survey of what remains across the entire engine, organized into actionable plans. This is the "plan to plan" — it references existing plans and identifies gaps they don't cover.

**Current state:** v0.3.2, browser 3D game engine (three.js r0.152, webpack 5 + ts-loader, TypeScript strict), multiplayer server + shared contracts. Everything procedural. Layer order is law: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`.

---

## Already planned (3 plans exist)

| Plan | File | Status | Notes |
|---|---|---|---|
| World integration (decompilations → features) | `.kilo/plans/1793659081160-world-integration-plan.md` | Exists | **Largely redundant** — shared-contracts already has bank, bestiary, trading, social, gathering skills, world loot containers, quests, new objective kinds. Most features requested already exist and are tested. |
| Engine cleanup (de-duplicate, de-monolith) | `.kilo/plans/1793660811000-engine-cleanup-plan.md` | Exists | Valid — item catalog duplication, bootstrap monolith, coordinator split files, `unknown` typing in systemRegistration, dead `games/` code. |
| Map editor model handling (P-cycle safety) | `.kilo/plans/1793661000000-map-editor-model-plan.md` | Exists | Valid — shared model manifest, model integrity validation, editor-owned P-cycle rebind listener, single spawn-library build path, preview reliability, serialization round-trip. |

**The world-integration plan should be superseded or archived** — nearly everything it proposes already exists in `packages/shared-contracts/src/gameplay/` and `packages/shared-contracts/src/world/` and is tested in `test/shared/`.

---

## What the engine actually has (feature-complete survey)

| Domain | Exists? | Covered by existing plan? |
|---|---|---|
| Item catalog (server + client) | Yes, but duplicated | Engine cleanup plan |
| Quests (kill/visit/gather + new objectives) | Yes, tested | None needed |
| Bank / deposit-withdraw | Yes, tested | None needed |
| Player trading | Yes, tested | None needed |
| Social list / friends / ignore | Yes, tested | None needed |
| Bestiary / codex | Yes, tested | None needed |
| Gathering skills (woodcutting/mining/fishing/cooking/crafting) | Yes, tested | None needed |
| World loot containers | Yes, tested | None needed |
| Zones / biomes / rosters | Yes | None needed |
| Waypoints / fast travel | Yes | None needed |
| Landmarks | Yes | None needed |
| Respawn anchors | Yes | None needed |
| Chunk streaming | Yes | None needed |
| Spawn points (weighted, fallback) | Yes | None needed |
| Combat / skills / attributes | Yes | None needed |
| Inventory | Yes | None needed |
| Equipment | Yes | None needed |
| Chat | Yes | None needed |
| Caravans | Yes | None needed |
| Minigames (52 games) | Yes | None needed |
| Multiplayer (sync, prediction, reconciliation) | Yes | None needed |
| Audio system | Yes (6 files) | Not covered |
| AI / pathfinding | Yes (6 files) | Not covered |
| GAS (ability system) | Yes | Not covered |
| Editor tools (whitebox, terrain, gizmo, spline, etc.) | Yes | Editor model plan covers models only |
| UI (HUD, inventory, settings, main menu) | Yes | Not covered |
| Save/load (maps, localStorage) | Yes | None needed |

**Bottom line:** The engine is feature-complete. What remains is consolidation, cleanup, integration wiring, and merge work — not new features.

---

## Genuine remaining work (not covered by existing plans)

### Area A: Sprint worktree merge (integration)

**Source:** `docs/MERGE_ALL_PLAN.md`

10 sprint worktrees are behind `main` by 19–21 commits, all idle. `main` is dirty (~45k additions / ~35k deletions, ahead 8). They must be merged via `integration/final-merge` staging branch, one at a time, least-coupled first.

Merge order:
1. netphysics-2, engine-platform-2
2. world-engine-2
3. gameplay-combat-2
4. gamemode-logic-2
5. content-quest-2
6. audio-core-2
7. visuals-mesh-2
8. editor-core-2
9. interface-ux-2

After each merge: `npm --prefix client run type-check`, `npm run validate:architecture`, editor + spawn library tests.

**Not covered by any existing plan.** This is the top integration priority.

### Area B: Unwired primitives cleanup

**Source:** `docs/UNWIRED_PRIMITIVES.md`

4 GPU modules fully tested but not called by production code:
- `gpu/StagingRingBuffer.ts` — needs WebGPU device (none exists)
- `gpu/IndirectDrawPlan.ts` — needs `drawIndexedIndirect` (none)
- `gpu/GpuCullingWGSL.ts` — needs compute pipeline + shader loader (no `.wgsl`/`.glsl` files)
- `CacheLine.ts` (half-wired) — needs `Atomics.` / shared buffer multi-writer (none)

Recommendation: delete if WebGL2 is permanent. 24 passing tests with no call sites are a liability.

**Not covered by any existing plan.**

### Area C: EventListener lifecycle / memory safety

**Source:** `docs/06_PHASES/ENGINE_ROADMAP_v0.1.4_to_v0.2.9.md` (Milestone 0A)

100+ untracked event listeners across:
- InputManager (8 listeners)
- InventoryGridUI (15+ listeners)
- MultiplayerRuntimeCoordinator (25+ listeners)
- NetworkSyncSystem (4+ listeners)

Need: `EventListenerRegistry` with on/off/dispose, wired into each system, `ModeTransitionManager` calls `dispose()` on all listeners, verify 0 leaked listeners after mode switch, memory stable after 10 transitions.

**Not covered by any existing plan.**

### Area D: Type safety (zero `any`)

**Source:** `docs/REFACTORING_DIRECTIVE.md`

Replace all `any` with strict interfaces, generics, or `unknown` with type guards. Known `any` sites:
- `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts:9` — `type MultiplayerEventSource = any;`
- `client/src/1-kernel/core/ProjectConfig.ts:43` — `type GameMode = any;`
- Various in shared-contracts `GASDataPack` (`abilities?: unknown[]; effects?: unknown[]; items?: unknown[];`)

**Partially covered by engine cleanup plan** (Task 5: systemRegistration `unknown` typing). Need to expand to all `any` sites.

### Area E: Deterministic execution

**Source:** `docs/REFACTORING_DIRECTIVE.md`

Iterations over systems/entities must use deterministic structures, never nondeterministic object key orders if they affect tick simulation. Need to audit `Map`/`Object` iteration order in simulation paths.

**Not covered by any existing plan.**

### Area F: ResourceScope / IDisposable lifecycles

**Source:** `docs/REFACTORING_DIRECTIVE.md`

Never use loose `cleanupCallbacks: Function[]` or dangling event listeners. Use `ResourceScope` and `IDisposable` pattern for all lifecycles. Avoid Symbol-key monkey patching or foreign object mutation.

**Partially covered by engine cleanup plan** (bootstrap monolith split). Need lifecycle audit across all systems.

### Area G: No raw console.log in core paths

**Source:** `docs/REFACTORING_DIRECTIVE.md`

Route all diagnostics through structured logging/diagnostics subsystem. Need to audit for raw `console.log`/`console.warn` in core paths.

**Not covered by any existing plan.**

---

## What does NOT need new plans

| Area | Reason |
|---|---|
| New game features (quests, bank, trading, skills, etc.) | All exist in shared-contracts + tests |
| New render features | Render layer is comprehensive |
| New network features | Network layer is comprehensive |
| New editor features | Editor model plan covers the critical P-cycle issue |
| New minigames | 52 games already exist |
| New UI screens | Main menu, settings, inventory, HUD all exist |

---

## Prioritized meta-roadmap

**Phase 1 — Integration (blocking)**
1. Sprint worktree merge (MERGE_ALL_PLAN.md) — must happen before any other refactoring to avoid conflicts
2. Run validation gates after each merge (type-check, architecture, editor tests)

**Phase 2 — Cleanup (non-blocking, can run in parallel)**
3. Engine cleanup plan (item catalog, bootstrap monolith, coordinators, systemRegistration typing, dead games code)
4. Map editor model plan (shared manifest, model integrity, P-cycle rebind, spawn library consolidation, preview reliability, serialization round-trip)

**Phase 3 — Hardening (non-blocking)**
5. Unwired primitives cleanup (delete or wire the 4 GPU modules)
6. EventListener lifecycle enforcement (EventListenerRegistry, dispose on mode transition, no leaks)
7. Type safety audit (zero `any`)
8. Deterministic execution audit (Map/Object iteration in simulation)
9. ResourceScope/IDisposable lifecycle audit
10. No raw console.log audit

---

## Guardrails (apply to all work)

- Layer order is law: `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`
- Shared-contracts modules: zero engine/THREE imports
- One owner per mapping (no second builders of one mapping)
- No behaviour change for gameplay in cleanup tasks
- Mutation-checked tests that fail when behaviour returns
- Run `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, touched tests before declaring done
- Doctrine gate: `npm run validate:doctrine` and `:strict`

---

## Recommended next action

Start with **Phase 1: Sprint worktree merge**. It's the only truly blocking item — everything else can proceed after or in parallel, but merging 10 stale worktrees into a dirty `main` will create conflicts if delayed.

After merge, execute **Phase 2** (the two existing plans: engine cleanup + editor model) in parallel on disjoint files.
