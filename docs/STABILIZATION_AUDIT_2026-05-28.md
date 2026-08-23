# Stabilization Audit - 2026-05-28

## Snapshot

- Branch state: `main` is aligned with `origin/main`.
- Working tree: effectively clean; only `tmp_rapier_check2.mjs` is untracked.
- Local history depth is 3 commits, so this document covers all recent GitHub-visible history available in this checkout.
- The saved files in the current UI/runtime slice do not reproduce the earlier `TransitionGuardSystem.ts` syntax blast. That error looks stale or came from an unsaved editor state rather than the current saved file contents.
- The bootloader text `Phase 3/3: Main Menu` maps to `client/src/bootloader.ts` waiting for `loadRuntimeBootstrap()` and then `bootstrapRuntimeOnce(runtimeModule)`.

## What Was Done Recently

### GitHub-visible commits

1. `a996fa4` - `Refactor code structure for improved readability and maintainability`
- Split `ClientWorldRuntimeCoordinator` into helper modules such as level builders, player runtime, runtime reset, render helpers, and spawn helpers.
- Added or refreshed editor/runtime docs such as `docs/DOM_OVERLAY_ARCHITECTURE.md` and `docs/EDITOR_TOOLS_GUIDE.md`.
- Left troubleshooting artifacts in the repo such as `tmp-tsc-output.txt` and `tsc-editor-errors.txt`.

2. `c295750` - `feat: Enhance input context management with debug logging`
- Reworked `client/src/1-kernel/core/InputContextManager.ts`.
- Touched `GameLaunchCoordinator`, `MainMenu`, `ServerBrowser`, `InspectorPanel`, and several gameplay systems.
- Intent appears to be safer input-context handoff between editor, menu, and gameplay.

3. `c3a7d3f` - `feat: Add June 2026 roadmap and update project documentation`
- Updated the current roadmap and documentation baseline.

### Behavior that recent work was trying to stabilize

- Editor -> Play should transition into `in_game` instead of leaving runtime mode in `play` while the app state stays in `menu`.
- The DOM editor shell should stay above the canvas during editor/runtime transitions.
- Runtime player entities should not leak back into editor persistence during play -> editor -> play loops.
- Room grouping, hierarchy nesting, and editor-side world persistence were being hardened in parallel.

## Regression Map

### 1. Terrain Pen stopped working after the editor refactor

- Status: confirmed from code review.
- Evidence: the old boot path in `client/src/0-foundation/foundation/EngineBootstrapper.ts` still instantiates `TerrainPenTool` and routes pointer events to it. The current boot path in `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` instantiates `EditorToolCoordinator`, `EditorPainterSystem`, and `TriggerVolumeTool`, but does not instantiate or route `TerrainPenTool`.
- Likely result: selecting `TERRAIN` in the current runtime path has no actual handler behind it.
- Owner files:
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`
- `client/src/4-runtime/editor/tools/TerrainPenTool.ts`
- `client/src/0-foundation/foundation/EngineBootstrapper.ts`
- First recovery step: port the `TerrainPenTool` creation and the routed input chain from the old bootstrapper into the current runtime bootstrap path.

### 2. Editor WASD movement is broken

- Status: likely lifecycle/input-context regression; not yet confirmed by a single missing registration.
- Evidence: editor movement still depends on `editorController` being enabled by `EngineLifecycleManager.enableEditorRuntimeLifecycle()` and on the input context stack staying in editor mode. Recent work heavily changed `InputContextManager`, and the active TODO still asks for explicit regression coverage around editor -> play input handoff.
- Owner files:
- `client/src/0-foundation/foundation/EngineLifecycleManager.ts`
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`
- `client/src/1-kernel/core/InputContextManager.ts`
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- First recovery step: trace active app state, engine mode, input context, pointer lock, and `editorController` enable state while pressing WASD in editor.

### 3. Joining a mode leaves the character unresponsive

- Status: likely state/input handoff regression.
- Evidence: `GameLaunchCoordinator.ts` already calls `transitionState('in_game', ...)`, `showGameplayUi()`, `requestGameplayPointerCapture()`, and `activateGameMode(...)` before or around spawn. If the character is still unresponsive, the remaining suspect is the transition pipeline after those calls, not the absence of those calls.
- Owner files:
- `client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts`
- `client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator.ts`
- `client/src/1-kernel/core/InputContextManager.ts`
- `client/src/0-foundation/foundation/PlayController.ts`
- First recovery step: instrument `transitionState`, pointer-lock events, and the active input context during freeplay, horde, and multiplayer join flows.

### 4. Runtime boot is too long or appears stuck at `Phase 3/3`

- Status: architecture risk confirmed; exact slow substep still needs measurement.
- Evidence: `client/src/bootloader.ts` shows `Phase 3/3: Main Menu` immediately before waiting on runtime module load and full runtime bootstrap. Any slowdown inside runtime module import, runtime bootstrap, or initial menu availability presents as a hang at that exact message.
- Owner files:
- `client/src/bootloader.ts`
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- First recovery step: add separate timings for runtime module import, runtime bootstrap, and `ensureMainMenu()`.

