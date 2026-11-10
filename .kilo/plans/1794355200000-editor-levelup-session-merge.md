# Editor-levelup Session Merge Plan

Branch: `editor-levelup` (checked out in `C:\Projekte\demo\.kilo\worktrees\editor-levelup`)
Owner: Lead integrator — implementation-capable agent executes this plan.
Status: Implementation-ready (all design decisions resolved below).

## Goal

Merge three parallel Agent Manager worktree sessions into one coherent `editor-levelup` branch and pass the full validation gate before handoff.

## Design decisions (all resolved)

1. **Boundary widened.** Session 1's already-applied tree already edits files outside the original narrow boundary (`GameLaunchCoordinator.ts`, `WorldBuildService.ts`, `EngineBootstrapCore.ts`, `ClientWorldRuntimeCoordinator.ts`, `packages/shared-contracts/**`, etc.), so the narrow boundary is a dead constraint on this branch. Widened whitelist below. Session 3's heightmap/lake domain is explicitly excluded (no overlap with Session 2).

2. **Integration order fixed.** Session 1 → Session 2 → Session 3(none). Session 2 fixes applied in dependency order: #2 (camera guard) → #1 (movement input + authority tag) → #4 (admin persistence). #3 is satisfied by #1.

3. **Admin cheat-state persistence pinned.** localStorage key `editor.adminCheatState`, shape `{ noclip, freeCam, godMode, infiniteResources, walkSpeedMultiplier, jumpMultiplier, gravityScale, flyMode }`. Saved on every toggle in `AdminPanelController`, loaded once at construction/init, and restored on page reload via `restartSession` (~line 2007-2024) or at editor bootstrap.

## Current state (verified by `git status`)

Nothing is committed. Working tree is dirty.

- **Session 1 (editor UI/UX overhaul)** — applied, uncommitted, previously validated clean.
- **Session 3 (Kemnader Stausee / Aurelia heightmap)** — applied by opencode agent, uncommitted. Validated clean per handover (39/39 terrain, 409/409 shared, layers/leakage/literals/doctrine clean). Nothing pending.
- **Session 2 (fly mode / admin mode fixes)** — NOT applied. This is the remaining work.

## Whitelist — files the integrator may edit (widened boundary)

**Session 1 files** — already in tree; stage + commit only:
- `client/src/4-runtime/editor/EditorTopbarUI.ts` (new)
- `client/src/4-runtime/editor/EditorLayoutManager.ts` (new)
- `client/src/4-runtime/editor/EditorStudioTheme.ts` (new)
- `client/src/4-runtime/runtime/bootstrapEditorRuntime.ts` (new)
- `client/src/1-kernel/core/PerformanceBudgets.ts` (maxMaterials: 10_000 editor)
- `client/src/4-runtime/editor/EditorMenu.ts`
- `client/src/4-runtime/editor/index.ts`
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts`
- `client/src/4-runtime/runtime/WorldBuildService.ts`
- `client/src/4-runtime/runtime/bootstrap/bootstrapEditorStack.ts`
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`
- `client/src/4-runtime/runtime/coordinators/RuntimeOverlayCoordinator.ts`
- `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts`
- `client/src/4-runtime/runtime/foundation/EngineLifecycleManager.ts`
- `client/src/4-runtime/runtime/foundation/EngineRuntimeApi.ts`
- `client/src/4-runtime/runtime/foundation/EngineTypes.ts`
- `client/src/4-runtime/ui/MainMenu.ts`
- `client/src/4-runtime/ui/SpawnLibraryMetadata.ts`
- `client/src/4-runtime/ui/docking/EditorDockLayout.ts`
- `client/src/4-runtime/ui/docking/GridSpawnLibrary.ts`
- `client/src/4-runtime/ui/docking/HierarchyPanel.ts`
- `client/src/4-runtime/ui/docking/InspectorPanel.ts`
- `client/src/bootloader.menu.ts`
- `client/src/workers/TerrainWorkerClient.ts`
- `packages/shared-contracts/src/index.ts`
- `packages/shared-contracts/src/spatial/aurelia-terrain.ts`
- `scripts/domain-leakage-baseline.json`

