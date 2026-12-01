# Session handover — 2026-11-30/12-01 — "placed model vanishes on second click"

Worktree: `.kilo/worktrees/fix-door-placement` (branch `fix-door-placement`, base `ba8ea023`).
No commits. `node_modules` is a junction to `C:\Projekte\demo\node_modules`.

## NEXT SESSION — START HERE

The bug is NOT reproduced. Do not write another speculative fix. The single
missing piece of evidence is a per-child visibility dump from the *composite*
prefab (the "arch door" whose door vanishes but frame stays). Everything below
is what has already been ruled out, so do not re-try it.

**Unblock:** the dock (`editor-dock-layout`) does not exist in this tree, and
`getPrefabSystem()` is `null` in editor mode, so prefabs cannot be placed from a
probe. Composite prefabs come only from the dock spawn library. Either restore the
dock or add a debug placement entry point.

**Repro recipe (once placement works):**
1. `cd client; npx webpack serve --mode development --port 4123`
2. open `http://localhost:4123/?debug=1` (the `?debug=1` creates `window.__engineDebug`)
3. place the composite door, then **close the menu** (`__engineDebug.getEditorMenu()?.close()`)
   — the menu overlays the canvas and swallows viewport clicks
4. click the door, then dump per-child `visible` (script in §10)

**Prime suspect (unproven):** the only per-frame writer of an arbitrary object's
`visible` is `CullingSystem._updateFrustumCulling` (`object.visible = visible`).
If the composite's parts are registered for culling individually, a part can be
culled while the group stays. The click is likely incidental.

## 0. What changed (this session)

`client/src/2-systems/render/EntityRenderer.ts` — the vanish fix:

1. `syncEntity` no longer reads a **missing** `meshRenderDataSources` entry as
   "the render data changed". A miss means the body was built outside
   `syncEntity` (the async model load), so it now records the source and updates
   in place instead of rebuilding.
2. New `rebuildMeshForEntity(entity)` — one owner for "rebuild this body" that
   re-records the render-data source. `onPendingAssetReady` and
   `onPendingAuthoredModel` now call it instead of the inline
   `removeMeshForEntity` + `createMeshForEntity` pair that dropped the record.

`client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts` — one explicit
debug handle, `?debug=1` only: `window.__engineDebug` = the Engine module
(dynamic import, to avoid a cycle). Nothing in the engine reads it. It replaces
the legacy `window.__Engine = Engine` assignment, whose module
(`runtime/bootstrap/runtimeWindowUtilities.ts`) has **no call site at all** — a
dead file, confirmed by grep.

`client/src/4-runtime/ui/UICompositionCoordinator.ts` — an `openEditor()` fallback
to `EditorMenu.open()` was added and then **REVERTED**. The dock is absent in this
tree, so the fallback made the LEGACY menu the spawn surface; that is a different
library with different drag/drop positioning, and it read as "now dragging in is
misplaced". Which surface is authoritative is a product decision, not a fallback.
`openEditor()` is back to `dockLayout?.setEditorMode(true)`.

`client/src/4-runtime/editor/tools/EditorPointerPicker.ts` (new) — the ONE
viewport pick. Replaces three owners (`SelectionSystem.isClickOnGizmo`,
`SelectionSystem.performSelection`, `GizmoSystem.handlePointerDown`), each of
which did its own `scene.traverseVisible` and its own recursive raycast. Now one
`intersectObjects` call over a de-duplicated candidate list, preceded by a
**world-space bounding-sphere precheck per candidate** so a dense model the ray
misses costs one sphere test instead of a triangle walk. The single hit is
classified (gizmo / body / entity) by walking up from the hit object.
`SelectionSystem` and `GizmoSystem` both delegate to it; `isClickOnGizmo` is
deleted. Note: `SelectionSystem.handlePointerMove` never raycast — the earlier
"hover raycasts every pointermove" claim was wrong and is retracted.

Regression test: `test/client/engine/editor/tools/EditorPointerPicker.test.ts`
(4 tests): exactly one cast per click, a far candidate never reaches the cast,
classification, and no cast at all when the precheck rejects everything.

