# Streamline Audit & Plan — 2026-08-23

Initial audit of the whole repo: where it came from, what was added last, and the
"middle" files that connect everything. Ends with a phased plan to make the
project easier to work on.

---

## 1. Project shape (measured)

| Area | Files (.ts) | Notes |
|---|---|---|
| `client/src/0-foundation` | 24 | Engine shell, GameLoop, StateManager, PlayController |
| `client/src/1-kernel` | 85 | Entities, EventBus, Input, DOD kernel (`core/kernel/*`) |
| `client/src/2-systems` | 155 | render / camera / graphics / gameplay systems |
| `client/src/3-network` | 43 | MultiplayerClient, NetworkSyncSystem (+11 partials) |
| `client/src/4-runtime` | 227 | bootstrap, coordinators, UI, editor, modes, diagnostics |
| `client/src/games` | 4 | horde + looter_shooter configs |
| `server/src` | 61 | auth, session, snapshot, rules, actor |
| `packages/shared-contracts` | 22 | SDK + shared contracts |

Tests: **250 `*.test.ts` files on disk**, but `test/coverage-report.md` says only
**12 files / 62 tests are actually executed** by the configured vitest run.

Git history is shallow: only 3 commits (May 2026). Docs reach back to
v0.1.x (April 2026). Working tree currently has **~180 modified/untracked files**.

## 2. The first files (origins)

The oldest layer is `0-foundation` + `1-kernel/core`:

- `client/src/bootloader.ts` → boots minimal kernel, then lazy-loads runtime
- `0-foundation/foundation/Engine.ts`, `GameLoop.ts`, `EngineBootstrapper.ts`
- `1-kernel/core/Entity.ts`, `EventBus.ts`, `Transform.ts`, `SceneGraph.ts`,
  `InputManager.ts`, later the DOD kernel under `1-kernel/core/kernel/`

This matches `REFRACTOR_SPRINT_PLAN.md`: bottom-up foundation → kernel →
gameplay → runtime orchestration.

## 3. The last files (newest work)

The most recent additions cluster around three active fronts:

1. **Drift Bomb / Drift Defusal mode**
   - `4-runtime/gameplay/modes/DriftBomb*` (10 files) + `DriftDefusalModeDefinition.ts`
   - `2-systems/gameplay/modes/DriftBombMode.ts`
   - New prefab JSONs (`drift_defusal_*`) and `4-runtime/prefabs/`
2. **Editor menu & docking expansion**
   - `editor/EditorMenu{UI,Preview,PropertiesPanel,EntityList,SpawnCatalog,SpawnDefinitions,SpawnService}.ts`
   - `ui/menu/` (MainMenuController, MenuServices, MenuActionRegistry…)
   - `ui/docking/*` panels
3. **Asset sync + telemetry experiments**
   - `systems/AssetNetworkSync.ts`, `AssetPayloadDelivery.ts`,
     `DeterministicPlaceholderFactory.ts`, `HordeController.ts`
   - `runtime/TelemetryService.ts` **and** `runtime/bootstrap/TelemetryService.ts` (duplicate name)
   - Stray artifacts: `fix_plugin_block.py`, `nvidia_chat.py`,
     `testSpawnDebug*.ts/js`, `tmp_rapier_check*.mjs`, `demo.code-workspace`

⚠️ Several of these newest files are **excluded from `client/tsconfig.json`**:
`bootstrap/coordinatorAssembly.ts`, `editorTools.ts`, `eventWiring.ts`,
`pluginRegistration.ts`, `sdkInitialization.ts`, `runtime/EntityRenderer.ts`,
`runtime/PrefabSystem.ts`. They don't compile today and are invisible to the
type-checker.

## 4. The middle (connectors / hotspots)

These are the files everything routes through — and the reason the project
feels overloaded:

| File | Lines | Role |
|---|---|---|
| `4-runtime/runtime/bootstrapClientRuntime.ts` | **1681** | main client composition root (60+ imports) |
| `4-runtime/runtime/RuntimeAuxiliaryAssembly.ts` | **1303** | secondary assembly hub |
| `0-foundation/foundation/EngineBootstrapper.ts` | **1345** | OLD boot path, still alive |
| `4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator*.ts` | 1131 + 16 partials | world runtime god-object split mechanically, not semantically |
| `server/src/core/GameSession.ts` | **1103** | server god module (partially extracted already) |
| `server/src/index.ts` | 873 | transport + routing |
| `4-runtime/ui/UICompositionCoordinator.ts` | 719 | menu/editor/play UI switching |
| `2-systems/gameplay/game/GameLaunchCoordinator.ts` | 659 | mode launch pipeline |
| `4-runtime/runtime/bootstrap/systemRegistration.ts` | 511 | registers ~40 systems |

### Structural problems found

1. **Two boot paths.** Old `EngineBootstrapper` still instantiates tools the new
   `bootstrapClientRuntime` doesn't (documented cause of the TerrainPen regression
   in `docs/STABILIZATION_AUDIT_2026-05-28.md`).
2. **Duplicate names across layers** (import-path lottery):
   - `PrefabSystem` in `2-systems/gameplay/systems` AND `4-runtime/runtime` (excluded/broken)
   - `EntityRenderer` in `1-kernel/core` AND `4-runtime/runtime` (excluded/broken)
   - `TelemetryService` twice inside `4-runtime`
   - `GASBridge` in `1-kernel/core/kernel` AND `2-systems/.../gas`
   - `PhysicsConstants` in `/shared`, `/server/src`, `/client/src` root
