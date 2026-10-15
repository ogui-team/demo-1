# Editor Deconstruction Marathon — Audit & Sprint Plan (2026-10-14)

Sprint worktree: `sprint-console-hygiene-44bc414903ee0e32`. Scope: the map editor
(`client/src/4-runtime/editor/**`) and its UI surface
(`client/src/4-runtime/ui/docking/**`), driven by the goal of individualizing the
`aurelia_frontier` map and iterating on it from local saves.

Audit method per `AGENTS.md` §3: the expensive bugs here have one shape — **a
builder did the right thing and a later pass silently undid it**. Findings below
name the builder and the later pass for each.

---

## Milestone 1 — Texture paint ("paints sorta parallel on the ground")

Surface: `editor/tools/TexturePaintTool.ts` (518 lines).

| # | Finding | Mechanism | Fix |
|---|---|---|---|
| T1 | **Dragged strokes are skewed from the vertical mirror of the previous blob.** | Builder: `pointY = (1 - uv.y) * canvas.height` compensates the CanvasTexture `flipY` (line 291). Later pass: the interpolation start `previousY = lastPaintUv.y * canvas.height` (line 304) re-reads the **un-flipped** stored UV (stored raw at line 323). Every segment lerps from the mirror of where the previous blob landed; `steps` saturates at `MAX_STROKE_STEPS=32`, so one drag stamps a line of blobs between the mirror point and the true point. | Mirror the stored Y consistently (store the flipped canvas Y, or compute `(1 - lastPaintUv.y) * h`). |
| T2 | **Brush blob collapses to ~78 m and ignores the slider.** | `radius = Math.max(2, Math.min(canvas.width*0.08, (brushRadius / boundingSphere.radius) * canvas.width))` (294-297). Aurelia terrain `PlaneGeometry(10000,10000,512,512)` has `boundingSphere.radius ≈ 7071`, so `(3/7071)*512 ≈ 0.22 px` → floored to 2 px → **2 px on a canvas that spans 10 km ≈ 78 m per click**, invariant to the slider. Meanwhile the aim ring is scaled to `config.brushRadius` in **world units** (503/515) → ring ≈3 m vs blob ≈78 m. Two writers of one number, no shared source. | One world-space brush radius: `pxRadius = brushRadius / (meshWorldSize / canvas.width)`, shared by blob and ring; surface the effective footprint in the panel. |
| T3 | **`surfaceId` identity never matches Aurelia.** | Default and emitted id are the constant `'static_level_ground'` (line 33; InspectorPanel.ts:2297). Aurelia's mesh is `'aurelia_terrain'` and matches `refreshPaintableMeshes` only via `isStaticLevelGround`. Consequences: `clear(surfaceId)` (187-190) is a **no-op on Aurelia** and `strokeCompleted` reports a phantom id. | Resolve the surface id from the actually-hit mesh. |
| T4 | **'Assign Material' mode is a silent no-op on the Aurelia ground.** | `applyPaletteMaterial` has a `MeshStandardMaterial` branch and an `else` that sets `material.color` — but `aurelia_terrain` is `MeshLambertMaterial({ vertexColors: true })`, whose `color` is **ignored** because vertex colours drive it (AureliaFrontierWorldBuilder.ts:440). No `entityId` → returns before emitting anything. `else` on a material type is not exhaustiveness. | Detect `vertexColors` meshes explicitly; either paint vertex colours or refuse with a visible message. |
| T5 | **Painted pixels never persist despite the docblock.** | Docblock claims strokes "survive editor/play round-trips" and that "a later world serialization pass can replace this local map" (44-49). No such pass exists: pixels live only in `canvases`/`overlays` plus `mesh.userData.texturePaintCanvas` (447/452), which **no serializer reads**. Terrain is a procedural mesh, rebuilt from code on load. | Either serialize the canvas as a data URL keyed by a stable surface id (Milestone 4), or correct the docblock. |
| T6 | Overlay meshes stay parented to the terrain after leaving TEXTURE mode (only `dispose()` removes them, teardown-only). | Toggle overlay visibility with the active tool. |

Wiring verified sound: single live instance (`bootstrapEditorStack.ts:198-200` → `bindEngineEditorStack`), the `EngineBootstrapper.ts:511` twin is dead code, and the module-level
`editorTexturePaintBus` feeds the same instance that receives input.

## Milestone 2 — Hierarchy visibility & folders

Surface: `ui/docking/HierarchyPanel.ts`, `runtime/StaticLevelHierarchyMarkers.ts`,
`2-systems/.../CullingSystem.ts`, `editor/tools/RoomGroupingSystem.ts`.