Also `test/client/render/EntityRenderer.meshRenderDataSource.test.ts` (3 tests).
Mutation-checked: restoring the old condition fails the first test
("keeps the body an async rebuild produced") and leaves the other two green.

`client/src/4-runtime/editor/EditorRuntimeContext.ts` (new) — the typed seam that
replaces the `window` CustomEvent channels. Typed methods, one owner, explicit
unsubscribe, optional payload. Migrated: `editor:spawn-library-updated`
(EditorMenu + coordinator), `editor:spawn-library-drag-start/end`
(GridSpawnLibrary, ModelBrowserPanel, coordinator, UICompositionCoordinator),
`editor:world-settings-refresh` (WorldEnvironmentService -> InspectorPanel),
`editor:save-shortcut` / `editor:save-as` (UICompositionCoordinator -> coordinator).
`test/client/engine/editor/EditorRuntimeContext.test.ts` (4 tests).

**Deliberately NOT migrated, and why:** `ui:toggle-editor-play` and
`ui:hard-reset-input-stack` have endpoints in `client/src/1-kernel/core/InputRouter.ts`.
Layer order is law (1-kernel < 4-runtime), so a 4-runtime context cannot be
imported there. They stay window events until the listeners move up a layer.

Also removed the dead dock-root drag listeners in `UICompositionCoordinator`:
both dispatchers emitted on `window`, and an event dispatched on `window` does
not propagate down to an element, so those listeners could never fire.

`TransformGizmo` was NOT deleted: it has a test
(`test/client/engine/editor/tools/TransformGizmo.test.ts`), so it is not dead.
The second-gizmo collapse needs that test rewritten first.

Not changed: the selection/placement owner collapse. Scoped in §7.

`client/src/4-runtime/editor/tools/GizmoSystem.ts` — **the actual vanish.**
`setupDragPlane` ignored the return value of `Ray.intersectPlane`, and all four of
its early returns left `isDraggingBody` / `draggedAxis` armed with
`dragStartPlanePoint` at the PREVIOUS drag's value. `handlePointerDown` had
already returned `true`, so the next `handlePointerMove` computed
`worldDelta = currentPoint - staleOrigin` and `applyBodyDrag` added it to the
entity position — the body left the viewport in one frame. New `abortDrag()` is
called from every early return, and `handlePointerMove` aborts on a miss too.
`test/client/engine/editor/tools/GizmoSystem.dragOrigin.test.ts` (2 tests,
mutation-checked: both failed before the fix).

The "hitbox wireframe angled wrong" is a **separate** defect:
`SelectionSystem.writeBoxHelperGeometry` writes an axis-aligned world AABB, so a
rotated body gets an axis-aligned box. Not fixed yet.

## 1. The report

In the editor, place a model, then CLICK it again → the model disappears from the
viewport (hierarchy row survives).

## 2. The previous session's "ruled out" list does not hold in THIS tree

The report carried five exclusions. Two of them are wrong here, and the reason is
the §7 worktree trap:

| Claim | Reality in this worktree |
|---|---|
| "CullingSystem skips `userData.editorPlacement`" | **The guard is not in this tree at all.** Commit `8c203c9a` ("never cull editor-placed entities") is on `main` and is **not an ancestor of `HEAD`** (`git merge-base --is-ancestor 8c203c9a HEAD` → false). |
| "…and it is harmless anyway" | Even on `main` the guard is **dead**: `grep -r "userData.editorPlacement" client/src` returns **zero writes**. `editorPlacement` is an ECS *component*; nothing ever stamps it on a mesh. `createMeshForEntity` writes only `isWhitebox` / `paintable` / `whitebox` / `entityId` / `entityType` (`EntityRenderer.ts:911-915`). |

So "culling is ruled out" was read from a different branch, and the fix it refers
to is a no-op even where it exists.

## 3. What I verified by measurement

`npm run type-check` → **fails in a fresh worktree** because `node_modules` is not
linked. Fixed locally with a junction to the shared store:

```
cmd /c mklink /J <worktree>\node_modules C:\Projekte\demo\node_modules
```

