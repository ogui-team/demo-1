# Next-Month Roadmap - June 2026

Last updated: May 20, 2026 (status snapshot; see note below)

> **v0.3.1 reconciliation note (September 13, 2026):** Several items in this roadmap have since been completed or superseded: the SystemHealthCorridor → SystemContract rewrite shipped (see `client/src/1-kernel/core/SystemContract.ts`), kernel debug residue was removed in favor of the injectable `IEngineLogger`, and the documentation reconciliation to v0.3.1 is done. Treat the remaining items (input-context regression coverage, editor/docking review, multiplayer hardening) as open work.

## Current Snapshot

- Build and type diagnostics are currently clean.
- SDK doctor retired (2026-12 legacy-core audit): `scripts/doctor.js` and `SDK_DOCTOR_REPORT.json` deleted; gate status is `npm run validate:hardening`.
- The repository is not release-clean: the working tree currently contains a large active change set across gameplay, editor, UI, runtime bootstrap, and prefab registration.
- Documentation is partly stale: [00_START_HERE/CURRENT_OVERVIEW.md](00_START_HERE/CURRENT_OVERVIEW.md) still reports April 17, 2026 and v0.1.4-era status, while [INDEX.md](INDEX.md) is already tracking a May 8, 2026 v0.3.1 candidate state.
- Test coverage remains narrow: [../test/coverage-report.md](../test/coverage-report.md) says only 12 test files and 62 tests are currently executed.

## What Needs Fixing Or Updating

### 1. Drift Bomb needs a full stabilization pass

This is the most active gameplay slice in the repo right now. Recent work spans local controller flow, round logic, HUD, toolbar, launch coordination, collision handling, and team spawn markers, but the surface is still in flux.

Primary files:
- [../client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts](../client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts)
- [../client/src/2-systems/gameplay/modes/DriftBombMode.ts](../client/src/2-systems/gameplay/modes/DriftBombMode.ts)
- [../client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts](../client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts)
- [../client/src/4-runtime/runtime/bootstrap/gameModeContextSetup.ts](../client/src/4-runtime/runtime/bootstrap/gameModeContextSetup.ts)
- [../client/src/2-systems/gameplay/systems/ToolbarSystem.ts](../client/src/2-systems/gameplay/systems/ToolbarSystem.ts)
- [../client/src/4-runtime/ui/InventoryGridUI.ts](../client/src/4-runtime/ui/InventoryGridUI.ts)

What to verify and finish:
- Pointer lock and cursor ownership after team select, menu transitions, inventory open/close, and round start.
- Bomb visibility in HUD and toolbar slot assignment for attacker rounds.
- Correct round-end, buy-phase, and inventory cleanup behavior.
- Editor-authored attacker and defender spawn marker behavior using the new prefab markers.
- Removal of leftover debug-only behavior from gameplay mode flow.

### 2. Input context and pointer-capture regressions need proper automated coverage

Recent fixes in menu, editor, and play transitions are important but fragile because they cross lifecycle, focus, and input-routing boundaries.

Primary files:
- [../client/src/0-foundation/foundation/PlayController.ts](../client/src/0-foundation/foundation/PlayController.ts)
- [../client/src/1-kernel/core/InputContextManager.ts](../client/src/1-kernel/core/InputContextManager.ts)
- [../client/src/1-kernel/core/InputRouter.ts](../client/src/1-kernel/core/InputRouter.ts)
- [../client/src/4-runtime/ui/UICompositionCoordinator.ts](../client/src/4-runtime/ui/UICompositionCoordinator.ts)
- [../client/src/4-runtime/ui/MainMenu.ts](../client/src/4-runtime/ui/MainMenu.ts)

What to do:
- Add focused regression tests around menu-to-play, editor-to-play, ESC return, and gameplay pointer reacquire timing.
- Document the actual ownership contract for `menu`, `editor`, and `game` input contexts.
- Remove duplicated or conflicting pointer-capture triggers where possible.

### 3. Editor and docking UI changes need integration review

The working tree includes broad editor and docking changes, including new panels and spawn-library work. Some of this is integrated, but it still needs a pass for usability, wiring consistency, and test coverage.

Primary files:
- [../client/src/4-runtime/editor/EditorController.ts](../client/src/4-runtime/editor/EditorController.ts)
- [../client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts](../client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts)
- [../client/src/4-runtime/ui/docking/HierarchyPanel.ts](../client/src/4-runtime/ui/docking/HierarchyPanel.ts)
- [../client/src/4-runtime/ui/docking/InspectorPanel.ts](../client/src/4-runtime/ui/docking/InspectorPanel.ts)
- [../client/src/4-runtime/ui/docking/TabbedBottomPanel.ts](../client/src/4-runtime/ui/docking/TabbedBottomPanel.ts)
- [../client/src/4-runtime/ui/docking/GridSpawnLibrary.ts](../client/src/4-runtime/ui/docking/GridSpawnLibrary.ts)
- [../client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts](../client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts)

What to do:
- Verify that all new docking panels are mounted, disposed, and persisted correctly.
- Validate drag-and-drop prefab spawning with the grid-based spawn library.
- Add at least one automated smoke test per new editor UI surface.
- Remove editor-only logs that are still firing every few frames.

### 4. Runtime debug residue needs cleanup before the next release

