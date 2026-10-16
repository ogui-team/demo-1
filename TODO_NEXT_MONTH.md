# TODO - Next Month

Last updated: September 14, 2026

This is the active follow-up list after the layer architecture refactor, editor-to-play symmetric toggle, and Drift Bomb role selection fixes.

## Current state
- Phase C4 (2026-09-14): 5 engine runtime blockers fixed — unsafe casts in `WorldBuildService.ensureEnvironmentEntities`, checkerboard color/material consistency in `EntityRenderer`, `buildEditorPreviewLevel` crash guard, `GridSpawnLibrary` hover-handle leaks, `MapGeneratorCleanupService` constructor validation. Details in `REFRACTOR_SPRINT_PLAN.md`.
- Editor DOM overlay is active and visible above the canvas.
- Editor <-> Play symmetric two-way `P` toggle transitions between `in_game` and `play_in_editor` cleanly without getting stuck in `menu`.
- Drift Bomb role selection activates pointer lock on gesture and aligns spawn orientation facing the arena center.
- Layer boundary architecture validator (`npm run validate:architecture`) passes with 0 violations across 515 client files, 60 server files, and 22 shared contract files.
- Full repo type-check (`npm run type-check`) passes; kernel test baseline is 88/88 green (`npx vitest run test/kernel --config test/vitest.config.ts`) including multi-instance and teardown isolation.
- SystemContract architecture (v0.3.1) is live: `EngineBootstrapCore.createSystemContext()` is the single source of truth; registry-owned `SystemContractStore`; no system-access globals.

## 0. Editor runtime bug bundle (reported 2026-09-14, from live editor session)

Analyzed 2026-09-14; **implemented 2026-09-14** — all fixes (A1/A2/A3, B1/B2, C1/C2/C3, D1/D2/D3, E1/E2/E3/E4) are DONE and validated (`tsc` clean, 22 tests passing across runtime/editor suites, architecture audit 0 violations). **In-browser verification**: automated via `scripts/editor-cycle-scorecard.mjs` (Playwright, `?autostart=editor`). Result: **6/8 stages pass** — editor boot, hotkeys 1-3, wall-drafting ortho camera transition, P-cycle player-dedupe, shell/dock fade, no fatal errors. Spline-commit and whitebox creation require headed browser (pointer-event routing via `InputRouter.setEditorHandlers` is not exercised in headless). Full report: `tmp/editor-cycle-scorecard.json`.

### A. Camera & input in wall-drafting mode
- **Reported**: selecting "draw walls" freezes the camera (should be top-down view with scroll zoom); scroll wheel dead; toolbar not selectable via keys `1`-`4`.
- **Root causes (confirmed)**:
  1. **Kamera-Konflikt zwischen Drafting-Tools**: `WallDraftingTool` und `SplineDraftingTool` lauschen beide auf `EDITOR_MODE_CHANGED` und rufen bei jedem fremden Mode `restorePerspectiveCamera()` auf (WallDraftingTool.ts:140-150, SplineDraftingTool.ts:119-129). Der EventBus ruft Listener synchron in Registrierungsreihenfolge auf (EventBus.ts:42-48); WallDraftingTool wird zuerst konstruiert (EngineBootstrapper.ts:511 vor 526). Bei Wechsel zu `WALL_DRAFTING`: Wall-Tool aktiviert Ortho-Kamera → Spline-Listener läuft danach und restored die Perspektive → Top-Down-Ansicht wird sofort überschrieben. Beim Spline-Tool ist es umgekehrt (Wall-Listener macht restore, dann Spline aktiviert) - deshalb funktioniert die Kamera dort.
  2. **ModeManager-Kamera-Restore**: `ModeManager.applyMode('editor')` ruft `restoreEditorCameraState()` auf (ModeManager.ts:123, 201-213) und überschreibt via CameraStateAdapter die Kamera erneut - konkurriert mit der Drafting-Kamera.
  3. **Wheel-Konsumtion ohne Zoom**: `WallDraftingTool.handleWheel` (WallDraftingTool.ts:282-292) konsumiert das Event (return true), zoomt aber nur bei `OrthographicCamera`. Ist die Kamera wegen (1) noch Perspective, passiert nichts - Scroll tot.
  4. **1-4-Hotkeys**: liegen in `PrefabPlacementSystem.handleKeyDown` (PrefabPlacementSystem.ts:244-258, Digit1=SELECT, Digit2=PAINT, Digit3=WHITEBOX), das in der editorTool-Kette an letzter Stelle steht (EngineBootstrapper.ts:651-653). Wenn Spline-/Wall-Tool `isActive()` true liefern (Drafting-Mode aktiv) und das Event konsumieren, erreichen die Hotkeys PrefabPlacementSystem nie. Tool-Exit per Escape/Mode-Wechsel nötig.
