# TODO - Next Month

Last updated: July 22, 2026

This is the active follow-up list after the editor room-grouping, DOM-overlay, and editor-to-play fixes. It replaces the older broad backlog with the smallest set of items that still matter for the next pass.

## Current priority plan: zombie mode stabilization

Do not add a new character-selection flow or restructure the editor/player architecture until the baseline play session is measurable and stable. The symptoms are likely crossing several lifecycle systems, so each phase below must be validated before the next one begins.

### Priority 0 - Establish a reproducible baseline

- [ ] Reproduce from a clean browser reload, not a hot-reloaded session.
- [ ] Record the exact path: start menu -> zombie mode -> first spawn -> inventory/toolbar -> death -> respawn.
- [ ] Capture: average FPS, 1% low FPS, frame time p95/p99, entity count, rendered mesh count, active WebGL contexts, and current input/app/runtime contexts.
- [ ] Add a small runtime diagnostics snapshot that can be copied from the debug overlay; avoid high-frequency console logging.
- [ ] Test three states separately: main menu only, editor only, and zombie gameplay only. This distinguishes menu rendering cost from gameplay cost.
- [ ] Add a focused browser smoke test for the lifecycle sequence before changing behavior.

#### Priority 0 implementation plan
- [ ] Verify current debug/runtime metrics are visible in the existing `DebugOverlay` and can be toggled in gameplay.
- [ ] Extend the overlay to capture a one-shot diagnostics snapshot: FPS, p95/p99 frame time, entity count, draw calls, active WebGL contexts, runtime mode, app state, and input context.
- [ ] Add a small copyable export string or console-accessible snapshot command so the baseline can be shared and compared without high-frequency logging.
- [ ] Instrument boot/startup milestones at the bootloader and runtime transition points: kernel ready, runtime ready, main menu visible, game mode entered, world ready, player actualized.
- [ ] Create a structured manual smoke test plan for three separate states: main menu only, editor only, zombie gameplay only.
- [ ] Record and compare the baseline data for each state before making any gameplay or rendering optimizations.

### Priority 1 - Fix the frame-rate regression first

The main loop and menu previews are separate concerns. Do not assume the main menu is the cause until the three-state baseline proves it.

- [ ] Audit every active `requestAnimationFrame` loop, especially the game loop, menu identity preview, main-menu preview, and editor preview.
- [ ] Ensure hidden menu/identity previews stop rendering and release their animation handles.
- [ ] Check that only one gameplay renderer and one gameplay loop remain active after each menu/editor/play transition.
- [ ] Measure `EntityRenderer.update()`, physics, network reconciliation, horde simulation, post-processing, and DOM/debug overlays independently.
- [ ] Gate development-only frame profiling and verbose logs behind explicit diagnostics mode; do not optimize based on profiler overhead.
- [ ] Test zombie mode with zero, one, and many enemies to identify whether the cost scales with entities, shadows, physics, or AI.
- [ ] Only after measurement, consider reducing PS1 post-processing, shadow cost, render resolution, or enemy update frequency.
- [ ] Add a regression budget: stable empty gameplay should target 60 FPS where hardware permits, and a documented minimum during the first zombie wave.

### Priority 2 - Correct first zombie/player spawn height

- [ ] Trace the authoritative first spawn position from level/spawn-point selection through player creation, physics body creation, camera possession, and renderer sync.
- [ ] Prefer an authored `player_spawn_point` over hard-coded `{ x: 0, y: 1, z: 0 }`.
- [ ] Resolve terrain height with a downward environment raycast when a spawn point is missing or invalid.
- [ ] Apply the player capsule half-height exactly once; verify whether the physics body or possession code already applies an offset.
- [ ] Log one structured spawn diagnostic containing requested position, terrain hit, capsule clearance, final position, and grounded state.
- [ ] Validate the same path after death/respawn; the first-spawn and respawn code must share one spawn-position resolver.
- [ ] Add tests for flat ground, raised terrain, missing terrain hit, authored spawn marker, and respawn.

### Priority 3 - Restore inventory, toolbar, and gameplay input

- [ ] At zombie session start, assert `runtimeMode=play`, `appState=in_game`, and input context `game` before enabling gameplay controls.
- [ ] Verify the local player actualization event binds the camera, play controller, inventory, toolbar, and local-player model exactly once.
- [ ] Verify inventory and toolbar systems receive the same local player/entity ID after initial spawn and after respawn.
- [ ] Distinguish the short transition input gate from a permanent `ui` context or pointer-lock failure; do not simply remove the gate.
- [ ] Test `I`, toolbar hotkeys, pointer lock, mouse look, movement, and item activation on first spawn.
- [ ] Test all of the above after death/respawn and after one editor/play cycle.
- [ ] Add a lifecycle assertion that no UI system remains bound to a destroyed player entity.

### Priority 4 - Make death and respawn deterministic