The codebase still carries a large amount of debug logging, debug toggles, and direct window-global configuration hooks inside runtime code.

Primary files:
- [../client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts](../client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts)
- [../client/src/1-kernel/core/EngineController.ts](../client/src/1-kernel/core/EngineController.ts)
- [../client/src/1-kernel/core/SystemContract.ts](../client/src/1-kernel/core/SystemContract.ts) (formerly SystemHealthCorridor)
- [../client/src/1-kernel/kernel/SystemRegistry.ts](../client/src/1-kernel/kernel/SystemRegistry.ts)
- [../client/src/4-runtime/ui/SettingsPanel.ts](../client/src/4-runtime/ui/SettingsPanel.ts)

What to do:
- Replace unconditional `console.log`, `console.warn`, and `console.debug` calls in hot paths with gated diagnostics.
- Move graphics debug state away from raw window globals and into a structured diagnostics or settings service.
- Review query-string debug features and consolidate them behind one schema.

### 5. Test coverage is too narrow for the current scope of the engine

The current coverage report is honest but incomplete: high-value engine paths are still mostly uncovered.

Current evidence:
- [../test/coverage-report.md](../test/coverage-report.md)
- [../test/plan.md](../test/plan.md)

High-value targets next:
- bootstrap runtime orchestration
- weapon and HUD systems
- network transport and snapshot validation
- editor/play lifecycle transitions
- Drift Bomb mechanics and inventory/HUD interactions

Goal for June:
- increase from the current 12 executed test files to a broader regression suite around runtime orchestration and gameplay flow.

### 6. Multiplayer authority and synchronization hardening should continue

The repo memory and the recent runtime work both point to authority-sensitive areas that are still worth hardening even though current checks are passing.

Primary files:
- [../client/src/3-network/network/NetworkMovementPrediction.ts](../client/src/3-network/network/NetworkMovementPrediction.ts)
- [../client/src/3-network/network/NetworkSyncSystemBindings.ts](../client/src/3-network/network/NetworkSyncSystemBindings.ts)
- [../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts](../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts)
- [../client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts](../client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts)

What to do:
- Re-verify spawn ownership and actualization behavior under sparse or delayed snapshots.
- Add explicit regression coverage for client bootstrap and rebind flows.
- Audit the transition boundaries between launch, spawn, and input activation.

### 7. Documentation is out of date and needs a single current source of truth

The docs index and the current overview no longer describe the same state of the project.

Current evidence:
- [INDEX.md](INDEX.md)
- [00_START_HERE/CURRENT_OVERVIEW.md](00_START_HERE/CURRENT_OVERVIEW.md)
- [../ENGINE_OVERVIEW.md](../ENGINE_OVERVIEW.md)

What to do:
- Rewrite the current overview to reflect May 2026 status instead of the older v0.1.4 phase framing.
- Add this roadmap to the docs navigation.
- Mark archived plans more clearly as historical so they do not read like active status documents.

### 8. Release hygiene and worktree consolidation are needed before packaging

The repo currently has a broad dirty worktree across foundational systems, gameplay, editor, UI, and runtime bootstrap.

Notable active surfaces:
- [../client/src/0-foundation/foundation/Engine.ts](../client/src/0-foundation/foundation/Engine.ts)
- [../client/src/0-foundation/foundation/PlayController.ts](../client/src/0-foundation/foundation/PlayController.ts)
- [../client/src/1-kernel/core/EngineController.ts](../client/src/1-kernel/core/EngineController.ts)
- [../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts](../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts)
- [../client/src/4-runtime/runtime/RuntimeMixerPlugin.ts](../client/src/4-runtime/runtime/RuntimeMixerPlugin.ts)
- [../client/src/assets/prefabs/drift_bomb_attacker_spawn_point.json](../client/src/assets/prefabs/drift_bomb_attacker_spawn_point.json)
- [../client/src/assets/prefabs/drift_bomb_defender_spawn_point.json](../client/src/assets/prefabs/drift_bomb_defender_spawn_point.json)

What to do:
- Split the active work into coherent change groups.
- Remove generated noise such as cache artifacts before release prep.
- Re-run packaging and sandbox verification once the worktree is staged coherently.

## Priority Order For June

### Week 1

1. Finish Drift Bomb stabilization.
2. Lock down pointer-capture and input-context regressions.
3. Review and reduce hot-path debug logging.

### Week 2

1. Validate editor/docking UI integration and prefab spawn workflows.
2. Expand regression coverage around runtime bootstrap and lifecycle.
3. Re-test multiplayer spawn and authority boundaries.

### Week 3

1. Refresh stale project status docs.
2. Consolidate worktree changes into releasable slices.
3. Replace window-global debug hooks with structured settings/diagnostics paths.

### Week 4

1. Run release-style verification across client compile, focused tests, sandbox flows, and packaging.
2. Close remaining documentation gaps.
3. Decide what is ready for the next tagged release and what should stay behind a feature gate.

## Definition Of Done For This Roadmap

- Drift Bomb is stable under normal local play and editor-authored map testing.
- Pointer lock and input context handoffs are regression-tested.
- New editor and docking UI surfaces have smoke coverage and clean disposal behavior.
- Runtime debug residue is reduced or gated.
- Core docs reflect the current version and architecture state.
- The repo is release-clean enough to package without relying on tribal knowledge.