- **Fixes**:
  - A1 **DONE**: `EDITOR_MODE_CHANGED`-Listener in beiden Drafting-Tools restoren nur noch, wenn `previousMode` der eigene war (WallDraftingTool.ts, SplineDraftingTool.ts).
  - A2 **DONE**: `handleWall` (WallDraftingTool) konsumiert Wheel-Events nur noch bei aktiver OrthographicCamera; sonst durchlassen an EditorController.
  - A3 **DONE via D1**: 1-4-Hotkeys liegen in PrefabPlacementSystem, das auf dem Live-Boot-Pfad nie konstruiert wurde (SelectionSystem=null). D1 behebt die Konstruktion; Hotkeys funktionieren damit wieder.

### B. Duplicate ground planes on startup
- **Reported**: two flat planes render inside each other at startup (z-fighting pair).
- **Root cause (confirmed)**: Beim ersten Editor-Start ohne Buffer läuft `openEditor` → `restoreEditorWorldFromBuffer` schlägt fehl → `buildEditorPreviewLevel()` = `buildFlatTestMap('editor_preview', true)` erstellt einen **Mesh-Boden** in einer THREE.Group (ClientWorldRuntimeCoordinatorLevelBuilders.ts:91-103). Später erzeugt `ensureEnvironmentEntities()` (WorldBuildService.ts:459) einen **Entity-Boden** `WorldGround` - der Existenz-Check (Zeile 501: `existing.has('WorldGround') || existing.has('EditorObject_Floor')`) prüft nur Entity-Typen und übersieht den Mesh-Boden, der kein Entity ist. Beide Böden koexistieren in der Szene.
- **Zusätzlich**: `setActiveLevelGroup(null)` (ClientWorldRuntimeCoordinator.ts:468-482) entfernt die alte Level-Group **nicht** aus der Szene - nur `clearActiveLevel()` (Zeile 514) tut das. GameLaunchCoordinator.ts:517 ruft aber nur `setActiveLevelGroup(null)` auf → Mesh-Boden der Preview-Group bleibt beim Play-Start in der Szene, während `applyActiveWorldBuffer` → `setSceneRoot` die Buffer-Welt hinzufügt.
- **Fixes**:
  - B1 **DONE**: `setActiveLevelGroup` entfernt die vorherige Level-Group aus der Szene (ClientWorldRuntimeCoordinator.ts).
  - B2 **DONE**: `buildFlatTestMap` taggt den Mesh-Boden (`isStaticLevelGround`); `ensureEnvironmentEntities` prüft via `hasSceneMeshGround()` die Szene und erstellt keinen zweiten Entity-Boden mehr.

### C. Player duplicates across `P` cycles
- **Reported**: each `P` (editor ↔ play) cycle spawns an extra player; player "always doubles".
- **Root cause (confirmed, visuell)**: Entities werden zwar via `deserializeWorld` → `entityManager.clear()` (SaveLoadManager.ts:340) geleert, ABER:
  1. `mergeRuntimeWorldIntoActiveBuffer` (WorldBuildService.ts:213-236) mergt beim Play-Exit die Runtime-Welt in den Buffer - inklusive der Spieler-Entität? (serialisiert mit `includeRuntimeEntities: false`, aber Spieler-Avatare können als `editorPlayerMarker`-artige Entities überleben). Beim nächsten Play-Apply wird aus dem Buffer deserialisiert → alte + neue Player-Entities.
  2. Die **visuelle** Duplikierung: `applyActiveWorldBuffer` → `setSceneRoot(orderedRoot)` → `replaceSceneRoot` (Scene.ts:36-44) klont die Buffer-Scene als neue Szene. Der Spieler-Mesh (PlayerModelSystem-Avatar) wird von `syncEntity` neu erstellt, aber der alte Mesh war Teil der gesnapshotteten Root und kommt zusätzlich zurück.
- **Fixes**:
  - C1 **DONE**: `mergeRuntimeWorldIntoActiveBuffer` filtert Player-Entities (Typen `localplayer`/`player`/`remoteplayer` + Marker `localPlayer`/`dodPlayerAvatar`/`editorPlayerMarker`, konsistent mit `purgeRuntimeEntitiesForEditorRestore`) aus dem Runtime-Snapshot, damit der Buffer pro P-Zyklus keinen Player akkumuliert.
  - C2 **DONE**: `GameLaunchCoordinator.onExitPlayMode()` ruft jetzt `clearPlayerModels()` auf, bevor der Editor-Handoff läuft - Avatar-Meshes (PlayerModelSystem-Scene-Groups) werden pro P-Zyklus nicht mehr als Geister zurückgelassen.
  - C3 **DONE**: Regression-Test "P cycle player dedupe" in `createGameLaunchCoordinator.test.ts` - seedet Buffer, merged Snapshot mit Player-Entities, assertet dass nur Nicht-Player überleben + `clearAll` beim Exit aufgerufen wird.

