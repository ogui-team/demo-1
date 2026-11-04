# Plan: Engine cleanup — de-duplicate, de-monolith, release-ready

**Goal:** Walk the whole engine, find code that was built twice or never integrated, and slim it down so the tree is easier to maintain and more release-ready. This is a cleanup/consolidation plan, not a feature plan.

**Constraint (doctrine):** Do not change behaviour. Every consolidation must keep the same public surface and pass `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, and all touched tests. No second owner for any mapping (AGENT_DOCTRINE §3).

---

## Already resolved — not a cleanup target

| Area | Why it's not a target |
|---|---|
| Fog defaults | Single owner already: `0-foundation/foundation/fogAtmosphereDefaults.ts`; `2-systems/render/fogDefaults.ts` re-exports with three.js helpers. `bootstrapMinimalRuntime.ts` no longer overrides. |
| Item catalog parity test | `test/shared/frontier-items.test.ts` already asserts both catalogs align (torch, charms, materials, runes). |

---

## Coverage audit — what already exists (do not re-build)

| Area | Where it lives | Status |
|---|---|---|
| Item catalog (authoritative) | `server/src/data/itemCatalog.ts` (`ITEM_CATALOG`) | Complete |
| Item catalog (client mirror) | `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` (`FALLBACK_ITEM_CATALOG`) | Complete — but duplicated |
| Bootstrap phases | `client/src/4-runtime/runtime/bootstrap/phase*.ts` + `phases.ts` | Complete — but logic leaks into `bootstrapClientRuntime.ts` |
| Runtime coordinators | `client/src/4-runtime/runtime/coordinators/` | Complete — but split into 33 files |
| System registration | `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts` | Complete — but many `unknown` types |
| Game modes | `client/src/games/{horde,looter_shooter}`, `client/src/2-systems/gameplay/game/GameModeSystem.ts` | Complete |
| Voxel slice | `client/src/games/minecraft_slice/` | Complete — optional tech demo |

---

## Cleanup candidates (genuine duplication / mess)

Ordered for implementation. Each: problem, target files, decision, validation.

### Task 1 — Unify the two item catalogs (single source of truth)

**Problem:** `ITEM_CATALOG` (server, `server/src/data/itemCatalog.ts`) and `FALLBACK_ITEM_CATALOG` (client, `InventoryGridManager.ts`) are two copies of the same data, kept in sync only by tests. This is the "two builders of one mapping" trap.

**Decision (resolved):** Server `ITEM_CATALOG` owns the canonical list. Client `FALLBACK_ITEM_CATALOG` becomes a re-export/view of the server catalog. During implementation, verify whether the client list has any IDs not in the server list — if so, mark them as client-only UI items or add missing server entries.

**Target files:**
- `server/src/data/itemCatalog.ts` — keep as canonical `ITEM_CATALOG`
- `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` — replace `FALLBACK_ITEM_CATALOG` with an import/re-export of the server catalog

**Validation:**
- `test/shared/frontier-items.test.ts`, `test/server/ItemCatalog.test.ts`, `test/client/gameplay/M3MobLoot.test.ts`, `test/client/QuestSystem.test.ts`, `client/src/2-systems/gameplay/systems/frontier/__tests__/FrontierLootCatalogSuite.ts` stay green
- New test: every client catalog id exists in server catalog (and vice versa for shared subset)

---

### Task 2 — Tighten `systemRegistration.ts` loose typing

**Problem:** `systemRegistration.ts` registers ~50 systems with many parameters typed as `unknown` (spriteAtlasSystem, camera2DSystem, physics2DSystem, input2DAdapterSystem, spriteAnimationSystem, tilemapSystem, parallax2DSystem, spriteRenderSystem, ui2DSystem, adaptiveRuntime, materialManager, audioManager, debugManager, dodInspectorPlugin, authPlugin, runtimeMixerPlugin, scriptedLevelSystem). `unknown` defeats type safety.

**Decision (resolved):** Replace `unknown` with actual imported types. Where a system is genuinely optional, use `Type | null` instead of `unknown`. No behaviour change.

**Target files:**
- `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts`

**Validation:**
- `npm run type-check` green
- `registerRuntimeSystems` still accepts the same call sites

---

### Task 3 — Split `bootstrapClientRuntime.ts` monolith into phase modules

**Problem:** `bootstrapClientRuntime.ts` is 4514 lines. It imports selftest modules, wires coordinators, registers systems, sets up debug menus, initializes plugins — all in one file. Logic that belongs in phase modules is inlined here.

**Decision (resolved):** Slim `bootstrapClientRuntime.ts` to orchestration only. Move inline system wiring into existing phase modules. Move selftest invocations out of production bootstrap into a dedicated test/bootstrap harness.

**Target files:**
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — slim to orchestration
- `client/src/4-runtime/runtime/bootstrap/phase1-core.ts` … `phase6CoordinatorWiring.ts` — receive moved wiring

**Validation:**
- `npm run type-check` green
- `bootstrapFreeplayRuntime.ts` and `bootstrapMultiplayerRuntime.ts` still work
- No behaviour change: same systems registered, same coordinators wired

---

### Task 4 — Consolidate duplicate bootstrap entry points

**Problem:** Four bootstrap entry points with overlapping initialization:
- `bootstrapClientRuntime.ts` (main, 4514 lines)
- `bootstrapFreeplayRuntime.ts` (calls `bootstrapRuntime()` from client runtime)
- `bootstrapMinimalRuntime.ts` (kernel-only — ACTIVELY USED by `bootloader.ts` and `bootloader.menu.ts`, NOT dead code)
- `bootstrapMultiplayerRuntime.ts` (calls `bootstrapRuntime()` from client runtime)

**Decision (resolved):** Keep `bootstrapClientRuntime.ts` as the single runtime builder; make freeplay/multiplayer thin wrappers that call it then do mode-specific UI. Keep `bootstrapMinimalRuntime.ts` — it's the kernel bootstrap path used by both boot entries. Dedup atmosphere/light config into the shared owner (already done at layer 0).

**Target files:**
- `client/src/4-runtime/runtime/bootstrapFreeplayRuntime.ts`
- `client/src/4-runtime/runtime/bootstrapMultiplayerRuntime.ts`
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`