| # | Finding | Mechanism | Fix |
|---|---|---|---|
| H1 | **The eye toggle is undone every ~100 ms.** The single highest-value fix. | Builder: `setHierarchyVisibility` writes `mesh.userData.editorHidden` + `mesh.visible=false` (StaticLevelHierarchyMarkers.ts:210-211; entity branch in ClientWorldRuntimeCoordinator.ts:583-598). Later pass: `CullingSystem` computes `visible = withinDistance && frustum.intersectsSphere(...) && userData.forceHidden !== true` and assigns `object.visible = visible` unconditionally (CullingSystem.ts:597-600) — it never consults `editorHidden`, the exact flag the eye writes. `cullInterval` is 0.1 s (EngineBootstrapCore.ts:235) and the cull pass is a per-frame aux system, so the hide survives ≤100 ms. | Add `&& userData.editorHidden !== true` to the cull predicate (and to `setEnabled` at :300). |
| H2 | **The eye is a no-op on every multi-mesh Aurelia row.** | `createMarker(entry.name, entry.label, entry.label, ...)` (StaticLevelHierarchyMarkers.ts:170) passes the **display label** as the category match key; for `count > 1` the label is `` `${category} (${count})` `` (:317). `setMarkerVisible` then compares it against raw `userData.staticLevelCategory` (:209) — `"Trees (5)" !== "Trees"` → `changed === 0` → returns false → falls through to the entity branch, where the marker has no mesh. Trees, Rocks, Roads, towns, props — every multi-mesh category silently ignores the eye. | Keep the raw category as the match key; the decorated label is display-only. |
| H3 | The level "(Static Geometry)" row's eye does nothing. | The level marker is created inline (:140-165) and never registered in `categoryByMarkerId`, so `setMarkerVisible` returns false at :200. | Register it (or route the level row to `levelGroup.visible` directly). |
| H4 | Rooms are not folders, so the eye doesn't cascade and drop-target gating breaks. | `isFolder` is true only for `EditorObject_Group` / `editorPlacement.kind==='group'` (createRuntimeUiCompositionCoordinator.ts:439-448), but RoomGroupingSystem stamps rooms and Walls/Floor/Decorations with `kind:'entity'` (RoomGroupingSystem.ts:96-156). HierarchyPanel passes `state.isFolder` as the recursive flag (:334) and gates drops on `row.dataset.folder !== 'true' && !hasChildren` (:378/:389). | Derive `isFolder` from "has children in the SceneGraph"; treat any row with children as a drop target. |
| H5 | The whole list is destroyed and rebuilt **N times per frame**. | `EntityManager.update()` fires `updateListeners` for every active entity every frame (:459-463) → adapter calls `updateRow` → `renderRows()` does `replaceChildren()` + full rebuild (HierarchyPanel.ts:560-570, 161-247). With H rows that is O(H²) DOM churn at 60 Hz; it resets hover, loses in-flight drags, and dispatches straddled clicks to the container. | Drop/debounce the `onEntityUpdated` subscription behind a per-frame dirty flag. |
| H6 | Disposal & leak nits. | `createContextMenu` registers `window` click/blur listeners (:618-619) that `destroy()` never removes (AGENTS.md §5 Disposal). `draggedEntityId` leaks when a mid-drag rebuild removes the source row. `removeRow` (:472-479) is dead code. `updateRow` writes `row.dataset.label` and then immediately calls `renderRows()`, discarding the write. | Fix each; add the listener removals to `destroyFns`. |

The folder/group/drag machinery itself IS implemented and wired (create/group/reparent via SceneGraph.reparent/ungroup/nested) — "can't move into folders" is the H4 gating + H5 rebuild storm, not a missing API. Reparent also only survives through `SaveLoadManager.serializeWorld`'s separate `hierarchy` map (Finding H7 in the audit notes; the entity's own `toJSON` has no `parentId`).

## Milestone 3 — Foliage paint

Wiring verified live (bootstrapEditorStack constructs the painter when the placement
system exists; `bootstrapInputStack` chain resolves it lazily; `bindEngineInputStack`'s
partial `setEditorHandlers({editorController})` merges, not replaces — InputRouter.ts:174-177).

