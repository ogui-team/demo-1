# TODO - Next Month

Last updated: May 25, 2026

This is the active follow-up list after the editor room-grouping, DOM-overlay, and editor-to-play fixes. It replaces the older broad backlog with the smallest set of items that still matter for the next pass.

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