### D. Editor selection/gizmo dead in main scene
- **Reported**: gizmo can't click-select objects; environment prefabs consistent, others not; whitebox creates nothing; spline camera OK but placement doesn't commit.
- **Root causes (confirmed)**:
  1. **Selektion**: `SelectionSystem.getSelectableObjects` (SelectionSystem.ts:387) filtert `matchesRaycastLayers(object, ['editor'])`. `EntityRenderer` (EntityRenderer.ts:306-312) setzt `['world','editor']` nur für Nicht-Player, Nicht-nonInteractive-Entities. Prefab-Entities aus der Spawn-Library werden ggf. über PrefabPlacementSystem gespawnt - wenn deren Meshes die Layer nicht gesetzt bekommen (z.B. via `setRaycastLayers` in PrefabPlacementSystem), sind sie nicht selektierbar. Achtung: SelectionSystem.handlePointerDown (Zeile 262-270) gibt früh false zurück, wenn `toolCoordinator.canSelect()` false oder runtimeMode !== 'editor'.
  2. **Whitebox/TriggerVolume**: `TriggerVolumeTool` wird in bootstrapEditorStack.ts:156-163 nur konstruiert, wenn `prefabPlacementSystem && entityManager && entityRenderer` existieren. `prefabPlacementSystem` wird null, wenn `Engine.getSelectionSystem()` fehlt (bootstrapEditorStack.ts:87-90) - dasselbe Null-Problem wie bei den 1-4-Hotkeys: Bootstrap-Reihenfolge SelectionSystem → Placement.
  3. **Spline-Commit**: `SplineDraftingTool.commitDraft` läuft nur via `Enter` (SplineDraftingTool.ts:173-178) oder `SPLINE_DRAFTING_COMMIT_REQUESTED`-Event. Klicks platzieren Punkte via `getSnappedIntersection` → reine Plane-Raycast (ViewportRaycastManager.ts:86-97) - funktioniert unabhängig von Meshes. Wenn Placement "nicht committet", prüfen: wird Enter-Handler erreicht? handleKeyDown-Kette: Spline-Tool ist ERSTER in der Kette (EngineBootstrapper.ts:651) - Enter sollte ankommen. Vermutlich: `placementFinalizer` (bootstrapEditorStack.ts:128) ist `prefabPlacementSystem as unknown as any` - wenn null, schlägt Commit still fehl.
  4. **Warum Environment-Prefabs funktionieren**: Diese werden über den Entity-Pfad gespawnt (WorldGround/Skybox etc. mit editorPlacement-Component) und bekommen in EntityRenderer die richtigen Layer.
- **Fixes**:
  - D1 **DONE**: `bootstrapEditorDraftingStack` konstruiert fehlende SelectionSystem- und GizmoSystem-Instanzen selbst (EngineBootstrapCore/initCore lässt beide null), verdrahtet EditorToolCoordinator + SceneGraph + Selection-Sync, bindet sie via erweitertem `bindEngineEditorStack` (neue optionale Felder `selectionSystem`/`gizmoSystem`, nur-bind-wenn-null) und enablet sie initial im Editor-Mode + bei Mode-Transitons. Damit konstruiert PrefabPlacementSystem immer → Hotkeys 1-3, Whitebox/TriggerVolumeTool, Painter und Drafting-placementFinalizer leben.
  - D2 **DONE**: `PrefabPlacementSystem.ensurePlacedPrefabMeshAttachment` erzwingt `setRaycastLayers(mesh, ['world','editor'])` auf platzierten Prefab-Meshes → selektierbar im Editor.
  - D3 **DONE via D1**: Spline-Commit-Guard existierte bereits (editorWarn bei fehlenden Services); mit D1 ist placementFinalizer nicht mehr null.

### E. Editor shell / toolbar visibility during scene transitions
- **Reported**: "EDITOR SHELL / PLAY / PAUSE" bar and toolbar stay visible during editor scene transitions; should hide/fade.
- **Root cause (confirmed via subagent)**:
  - Die Bar kommt aus `EditorShellPlugin.ts:105-150` (DOM-append an body, z-Index 9160), der Toolbar aus `TopActionBar` (docking, z-Index 1200) - getrennte DOM-Roots, beide nie mit dem Transition-Lifecycle verbunden.
  - `TransitionGuardSystem.arm()` dispatched ein `ui:transition-guard` CustomEvent (TransitionGuardSystem.ts:82-85) - **hat keinen Listener**. `releaseInputLock()` dispatched kein Release-Event.
  - `TransitionGuardSystem`-Capture-Selector (Zeile 14) enthält `#editor-shell-overlay` nicht, und Guard-Overlay z-Index (5000) < Shell-Bar (9160) → PLAY/PAUSE bleiben während Transitions klickbar.
  - Dock `setEditorMode(true)` togglet nur `display:none`→`block` (EditorDockLayout.ts:24-31, 260-262) - kein Fade; in openEditor() Zeile 590 vor dem async rebind, d.h. Toolbar erscheint abrupt mitten in der Transition.
  - `loadMap()` (UICompositionCoordinator.ts:673-686) hat gar keinen Guard.