**Session 2 files** — to be edited by integrator:
- `client/src/4-runtime/runtime/foundation/PlayController.ts` (fixes #1, #3)
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync.ts` (fix #2)
- `client/src/2-systems/editor/admin/AdminPanelController.ts` (fix #4)

**Session 3 files** — present in tree, DO NOT edit:
- `packages/shared-contracts/src/spatial/kemnader-geo.ts`
- `packages/shared-contracts/src/spatial/kemnader-terrain.ts`
- `packages/shared-contracts/src/spatial/aurelia-terrain.ts` (already edited by Session 1 + Session 3; do not re-touch)
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.*` (all split components)
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilderContext.ts`

**Tests** — stage + commit:
- `test/client/editor/EditorUITests.test.ts` (9 tests — validation gate target)
- `test/client/editor/EditorSmokeTests.test.ts`
- `test/editor/EditorLoadBudgetGuard.test.ts`
- `test/editor/EditorWorkflowAudit.test.ts`

## Session 2 fixes — per-fix implementation notes

**Fix #2 — Camera sync fights fly mode** (apply first)
- File: `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync.ts:155` `syncCameraToLocalPlayerEntity()`
- Early-return at top when `Engine.getPlayController()?.isFlyModeEnabled() === true` so the camera snap-back never runs while flying. The `inFlyMode` read already exists at line 213 (used only for lean); reuse it for the guard.
- Avoid touching `ClientWorldRuntimeCoordinator.ts:1765/1806` (Session 1's cullCenter reset lives there at ~line 1003; non-overlapping but keep Session 2 out of that file).

**Fix #1 — Movement input not sent in fly mode**
- File: `client/src/4-runtime/runtime/foundation/PlayController.ts:1064-1072`
- `updateFlyMode()` currently `return`s before `gameBus.emit('playerMovementInputCaptured', {...})`. Emit the movement input payload even while flying, including `authorityTag: this.getMovementAuthorityTag()` → `'admin_fly'` when `this.flyMode` is true.
- Offline path never sends it (unchanged); `getMovementAuthorityTag()` already exists at line 642-644.

**Fix #3 — Fly mode moves camera, not entity; server never knows position**
- Satisfied by Fix #1: `getMovementAuthorityTag()` → `'admin_fly'` now rides on the actually-sent movement input payload while flying. No separate change.

**Fix #4 — Admin cheat state lost on reload**
- File: `client/src/2-systems/editor/admin/AdminPanelController.ts`
- `this.player` fields: `noclip` (line 260), `freeCam` (~line 801), `godMode` (~line 812), `infiniteResources` (~line 844), `walkSpeedMultiplier` (~line 852), `jumpMultiplier` (~line 861), `gravityScale` (~line 868). All toggled in-memory, never persisted.
- Add `loadCheatState()` reading `localStorage['editor.adminCheatState']` at init/constructor; `saveCheatState()` writing it on every toggle (`toggleNoclip` ~760, `toggleFreeCam` ~801, `toggleGodMode` ~812, `toggleInfiniteResources` ~844, `setWalkSpeedMultiplier` ~852, `setJumpMultiplier` ~861, `setGravityScale` ~868).
- Restore on reload: wire into `restartSession` path (~line 2007-2024) or editor bootstrap so state survives `window.location.reload()`.
- On undo of persistent world mutations (~line 2047), revert cheat-derived mutations too (gravityScale reset already at ~2051).

## Conflicts found (manual merge required, no auto-overwrite)

1. `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` — Session 1 cullCenter reset (~line 1003) vs Session 2's `syncCameraToLocalPlayerEntity` wrapper (1765/1806). Mitigation: implement Fix #2 in `ClientWorldRuntimeCoordinatorCameraSync.ts` only; do not edit this file in Session 2.
2. `packages/shared-contracts/src/spatial/aurelia-terrain.ts` + `scripts/domain-leakage-baseline.json` — Session 1 + Session 3 both touched. Already in tree; verify they compose (Session 3's `AURELIA_TERRAIN_CONFIG` merge vs Session 1's baseline edit) before committing. Do not re-touch.
3. No Session 2 ↔ Session 3 overlap (different domains).

## Exclusions (STRICT — do not edit)

- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.*` (all split components)
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilderContext.ts`
- `packages/shared-contracts/src/spatial/kemnader-geo.ts`
- `packages/shared-contracts/src/spatial/kemnader-terrain.ts`
- Any file under `client/src/3-network/` (server authority boundary — Session 2 touches client only; server-side validation of `admin_fly` tag is future work, not this branch)

## Validation gates (all must pass before reporting done)

1. `npm --prefix client run type-check` — 0 errors
2. `npm run validate:architecture` — 0 violations
3. `npm run validate:layers` — 0 violations
4. `npm run validate:leakage` — 0 violations
5. `npm run validate:literals` — 0 violations
6. `npm run validate:doctrine` — 0 errors (`npm run validate:doctrine:strict` if available)
7. `npm run validate:zero-allocation` — 0 violations
8. `npx vitest run --config test/vitest.config.ts test/client/editor/EditorUITests.test.ts` — 9/9 pass

Do not report done on type-check alone (per doctrine §6); state command + result for each gate.

## Rollout / merge path

- One integration branch: `editor-levelup`. No second wave on `main` until this merges.
- Verify `git merge-base --is-ancestor <session-branch> main` before dropping any worktree.
- Stage only whitelisted/intended files; never `git add -A` on the dirty tree.
- Commit to `editor-levelup` only when explicitly asked (do not auto-commit).

## Open questions (none remaining — all resolved)

None. Boundary widened, fixes pinned, whitelist set, exclusions set, gates defined.

## Definition of done

All three sessions represented on `editor-levelup` (Sessions 1+3 present in tree + committed; Session 2 applied per whitelist), every validation gate reports clean with command + result, working tree staged+committed (intended files only), Session 3's heightmap/lake files untouched by Session 2.