- [ ] Trace death -> server/client state -> respawn timer -> player entity reuse/creation -> camera rebinding -> inventory/toolbar rebinding.
- [ ] Reuse one authoritative player entity where possible; if a new entity is required, destroy or invalidate the old binding first.
- [ ] Clear stale local-player, network-sync, play-controller, model, inventory, and toolbar bindings before rebinding.
- [ ] Validate respawn clearance and grounded state using the same resolver as initial spawn.
- [ ] Add a short respawn invulnerability/transition state only if the existing game design requires it; do not mix this with the initial bug fix.
- [ ] Add a regression test for exactly one active local player before and after respawn.

### Priority 5 - Character selection menu, only after the baseline is stable

- [ ] Reuse the existing archetype definitions and lobby/identity presentation instead of introducing a second player-selection model.
- [ ] Define whether selection is local-only, lobby-synchronized, or server-authoritative before building UI.
- [ ] Add a pre-game zombie screen with: character cards, stats/loadout preview, confirm, back, and loading/error states.
- [ ] Store the selected archetype once and pass it through the existing session-start/player-spawn contract.
- [ ] Ensure the preview renderer is paused while hidden and does not create additional gameplay WebGL contexts.
- [ ] Add tests for default selection, changed selection, cancellation, session start, and respawn preserving the selected character.

### Priority 6 - Cleanup and regression protection

- [ ] Remove duplicate player rows/entities from existing sessions during reset, without deleting authored player spawn markers.
- [ ] Add lifecycle tests for menu -> zombie -> editor -> zombie -> respawn.
- [ ] Keep the hierarchy filtered to editor-authored entities and exclude runtime player entities.
- [ ] Fix the project type-check blockers before relying on broad validation; keep focused tests runnable meanwhile.
- [ ] Update this plan with measured FPS and spawn/input results after each phase.

### Priority 7 - Startup and duplicate-system reduction

Do not delete files based on names such as `legacy`, `debug`, or `compatibility` alone. First prove whether the file is imported, dynamically loaded, registered, or used by tests/tools. Every removal must be a separate, reversible change with a build and focused regression run.

#### 7.1 Build a dependency and startup inventory

- [ ] Capture cold-start milestones: bootloader start, engine core ready, renderer ready, main menu visible, zombie-mode request, world ready, player actualized, HUD interactive, and first playable frame.
- [ ] Record bundle/chunk sizes and dynamic-import boundaries for the client production build.
- [ ] Generate an import graph for `client/src/0-foundation`, `client/src/4-runtime/runtime`, menu/UI, and gameplay bootstrap modules.
- [ ] Search both static imports and dynamic imports before classifying a file as unused.
- [ ] Track module side effects: prefab registration, event subscriptions, renderer creation, timers, and global listeners.
- [ ] Add a startup report that prints once per milestone, not every frame.

#### 7.2 Candidate duplicate/legacy audit

- [ ] Verify whether [EngineBootstrapper.ts](client/src/0-foundation/foundation/EngineBootstrapper.ts) is an inactive bootstrap path or still needed by tests/tools before removing or shrinking it.
- [ ] Verify whether [GameEngine.ts](client/src/2-systems/gameplay/GameEngine.ts) has any runtime, test, or package entry-point consumers before deletion.
- [ ] Audit compatibility barrels such as [systems.ts](client/src/systems.ts) and [index.ts](client/src/index.ts); replace consumers with canonical imports before removing re-exports.
- [ ] Audit parallel render pipelines, especially [PS1RenderingPipeline.ts](client/src/2-systems/render/PS1RenderingPipeline.ts) and [CrunchyModernPipeline.ts](client/src/2-systems/render/CrunchyModernPipeline.ts), and document which one is authoritative per runtime mode.
- [ ] Audit duplicate player/bootstrap paths: `createLocalPlayerEntity()`, `SpawnSystem.spawnPlayer()`, `LocalPlayerAuthorityCoordinator`, and `PlayerPossessionService`; keep one authoritative creation path and make other paths adapters or recovery-only.
- [ ] Audit duplicate preview/render loops in the menu and editor; hidden previews must stop and no preview should create a gameplay renderer/context.
- [ ] Audit duplicate world/object creation paths between `PrefabSystem`, `ObjectCreatorSystem`, scripted levels, editor placement, and network snapshot restoration.
- [ ] Classify each finding as `remove`, `merge`, `lazy-load`, `keep`, or `needs-runtime-proof` with an owner and test.

#### 7.3 Safe execution order

1. [ ] Remove unused imports and unreachable registrations without changing public APIs.
2. [ ] Convert debug/benchmark features to explicit lazy imports or opt-in initialization.
3. [ ] Stop hidden menu/editor animation loops and clear their timers/listeners on close.
4. [ ] Consolidate duplicate player creation and binding behind one lifecycle contract.
5. [ ] Consolidate duplicate prefab/world spawn ownership so each entity is created once.
6. [ ] Remove a candidate file only after a repository-wide reference search, test search, production build, and smoke test pass.
7. [ ] Re-measure startup and time-to-game after every cleanup slice; revert changes that do not improve the measured path or that increase lifecycle risk.