Remaining findings:
- F1: the dropdown is hard-restricted to three **test** prefabs (`tree_pine`, `vegetation_grass_cluster`, `vegetation_mushroom_cluster` via FoliagePaintPrefabs.ts). Aurelia's own foliage (`builtinWorldProductionBundle.ts:61-62`, BiomeSystem asset prefabs, `tree_dead`, vines…) is unreachable from the painter — this is the "foliage exists in the world but not in the placer" half of the report. Widen to every prefab whose resolved category/tags are `foliage` (PrefabSystem derives `Foliage` from tags :183-185; GridSpawnLibrary has the same classifier :42), keeping the three test prefabs pinned.
- F2: ground pick relies on the physics `environment` raycast, then a `world`-layer scene raycast, then the guarded Y=0 fallback (PrefabPlacementSystem.ts:512-602) — needs live runtime verification on `aurelia_frontier` (analysis says it should hit the terrain, `raycastLayers = ['world','noninteractive']`).
- F3: `handlePointerDown` returns `true` before `beginPaintStroke` succeeds, so a refused stroke swallows the click with no feedback.
- F4: `EditorPainterSystem.update()` is a no-op stub that no one calls (pointer-driven — fine) — but the `destroy()` is never registered on the live teardown path (bootstrapEditorStack registers `disable()` only; the indicator Line stays in the scene).

## Milestone 4 — Save a version of the map on this PC

Four disjoint serializers coexist: `SaveLoadManager` (`world_`, v2.0),
`TitanContentPipeline` (`titan_world_`), `SceneSerializationSystem` (`editor-scene-v1`,
play buffer only), `LevelPersistenceService` (`level_persistence:` + IndexedDB).

- S1: **Primary Save (toolbar / Ctrl+S) hardcodes the slot name `'autosave_level'`** (createRuntimeUiCompositionCoordinator.ts:267) — every save overwrites one slot, so "save a version and keep reiterating" is impossible today. It is also **invisible to the map list**: `Engine.listMaps`/`getSavedLevelNames` enumerate only `world_`/`titan_world_` prefixes (SaveLoadManager.ts:505-517, TitanContentPipeline.ts:556-566).
- S2: `getMaps` advertises `aurelia_frontier` but the loader gate `builtInMaps = ['forest_arena','map_default']` (:1725) makes `loadMap('aurelia_frontier')` fail silently (warn only).
- S3: Reload never rebuilds the terrain. `LevelPersistenceService.deserialize` only calls `deserializeWorld` + `ensureEnvironmentEntities` (flat 160×160 checkerboard); the Titan `loadWorld` adds no ground at all. Entities come back floating in a void.
- S4: What is lost between save and reload: terrain heightfield edits, painted canvas textures (T5), and the 63k baked instanced props — none are ECS entities.
- S5: Export (download JSON) and Import (file input / drop) exist (:340-423) but carry only the entity-only `SavedWorldState`.

Plan: named-slot save-as on the primary path + make the persistence store the source of
truth for the map list; route `aurelia_frontier` into the built-in loader; hook
`buildAureliaFrontierAsync` to apply the saved entity layer on top of the regenerated
terrain; extend the payload with terrain-height deltas and texture-paint data URLs.

---

## Sequencing

1. **M1 texture paint** (provable, unit-testable, no cross-system risk).
2. **M2 hierarchy visibility** (CullingSystem fix first — it is a prerequisite for any
   visibility feature anywhere; then markers, folders, rebuild storm).
3. **M3 foliage paint** scope + live verification.
4. **M4 save/load** versions + reload fidelity.

Each milestone lands with a regression test, mutation-checked per AGENTS.md §6
(reintroducing the defect must fail the suite), plus `npm run type-check` and
`npm run validate:architecture`.

---

## Status — 2026-10-15

### M1 texture paint — DONE (code + tests + mutation-check)

- `TexturePaintTool.ts`: stroke interpolation now interpolates in CANVAS space
  from a single stored position (`lastPaintCanvasX/Y`), killing the vertical
  mirror; brush radius derives from the mesh WORLD extent
  (`computeBrushRadiusPx`) so the slider means the same thing as the indicator
  ring on a 10 km plane; `clear()`/`strokeCompleted` resolve the surface id from
  the painted mesh; material mode REFUSES on vertex-coloured Lambert instead of
  silently setting an ignored `color`; overlays hide when TEXTURE is inactive;
  the over-claiming docblock is corrected (paint is NOT persisted yet).
- Tests: `test/client/engine/editor/tools/TexturePaintTool.stroke.test.ts` (5).
  Mutation-checked 4× (mirror leg, boundingSphere radius, strict surfaceId,
  vertexColors guard) — each mutation fails the suite.

### M2 hierarchy visibility — DONE (code + tests + mutation-check)