3. **Mode logic split across two homes**: DriftBomb exists in both
   `2-systems/gameplay/modes` and `4-runtime/gameplay/modes`; plus a third
   horde variant in `games/horde`.
4. **Repo noise**: `coverage/`, `dist-release/*.tgz|.rar` tracked in git;
   stray `.py`, debug `.txt`, `.mjs` probes at root and inside `src/`;
   empty legacy `client/src/engine/` folder while docs/tests still reference
   `client/src/engine/...` paths that no longer exist.
5. **Known open regressions** (from `STABILIZATION_AUDIT_2026-05-28.md` +
   `TODO_NEXT_MONTH.md`): terrain pen dead, editor WASD broken, character
   unresponsive after joining a mode, boot can hang at "Phase 3/3", freeplay
   black void, slow main menu, whitebox/foliage tools flaky.

---

## 5. Streamline plan

Ordered so each phase leaves the repo greener than the last. Validate with
`npm --prefix client run type-check`, `npm --prefix server run type-check`,
and the vitest suite after every step.

### Phase 0 — Hygiene & safety net (½ day, zero behavior risk)
- [ ] Commit or discard the ~180-file working tree in small logical commits
      (mode work, editor menu work, asset-sync work, config/chore).
- [ ] Delete stray artifacts: `fix_plugin_block.py`, `nvidia_chat.py`,
      `testSpawnDebug*`, `tmp_rapier_check*.mjs`, `tsc-errors.txt`,
      `tsc-editor-errors.txt`, `tmp-tsc-output.txt`, the webpack-log `.txt`
      inside `src/`, `demo.code-workspace`.
- [ ] Untrack build outputs: `git rm -r --cached coverage dist-release`; extend `.gitignore`.
- [ ] Remove empty `client/src/engine/` folder; grep docs/tests for
      `client/src/engine/` paths and fix or archive them.

### Phase 1 — One truth for the compiler (1 day)
- [ ] Decide fate of each tsconfig-excluded file: fix & re-include, or delete.
      Nothing should be hidden from `tsc --noEmit`.
- [ ] Kill the old boot path: reduce `EngineBootstrapper.ts` to a thin shim that
      delegates to `bootstrapClientRuntime` (or delete if nothing imports it).
- [ ] Resolve duplicate names (PrefabSystem, EntityRenderer, TelemetryService,
      GASBridge): keep one canonical implementation per concept, alias or merge
      the rest.

### Phase 2 — Fix the known regressions (the actual "buggy" part)
Follow the recovery order already established in `STABILIZATION_AUDIT_2026-05-28.md`:
- [ ] Restore `TerrainPenTool` wiring in the current bootstrap path.
- [ ] Add a transition trace (app state / engine mode / input context /
      pointer lock / active tool) and fix editor WASD + post-join input handoff.
- [ ] Instrument boot: separate timings for runtime import, bootstrap,
      `ensureMainMenu()`; fix the "Phase 3/3" hang.
- [ ] Capture one freeplay run (world buffer build/apply, level group, lights,
      spawn position); fix the black-void fallback.
- [ ] Retest whitebox + foliage end-to-end once the shared tool path works.

### Phase 3 — Shrink the middle hubs (incremental, 1 file at a time)
- [ ] `bootstrapClientRuntime.ts` (1681): continue extracting into the existing
      `bootstrap/phase*` modules until the root is <300 lines of pure ordering.
- [ ] `RuntimeAuxiliaryAssembly.ts` (1303): split by domain (render assembly,
      gameplay assembly, diagnostics assembly).
- [ ] `ClientWorldRuntimeCoordinator` + 16 partials: convert mechanical partials
      into real composed modules with explicit interfaces (spawn, camera, debug,
      reset, render).
- [ ] `GameSession.ts` (1103): finish the extraction pattern already proven in
      `session/*Runtime.ts` modules.
- [ ] `UICompositionCoordinator.ts` (719): extract menu/server-browser/settings
      show/hide policies.

### Phase 4 — Consolidate game modes
- [ ] One home per mode: mode *rules/state* in `2-systems/gameplay/modes`,
      mode *runtime/UI glue* in `4-runtime/gameplay/modes` — document the rule,
      move stragglers (DriftDefusalModeDefinition, games/horde overlap).
- [ ] Delete leftover debug-only behavior from mode flow (per June roadmap §1).

### Phase 5 — Tests & docs as guardrails
- [ ] Grow the executed vitest set from 12 files toward the 250 on disk;
      prioritize: input-context handoff, game-launch flow, spawn resolver,
      snapshot contracts, NetworkSync reconciliation.
- [ ] Add the Priority-0 diagnostics snapshot from `TODO_NEXT_MONTH.md`
      (one-shot FPS/p95/entity/context export) before further optimization.
- [ ] Prune stale docs: `00_START_HERE/CURRENT_OVERVIEW.md` still says
      v0.1.4/April; keep `INDEX.md` + `ENGINE_OVERVIEW.md` as the only entry points.

### Suggested order of attack
Phase 0 → 1 immediately (cheap, unlocks honest signal). Then Phase 2 in
parallel with starting Phase 3 extractions only on files you must touch anyway.
Phases 4–5 continuously afterwards.

---

## 6. Key reference files

- `docs/STABILIZATION_AUDIT_2026-05-28.md` — regression map + recovery order
- `TODO_NEXT_MONTH.md` — zombie-mode stabilization priorities 0–6
- `REFRACTOR_SPRINT_PLAN.md` — bottom-up refactor milestones
- `test/coverage-report.md` — what's actually tested today