Baseline suites (all green, 11 tests):

```
npx vitest run --config test/vitest.config.ts \
  test/client/engine/editor/tools/PrefabPlacementSystem.test.ts \
  test/client/render/EntityRenderer.rebindSceneRoot.test.ts
```

Culling hypothesis tested directly against the **real** `CullingSystem` (scratch
suite, since deleted): a composite `Group` body 6 m in front of the camera, a
group whose parts are offset from its origin, and a mesh whose geometry is
authored off-origin. **All three stayed `visible === true` after
`culling.update(0.016)`.** So culling does **not** hide a freshly placed, in-view
model, and adding an `editorPlacement` exemption would not fix this bug.

## 4. Call chain of the second click (traced, file:line)

1. `InputManager.ts:50-53` window `mousedown` → `InputRouter.handlePointerDown`
2. `InputRouter.ts:549-553` editor chain, short-circuit `||`:
   `editorTool → editorGizmo → editorSelection → editorController`
3. `editorTool` composite (`bootstrapInputStack.ts:205-223`): every tool returns
   `false` in SELECT mode; `PrefabPlacementSystem` has **no `handlePointerDown`**.
4. `GizmoSystem.ts:864-913`: after auto-select the mode is `translate`
   (`bootstrapEditorStack.ts:117-118`), so a click on the body starts a body drag
   and **returns true** — selection and the flycam never run.
5. `GizmoSystem.ts:1264` → `emitTransformCommit` `:1303` →
   `EditorAuthorityCoordinator.ts:248` → `TransformEntityCommand`, dropped when
   the delta is < 1e-6 (`EditorEntityTransactions.ts:92`) → `refreshSelectedEntity()`.
6. Per-frame, independent of the click: `CullingSystem.ts:641 object.visible = visible`.

No line in `client/src` hides or removes an entity mesh *because* of a click. The
only per-frame writer of `visible = false` on an entity mesh is `CullingSystem.ts:641`
(`EntityRenderer.setEntityVisibility` at `:2650` has **zero call sites**).

## 5. Remaining candidates, ranked, with the exact line to instrument

1. `EntityRenderer.ts:2569-2573` — `syncEntity` takes remove+create whenever
   `meshRenderDataSources.get(id) !== renderData`. That map entry is **deleted by
   `removeMeshForEntity` (`:2383`) and only ever set by `syncEntity` (`:2580`)**, so
   the async model rebuild (`onPendingAssetReady:1114-1115`,
   `onPendingAuthoredModel:1151-1152`) leaves it empty and the next sync rebuilds.
   The rebuild can then hit `createMeshForEntity:981-984` /
   `applyInvisibleDebugStyle:1275` (`root.visible = !isInvisible && …`) with a
   `stateManager` that was **not** present at first creation, or
   `removeMeshForEntity:2387 this.scene.remove(mesh)` against a stale root.
2. `EntityRenderer.ts:2389-2392` — a `sharedAssetInstance` mesh is dropped from
   `meshMap` but **left in the scene**, so a rebuild duplicates rather than replaces.
3. `CullingSystem.ts:601` + `:397` — the per-frame centre overwrite
   (`setFromMatrixPosition`) discards the children-derived centre while keeping the
   radius: wrong for any body whose parts are offset from its origin. Real, but not
   this bug (see §3).

## 6. Why the live repro could not be driven

`window.__Engine` is **not** the Engine module: `EngineBootstrapCore.ts:176-181`
overwrites it with `{ getWebGLContextInfo }`, and `runtimeWindowUtilities.ts:4`
(`window.__Engine = Engine`) never runs. `window.Engine` is the determinism shim
(`{ random, time, timer }`). The legacy spawn library (`.editor-spawn-btn`, 25
entries) is in the DOM but its panel is `display:none`, and the editor itself never
opens headless (only `canvas`, `editor-ui-container`, `ui`, `cs-main-menu` are
visible). So no page-side placement was possible.

To finish this, the cheapest unblock is a debug handle: expose the Engine module on
`window` behind `?debug=1`, or make the dock spawn library reachable headless.