### 5. Freeplay spawns in a black void

- Status: likely world-build, world-apply, spawn, or lighting regression.
- Evidence: freeplay launch depends on `buildActiveWorldBuffer('play')`, `applyActiveWorldBuffer()`, `setActiveLevelGroup`, `syncFreeplayWorldObjects`, and spawn resolution. If world apply fails, code falls back to a flat test map; if lighting, colliders, or spawn markers are wrong, the scene can still appear as a void.
- Owner files:
- `client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts`
- `client/src/4-runtime/runtime/WorldBuildService.ts`
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts`
- Related repo notes already warn that maps with no authored lights need a fallback light rig and that spawn-marker priority still needs a deliberate rule.
- First recovery step: capture one run with build/apply result, active level group present or missing, authored light count, selected spawn position, and collision layout id.

### 6. Opening the main menu takes too long

- Status: likely coupled to runtime boot plus first lazy import.
- Evidence: `UICompositionCoordinator.show()` waits on `ensureMainMenu()`, which lazy-imports `./MainMenu` on first use. Startup also preloads the menu and can prewarm the server browser from persisted state. A previous WebGL preview-context leak was already fixed, so the current slowness is more likely boot coupling or lazy-load cost than that older renderer issue.
- Owner files:
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- `client/src/4-runtime/ui/MainMenu.ts`
- `client/src/4-runtime/ui/ServerBrowser.ts`
- `client/src/bootloader.ts`
- First recovery step: measure first `ensureMainMenu()` time separately from total Phase 3/3 runtime bootstrap time.

### 7. Whitebox feature is not properly working

- Status: tool path still exists but needs targeted verification.
- Evidence: `TriggerVolumeTool` is still instantiated in `bootstrapClientRuntime.ts`, and `InspectorPanel.ts` still exposes whitebox behaviors (`solid`, `trigger`, `hazard`). This looks more like routed-input, tool-state, or placement-finalization drift than a fully missing system.
- Owner files:
- `client/src/4-runtime/editor/tools/TriggerVolumeTool.ts`
- `client/src/4-runtime/editor/tools/EditorToolCoordinator.ts`
- `client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts`
- `client/src/4-runtime/ui/docking/InspectorPanel.ts`
- First recovery step: verify `EDITOR_TOOL_CHANGED -> beginWhiteboxDrag -> placement -> render/sync` in one trace.

### 8. Foliage tool is not properly working

- Status: tool path still exists but likely shares a broken editor-tool or placement contract.
- Evidence: `EditorPainterSystem` is still instantiated and routed through the input router. If terrain is missing entirely and foliage paint also feels dead, the likely shared failure points are tool selection state, selected prefab/config, or ground hit detection.
- Owner files:
- `client/src/4-runtime/editor/tools/EditorPainterSystem.ts`
- `client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts`
- `client/src/4-runtime/ui/docking/InspectorPanel.ts`
- First recovery step: verify `selectedPrefabId`, `EDITOR_PAINTER_CONFIG_CHANGED`, ground hit testing, and actual entity placement when `activeTool === 'PAINT'`.

## What Needs More Work Now

1. Stop broad feature work on editor/runtime surfaces until the editor <-> play loop is stable again.
2. Fix the confirmed `TerrainPenTool` bootstrap regression first. It is localized and likely blocks one whole tool outright.
3. Build one live transition trace for:
- app state
- engine mode
- input context
- pointer lock element
- active editor tool
- editor controller enabled state
- play controller enabled state
4. Reproduce freeplay once with a structured capture of:
- `buildActiveWorldBuffer` result
- `applyActiveWorldBuffer` result
- active level group present or missing
- collision layout id
- selected spawn position
- authored light count
5. Time the boot/menu path with separate markers for:
- runtime module import
- runtime bootstrap
- main menu lazy load
- server browser prewarm
6. After input and boot are stable, retest whitebox and foliage end-to-end and then add regression coverage.

## Recommended Recovery Order

1. Restore `TerrainPenTool` wiring in `bootstrapClientRuntime.ts` and the routed editor input chain.
2. Add regression coverage for editor `P` toggle and `startLocalFreeplay()` reaching `in_game` with gameplay input.
3. Instrument and fix editor WASD plus gameplay unresponsive state/context handoff.
4. Fix freeplay world, spawn, and lighting validity.
5. Separate main-menu first-open time from full Phase 3/3 runtime bootstrap time.
6. Retest whitebox and foliage after the shared editor input/tool path is stable.

## Notes

- `TODO_NEXT_MONTH.md` still says the client type-check is not clean because of `client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts`, but the diagnostics checked during this audit did not reproduce an active error in that file. Treat that item as needing revalidation, not as a guaranteed current blocker.
- Because this checkout only exposes 3 commits of local history, this audit cannot speak to older GitHub changes beyond those three commits.