- `CullingSystem.ts`: the per-frame cull pass consults `userData.editorHidden`
  (previously only `forceHidden`), in both the cull predicate and `setEnabled`.
  This was the second reader that re-showed every editor-hidden mesh within
  100 ms.
- `StaticLevelHierarchyMarkers.ts`: category markers are keyed on the RAW
  category (not the `Trees (5)` display label); the level "(Static Geometry)"
  row is registered against an all-categories sentinel so its eye toggles the
  whole level group; `forceHidden` still wins.
- `Scene.ts`: the snapshot/clone reset restores from the hide flags rather than
  to unconditionally-visible.
- `HierarchyPanel.ts` + `createRuntimeUiCompositionCoordinator.ts`: action
  folder-ness derives from containership (`hasChildren`) and room types, so the
  eye/lock cascade and drops work on rooms; entity updates coalesce into ONE
  rebuild per frame; the context-menu window listeners are removed on destroy;
  `draggedEntityId` leaks via a document-level `dragend` fallback; dead
  `removeRow` deleted.
- Tests: `CullingSystem.editorHidden.test.ts` (4),
  `StaticLevelHierarchyMarkers.visibility.test.ts` (3),
  `HierarchyPanel.roomContainers.test.ts` (3) — all mutation-checked.

### M3 foliage paint — DONE except live verification

- `FoliagePaintPrefabs.ts`: the three-prefab whitelist is replaced by a
  classifier over the catalog's own `Foliage` category (tags, then id prefix),
  with the three test prefabs still pinned first. The world's foliage is now
  paintable.
- `InspectorPanel.ts` reads the classifier; `EditorPainterSystem` lets a
  REFUSED stroke fall through (with a warning) instead of swallowing the click;
  `bootstrapEditorStack` teardown now calls `destroy()` so the painter's
  indicator Line cannot leak into the next world.
- Tests: rewritten classifier contract in `EditorPainterSystem.test.ts` (4),
  mutation-checked 4× (each classifier branch + whitelist-restored).
- REMAINING: live runtime verification on `aurelia_frontier` (ground pick
  through the physics `environment` raycast / `world`-layer scene raycast).
  Analysis says it should hit; needs a browser session to confirm.

### M4 save a version — DONE for the entity layer

- `LevelPersistenceService.ts`: slot enumeration (`refreshSlots`,
  `listSlotsSync`, cache maintenance on save/delete/import). This is what makes
  Ctrl/Save-As saves VISIBLE to any list.
- `createRuntimeUiCompositionCoordinator.ts`: `Save As` (named version,
  defaults `<level>_v<n>`), slot-aware `Load World` (working slot, else the
  saved slots), `getMaps` includes persistence slots, `loadSavedMap` routes
  slots through the persistence service, and the frontier map id is in
  `builtInMaps` so it loads at all.
- `TopActionBar.ts`: `Save As` button.
- Tests: `LevelPersistenceService.slots.test.ts` (4), mutation-checked.
- NOT DONE (documented, not claimed): terrain heightfield deltas, texture-paint
  data-URL payloads and baked instanced props are still not in the payload —
  a saved version round-trips the ENTITY layer (placements, foliage, rooms,
  whiteboxes) on top of a regenerated terrain. The reload hook for those lives
  in `ClientWorldRuntimeCoordinator.buildAureliaFrontierAsync`.

### Verification

- `npx vitest run` on all nine affected suites: 32/32 green.
- `tsc --noEmit -p client/tsconfig.json`: 11 errors, ALL pre-existing in
  `bootstrapClientRuntime.ts` (identical list before and after this sprint).
- `validate:architecture`: 0 layer violations; domain-leakage ratchet at
  1153 > 1135 — the ceiling failure is pre-existing at HEAD (1152) and this
  sprint adds exactly ONE token, the `aurelia_frontier` literal that makes the
  map loadable (a functional requirement, not a comment).
- Pre-existing failure confirmed unrelated: 
  `ClientWorldRuntimeCoordinator.visualCorrectionDefault.test.ts` fails at HEAD
  with all sprint changes stashed (a `NetworkSyncReconciliation.ts` scan
  pattern), and `MapCollisionData.ts` leakage likewise predates the sprint.
- Process note: an accidental `git stash pop` applied a STALE pre-existing
  stash (`temp-dummyenemy-newer`) onto the tree; it was reverted to HEAD, and
  the stash entry was deliberately PRESERVED (not dropped) — no work destroyed.
  The systemRegistration.test.ts changes in the tree are a sibling session's,
  left untouched per AGENTS.md §7.