## 7. The restructure the user asked about — agreed, and this is the shape

The editor is a **spawn menu that grew organs**, and the duplication is now
structural, not cosmetic:

- **Two owners of "select".** `SelectionSystem` (viewport) and `selectionStore`
  (dock) each drive the other through a re-entrancy flag
  (`createRuntimeUiCompositionCoordinator.ts:509-573`), and `EditorMenu.selectEntity`
  drives a third (`gizmo.attachEntity`).
- **Two owners of "place".** `EditorMenu.spawnAtPosition` → `ItemSpawnService.spawnAt`
  and the dock's `spawnLibraryEntryAt` → `PrefabPlacementSystem.placePrefab`.
- **Two gizmos.** `GizmoSystem` (live) and `TransformGizmo` (a second implementation
  with its own `window` listeners).
- **Three "make it visible again" recoveries** for one scene-root detachment
  (`rebindSceneMeshes`, the per-frame name lookup, `ensurePlacedPrefabMeshAttachment`).

Target shape, one owner each:

| Concern | Single owner |
|---|---|
| selection | `SelectionSystem` (the store becomes a *view* of it, not a peer) |
| placement | `PrefabPlacementSystem.placePrefab` (the menu becomes a *caller*) |
| gizmo | `GizmoSystem` (`TransformGizmo` deleted or reduced to a pure adapter) |
| render root | `resolveEntityRoot` (already the convention; delete the local recoveries) |

Order of work: (1) land the vanish fix, (2) collapse selection to one owner,
(3) collapse placement, (4) delete the second gizmo. Each step is independently
testable and the existing suites (`InteractionWiring.guard.test.ts`,
`EntityRenderer.rebindSceneRoot.test.ts`) already pin the ordering constraints.

## 8. Legacy window coupling — the audit, and what is now severed

The pre-editor window is still load-bearing in these places:

| Hook | Where | Status |
|---|---|---|
| `window.__Engine` | `EngineBootstrapCore.ts:176-181` overwrites it with `{ getWebGLContextInfo }`; `runtimeWindowUtilities.ts:4` (`window.__Engine = Engine`) never runs | **dead file**; replaced by one explicit `?debug=1` handle |
| `window.Engine` | determinism shim `{ random, time, timer }` | not the engine; reads as one |
| `editor:spawn-library-updated` | EditorMenu + coordinator | **severed** -> `EditorRuntimeContext` |
| `editor:spawn-library-drag-start/end` | GridSpawnLibrary, ModelBrowserPanel, coordinator, UICompositionCoordinator | **severed** |
| `editor:world-settings-refresh` | WorldEnvironmentService -> InspectorPanel | **severed** |
| `editor:save-shortcut` / `editor:save-as` | UICompositionCoordinator -> coordinator | **severed** |
| `ui:toggle-editor-play` | PlayController, coordinator, UICompositionCoordinator, **InputRouter (layer 1)** | stays: layer 1 endpoint |
| `ui:hard-reset-input-stack` | TransitionGuardSystem, coordinator, UICompositionCoordinator, **InputRouter (layer 1)** | stays: layer 1 endpoint |

Target seam: one `EditorRuntimeContext` built at mount and passed to
`EditorMenu`, the dock coordinator, the spawn library and the tools —
`{ engine, notifySpawnLibraryUpdated, onSpawnLibraryUpdated, … }`. The two
remaining window events move only when their `InputRouter` listeners move up a
layer; that is a 1-kernel change and out of scope here.

## 9. Perf audit (step 4, measured by inspection; live numbers still blocked)

- **Rebuild thrash — FIXED.** The async rebuild left the render-data record
  empty, so the next `syncEntity` disposed and re-created a correct body. One
  click = one full rebuild; hover/selection passes repeat it. Now 0 rebuilds for
  an unchanged body (test: 50 syncs, mesh identity stable).