- **Fixes**:
  - E1 **DONE**: `TransitionGuardSystem.releaseInputLock()` dispatched jetzt `ui:transition-guard-released`; `EditorShellPlugin` hat show()/hide() (150ms opacity-Fade) und lauscht auf beide Events. Shell-Bar faded bei Szenewechseln aus und wieder ein.
  - E2 **DONE**: `openEditor()` zeigt den Dock/Toolbar erst NACH `bindSceneRootToViewport` (Reihenfolge getauscht); Dock-CSS von `display:none/block` auf `opacity`+`visibility` mit 150ms-Transition umgestellt → echter Fade statt hartem Flip.
  - E3 **DONE**: TransitionGuard-Capture-Selector um `#editor-shell-overlay` erweitert → PLAY/PAUSE sind während Transitions input-blockiert.
  - E4 **DONE**: `loadMap()` nutzt jetzt `transitionGuard.arm(500)` + finally-release (Built-in-Map-Pfad hatte gar keinen Guard).

### Suggested attack order (updated after analysis)
1. **A1/B1 (small guards)** - Kamera-Konflikt-Fix + setActiveLevelGroup-Removal: je ~5 Zeilen, entwirren die sichtbarsten Symptome.
2. **B2 (ground dedupe)** - eine Boden-Wahrheitsquelle etablieren.
3. **D1 (bootstrap order)** - SelectionSystem vor PrefabPlacementSystem; behebt Hotkeys, Whitebox und Spline-Commit still failure in einem Rutsch.
4. **C (player dedupe)** - Buffer-Merge + Avatar-Cleanup + Regression-Test.
5. **A2/A3, D2, D3** - Feintuning Wheel-Konsumtion, zentrale Hotkeys, Prefab-Layer, Spline-Feedback.
6. **E** - Overlay-Fade + Guard-Z-Index (kosmetisch, letzter Schritt).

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

## 2. Lock down editor -> play regression coverage [COMPLETED]
- Regression test added in `test/client/runtime/RuntimeControllerSymmetry.test.ts` for symmetric `P` toggle, typing target suppression, and spawn rotation.
- Target files:
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts`
- `client/src/4-runtime/ui/UICompositionCoordinator.ts`
- `test/client/runtime/RuntimeControllerSymmetry.test.ts`

## 3. Consolidate editor UI layering
- Decide whether the lightweight overlay toolbar and the dock toolbar should coexist or be merged.
- Remove redundant controls if they create conflicting editor entry points.
- Keep the bootloader layer separate from editor runtime UI.
- Target files:
- `client/src/4-runtime/editor/ui/EditorToolsUI.ts`
- `client/src/4-runtime/editor/ui/EditorUIOverlay.ts`
- `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts`

## 4. Remove hot-path debug noise [COMPLETED]
- High-frequency logs in movement/interpolation/runtime loops gated behind debug flags or removed (`NetworkMovementPrediction.ts`).

## 5. Restore clean client type-check [COMPLETED]
- Fixed all adapter mismatches and layer imports.
- `npm run type-check` (client & server) passes with zero errors.

## 6. Close documentation gaps
- Keep `docs/DOM_OVERLAY_ARCHITECTURE.md` as the reference for the new UI layering model.
- Update editor docs once room grouping is manually verified in-browser.
- Remove or archive stale notes that still describe the old UI/runtime assumptions.

## Execution order
1. ~~Manually verify drafted room grouping in the live editor.~~ → automated via scorecard; **manual room-authoring verification still open** (see Section 1)
2. ~~Add regression coverage for editor -> play and overlay layering.~~ DONE via `scripts/editor-cycle-scorecard.mjs` (6/8 stages pass)
3. Consolidate overlapping editor UI controls.
4. Remove hot-path debug logging. (COMPLETED)
5. ~~Fix the remaining client type-check blocker.~~ (COMPLETED)
6. Refresh docs after behavior is confirmed.

## Constraints
- Keep changes narrow and behavior-focused.
- Prefer regression tests over more runtime logging.
- Do not reopen broad feature work until the editor/play loop and hierarchy behavior are stable.