#### 7.4 Deletion gates

- [ ] Zero static and dynamic imports outside explicitly archived tooling.
- [ ] Zero package exports, test references, documentation commands, or build configuration references.
- [ ] No module-level registration or side effect relied upon by startup.
- [ ] Focused lifecycle tests pass: cold boot, zombie start, editor entry, editor/play toggle, respawn, and reset.
- [ ] Production client build succeeds and reports the expected chunk removal.
- [ ] A rollback commit or archive location is recorded before deletion.

#### 7.5 Startup targets

- [ ] Define a baseline on the current machine before optimization rather than assuming a fixed millisecond target.
- [ ] Reduce time-to-menu by deferring nonessential debug panels, benchmark overlays, editor-only tools, and hidden preview work.
- [ ] Reduce time-to-game by loading only the selected mode’s systems and content before first playable frame; defer editor-only authoring systems until editor entry.
- [ ] Avoid initializing duplicate renderers, WebGL contexts, network clients, timers, and event subscriptions.
- [ ] Keep essential prefab/model registration synchronous only where the selected mode needs it; defer unused content packs.
- [ ] Verify that faster startup does not reintroduce the existing camera, HUD, inventory, or player-actualization races.

### Exit criteria

- [ ] First zombie spawn is grounded and camera-controlled.
- [ ] Inventory and toolbar work before the first death and after respawn.
- [ ] Exactly one active local player exists during gameplay and zero runtime players remain in the editor hierarchy.
- [ ] Main menu, editor, and zombie gameplay each have an identified frame-time profile.
- [ ] Character selection is implemented only after the above criteria pass.

## Current state
- Editor DOM overlay is active and visible above the canvas.
- Editor -> Play now transitions freeplay into `in_game` instead of leaving runtime mode `play` stuck in app state `menu`.
- Room parent entities are now stamped as editor-visible metadata and the hierarchy panel renders from `SceneGraph` nesting instead of a flat list.
- Full repo type-check is still not clean because of the pre-existing client error in `client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts`.

## 1. Verify room authoring end-to-end
- Create at least one drafted room in the live editor and confirm the hierarchy shows:
- room parent
- wall children
- floor child
- Confirm grouped selection and deletion behave correctly for room parents.
- Confirm room metadata persists across save/export/import.
- Target files:
- `client/src/4-runtime/editor/tools/WallDraftingTool.ts`
- `client/src/4-runtime/editor/tools/RoomGroupingSystem.ts`
- `client/src/4-runtime/ui/docking/HierarchyPanel.ts`

## 2. Lock down editor -> play regression coverage
- Add a regression that proves `startLocalFreeplay()` transitions app state to `in_game`.
- Add a regression that proves editor `P` toggle lands in gameplay HUD/input instead of `ui` context.
- Add a regression that renderer rebind preserves canvas below the DOM overlay.
- Target files:
- `client/src/2-systems/gameplay/game/GameLaunchCoordinator.ts`
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- `client/src/4-runtime/runtime/RendererRebindService.ts`
- `test/`

## 3. Consolidate editor UI layering
- Decide whether the lightweight overlay toolbar and the dock toolbar should coexist or be merged.
- Remove redundant controls if they create conflicting editor entry points.
- Keep the bootloader layer separate from editor runtime UI.
- Target files:
- `client/src/4-runtime/editor/ui/EditorToolsUI.ts`
- `client/src/4-runtime/editor/ui/EditorUIOverlay.ts`
- `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts`

## 4. Remove hot-path debug noise
- Gate or remove high-frequency logs in movement/interpolation/runtime loops.
- Keep only logs that are needed for actionable diagnostics.
- Highest-noise targets:
- `client/src/3-network/network/NetworkSyncSystemBindings.ts`
- `client/src/1-kernel/core/EngineController.ts`
- `client/src/0-foundation/foundation/PlayController.ts`

## 5. Restore clean client type-check
- Fix the existing adapter mismatch in `client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts`.
- Re-run full client type-check after that fix.
- Do not widen scope beyond the current compile blocker.

## 6. Close documentation gaps
- Keep `docs/DOM_OVERLAY_ARCHITECTURE.md` as the reference for the new UI layering model.
- Update editor docs once room grouping is manually verified in-browser.
- Remove or archive stale notes that still describe the old UI/runtime assumptions.

## Execution order
1. Manually verify drafted room grouping in the live editor.
2. Add regression coverage for editor -> play and overlay layering.
3. Consolidate overlapping editor UI controls.
4. Remove hot-path debug logging.
5. Fix the remaining client type-check blocker.
6. Refresh docs after behavior is confirmed.

## Constraints
- Keep changes narrow and behavior-focused.
- Prefer regression tests over more runtime logging.
- Do not reopen broad feature work until the editor/play loop and hierarchy behavior are stable.