**Validation:**
- Bootloader (`client/src/bootloader.ts`, `bootloader.menu.ts`) still routes modes correctly
- `npm run dev:client` loads without errors
- No duplicate system registration

---

### Task 5 — Consolidate coordinator split files

**Problem:** `ClientWorldRuntimeCoordinator.ts` (2404 lines) was split into 13 `ClientWorldRuntimeCoordinator*.ts` files (CameraSync, ContextHelpers, Corridor2DScene, DebugActions, DebugConsoleManager, DebugOverlay, DebugHotkeys, Helpers, LevelBuilders, PlayerRuntime, RenderHelpers, RuntimeInitialization, RuntimeReset, SpawnDiagnostics, SpawnHelpers). Plus 20 other coordinator files. The split files import each other in a web with no domain separation.

**Decision (resolved):** Merge the `ClientWorldRuntimeCoordinator*.ts` split files back into the main coordinator. The split created file sprawl without domain separation. Audit the other 20 coordinator files for overlapping responsibilities.

**Target files:**
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts` + its 13 split files
- `client/src/4-runtime/runtime/coordinators/` — audit for overlap

**Validation:**
- All coordinator imports resolve after merge
- `npm run type-check` green
- No duplicate registration of the same coordinator

---

### Task 6 — Remove dead `games/` sub-modules

**Problem:** Four game-mode sub-modules exist. Cross-check against actual imports:
- `minecraft_slice/` — ACTIVELY USED (dynamic imports in `bootstrapClientRuntime.ts` and `createRuntimeUiCompositionCoordinator.ts`). Keep.
- `aurelia_voxel/` — ACTIVELY USED (dynamic import in `AureliaFrontierRuntimeDirector.ts`). Keep.
- `horde/` — `HordeGameMode.ts` is a re-export of `../../2-systems/gameplay/game/HordeGameMode` (the real module IS used by `gameModeContextSetup.ts`). `config.ts` is NOT imported anywhere. Dead wrapper.
- `looter_shooter/` — NOT imported anywhere in the codebase. `config.ts` references non-existent paths (`../../engine/GameEngine`). Dead code.

**Decision (resolved):** Remove `client/src/games/looter_shooter/` entirely. Remove `client/src/games/horde/config.ts` and `client/src/games/horde/HordeGameMode.ts` (re-export wrapper). Keep the real `HordeGameMode` at `2-systems/gameplay/game/HordeGameMode.ts`. Keep `minecraft_slice/` and `aurelia_voxel/`.

**Target files:**
- `client/src/games/looter_shooter/` — remove
- `client/src/games/horde/config.ts` — remove
- `client/src/games/horde/HordeGameMode.ts` — remove (re-export wrapper)

**Validation:**
- `npm run type-check` green after removal
- Bootloader still starts all intended modes
- No orphaned imports remain

---

### Task 7 — Editor/runtime boundary audit

**Problem:** Editor systems live in both `client/src/2-systems/editor/` (admin/) and `client/src/4-runtime/editor/` (SceneSerializationSystem, EditorController, gizmo tools, UI). Need to confirm editor code isn't leaking into production runtime bundle.

**Decision (resolved):** Confirm the editor/runtime boundary. Ensure no editor-only system is registered in the production gameplay phase. Boundary clarity only — no behaviour change.

**Target files:**
- `client/src/2-systems/editor/`
- `client/src/4-runtime/editor/`
- `client/src/4-runtime/runtime/bootstrap/bootstrapEditorStack.ts`
- `client/src/4-runtime/runtime/bootstrap/bootstrapEditorLighting.ts`

**Validation:**
- `npm run validate:architecture` passes (layer boundaries enforced)
- Production runtime bundle does not include editor-only code

---

## Guardrails

- **No behaviour change:** Every task is a consolidation, not a feature. Same public surface, same systems registered, same coordinators wired.
- **One owner per mapping:** After Task 1, item catalog has one owner. After Task 5, each coordinator has one owner.
- **Layer order is law:** `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`. Shared-contracts is below all client layers.
- **Tests must stay green:** `test/shared/`, `test/server/`, `test/client/` — especially catalog parity tests.
- **Run before declaring done:** `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`, and all touched tests.

---

## Recommended order

1. Task 6 (remove dead games code) — trivial, zero risk, immediate cleanup.
2. Task 1 (item catalog) — highest doctrine value, pure data, tests already exist.
3. Task 2 (systemRegistration typing) — type-safety fix, enables catching other bugs.
4. Task 3 (bootstrapClientRuntime split) — reduces the biggest monolith.
5. Task 4 (bootstrap entry points) — dedupes entry-point overlap.
6. Task 5 (coordinator consolidation) — reduces file sprawl.
7. Task 7 (editor/runtime boundary) — boundary clarity.