- **Raycasting — FIXED (single owner).** `EditorPointerPicker` now does one
  `intersectObjects` per click with a per-candidate world-sphere precheck.
  Previously `SelectionSystem` ran a full `traverseVisible` + raycast for the
  gizmo test and another for selection, and `GizmoSystem` added two more.
  `SelectionSystem.handlePointerMove` never raycast (retracted claim).
- **Asset sharing — OK.** `GltfModelCache.instantiate` does
  `entry.prototype.clone(true)` and marks `sharedAssetInstance`, so geometry and
  materials are shared per key, not per entity; `removeMeshForEntity` skips
  disposal for those.
- **Legacy polling — open.** `EditorMenu` keeps a `window` `mousemove` listener
  (`:400`) and the dock re-renders rows on `EDITOR_HIERARCHY_INVALIDATED`; no
  per-frame scene walk was found in the editor, but the duplicate owners each
  keep their own state.

## 10. Ruled out — do NOT re-try these

Each was tested or read to the leaf, with the evidence:

1. **Culling hides a *fresh, in-view* body** — a scratch suite against the real
   `CullingSystem` (composite group 6 m ahead; offset-pivot group; off-origin
   geometry) left all three `visible === true`. Culling is exonerated *for a
   fresh placement*; it is NOT exonerated for a *part* of a composite (see the
   prime suspect above).
2. **`userData.editorPlacement` guard** — the guard exists only on `main`
   (`8c203c9a`, not an ancestor of `HEAD`) and is dead there: **zero writes** to
   `userData.editorPlacement` anywhere in `client/src`.
3. **`applyInvisibleDebugStyle`** — sets opacity `0.25` + red, not invisible;
   `EntityAttributes.isInvisible` defaults to `false`.
4. **Async rebuild wiping `meshRenderDataSources`** — real defect, FIXED, but it
   caused a rebuild, not a hide. Test:
   `test/client/render/EntityRenderer.meshRenderDataSource.test.ts`.
5. **`GizmoSystem.setupDragPlane` ignoring `intersectPlane`'s return** — real
   defect, FIXED (`abortDrag()` from every early return). Test:
   `test/client/engine/editor/tools/GizmoSystem.dragOrigin.test.ts`. It did not
   fix the report.
6. **`TransformGizmo`** — unreferenced in the live path but it HAS a test, so it
   is not dead. Do not delete without rewriting
   `test/client/engine/editor/tools/TransformGizmo.test.ts` first.
7. **Selection outline** — `SelectionSystem.writeBoxHelperGeometry` writes an
   axis-aligned world AABB, so a rotated body's box looks "angled wrong". Real,
   separate, unfixed.
8. **`window.__Engine`** — `EngineBootstrapCore.ts` overwrites it with
   `{ getWebGLContextInfo }`; `runtimeWindowUtilities.ts` (the
   `window.__Engine = Engine` assignment) has **zero call sites**. Replaced by
   one explicit `?debug=1` handle, `window.__engineDebug`.
9. **The editor had no spawn surface** in this tree (`editor-dock-layout` absent,
   nothing called `EditorMenu.open()`). An `openEditor()` fallback to
   `EditorMenu.open()` was added and **REVERTED** — it swapped the spawn library
   and read as "dragging in is misplaced". Which surface is authoritative is a
   product decision.
10. **"A click places a duplicate"** — an artifact of the probe: the spawn menu
    is `display:flex` and overlays the canvas, so the synthetic click at the
    viewport centre hit a spawn card. Close the menu before clicking.

## 11. The one probe that will name the bug

Run in the page (after placing the composite door and closing the menu), then
click the door and re-run:

```js
(() => {
  const E = window.__engineDebug, er = E.getEntityRenderer();
  for (const e of E.getEntityManager().getEntities()) {
    const m = er.getMeshForEntity(e.id); if (!m) continue;
    const kids = []; m.traverse(c => { if (c !== m) kids.push(`${c.name||c.type}:${c.visible}`); });
    console.log(e.type, e.id, 'root=', m.visible, kids.join(' | '));
  }
})();
```

A `door`-named child flipping to `false` while the frame stays `true` confirms
the culling-per-part suspect. A whole-entity `root=false` points at
`editorProperties.visible` / `forceHidden` instead.