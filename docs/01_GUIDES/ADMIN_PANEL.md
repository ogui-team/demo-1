# Admin & Debug Panel — Ctrl+Shift+D

> **Status:** Live since 2026-09-27. All five RENDER visualizers verified drawing on 2026-09-28. See [Verification status](#verification-status-2026-09-28) for what is confirmed working and what is not.

## 🎯 Overview

A single draggable, collapsible, tabbed overlay that consolidates cheats, spawners, time control, render visualizers, and the engine console. Replaces the "scattered debug tools" problem with one window that always opens on the same key.

**Open it:** <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>, or the **ADMIN** button at the top-right of the screen.

---

## 📁 Where the code lives

| File | Role |
|---|---|
| `client/src/2-systems/editor/admin/AdminPanelController.ts` | All panel state + engine commands. **No DOM.** |
| `client/src/4-runtime/ui/admin/AdminPanelUI.ts` | The DOM overlay. Owns every node it creates. |
| `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts` | Constructs, registers, tears down. |

The split matters: the controller can be driven by the UI, by console commands, or by a test harness, with no DOM involved. The UI never talks to a system directly — it only calls the controller.

---

## 🏛️ Architectural invariants

These are enforced by review, not by the compiler. Keep them.

1. **No globals.** No `window.*` or `globalThis.*` in either new file. Every system is resolved through the `SystemRegistry` handed in by `phase5-ui.ts`.
2. **No wall clock.** No `Date.now()` / `performance.now()`. Timestamps come from the engine time shim (`EngineGlobals.time`); frame pacing comes from `onUpdate` / `onRender`.
3. **Full `dispose()`.** All listeners are registered against one `AbortController`; `abort()` removes the hotkey, the drag handler, and every input binding. `dispose()` also *undoes* active cheats (see below).
4. **Teardown is not optional.** `phase5-ui.ts` disposes the panel on phase-5 reload; skipping it leaks DOM and leaves a gravityless player.

---

## 🎮 The tabs

| Tab | What it does |
|---|---|
| **CHEATS** | Noclip/free-cam, god mode, infinite resources, walk/jump/gravity sliders, teleport (spawn points, crosshair raycast, manual XYZ) |
| **SPAWNER** | Spawn enemies by archetype, kill/despawn all, live entity monitor |
| **STRESS** | Mass enemy waves (100 / 1 000 / 5 000 / 10 000), headless mode, chunked visual hydration, FPS + mesh stats |
| **VENDOR** | Aurelia trader list, teleport-to-vendor, gold grants. Only active in Aurelia Frontier. |
| **SIM** | Time scale 0–5x, pause, deterministic frame stepping, sun/fog/light sliders |
| **RENDER** | Wireframe, collision, **player hitbox**, navmesh, spatial grid, light gizmo, camera frustum toggles |
| **CONSOLE** | Live log feed with severity filters, command input, history, autocomplete, quick-action pills |

### Stress testing

`STRESS` exists to answer "how many agents can this hold?", so it is split in two:

- **HEADLESS ON** — spawns the full count into the simulation with `skipVisuals`, so you measure AI, pathing and physics cost only.
- **HEADLESS OFF** — also builds meshes. Roughly **1 000 meshed enemies is the practical ceiling**; above `MESH_SAFE_COUNT` (2 500) the panel warns before you commit.
- **HYDRATE VISUALS** — backfills meshes for a previous headless wave in rAF-sliced chunks (32 per frame) so the tab never locks up.

`spawnStressWave` asserts `handles.length === requested` and logs an explicit `CAPACITY LIMIT` error otherwise. This matters: the underlying spawn path *silently drops* entities past the kernel's `maxCapacity`, so a "spawned 10000" that quietly produced 2 048 looks like a success. Always compare the counts.

### Player hitbox

Draws the local player's capsule, a head marker, and a green plumb line to the ground. Its purpose is **camera debugging**: in a third-person rig the camera sits behind and above the capsule, and the usual failure is a shoulder offset that clips geometry or a pitch that puts the character off-centre. Seeing the capsule makes the relationship obvious in a way that watching the character mesh never does. The plumb line answers "is the player floating or sunk into terrain" without reading coordinates.

Unlike the world collision boxes, these objects are **created once and mutated in place** every frame — rebuilding geometry per frame is the exact stutter a stress test cannot tolerate.

The collider resolves from the physics body when the session registered one, and otherwise falls back to the `localPlayer` entity transform with a standard standing-capsule size. That fallback matters: local play frequently registers no body at all, and the camera relationship is still perfectly readable from the transform.

**Vendors** are authored world geometry with an XZ trigger, not entities, so "spawning" one means walking to it. `VISIT` teleports the player inside the trigger range; `AureliaFrontierRuntimeDirector.updateVendorProximity` then opens the shop. The list returns empty and the tab says so when the Aurelia economy is not active.

### Noclip

Enables camera fly mode **and** zeroes the player capsule's `gravityScale`, restoring both on toggle-off. Gravity-off alone was not enough: the player kept its horizontal velocity and could neither climb nor descend, so anything above or below spawn was unreachable. Turning **free-cam** off also drops noclip, so you never leave a floating player behind.

### God mode

Keeps the player topped up each frame rather than bypassing `HealthSystem`. Every damage source — bites, projectiles, fall damage — is absorbed without touching the damage pipeline. Simpler and safer to reason about than a real invulnerability flag.

### Frame stepping

`Step 1 Frame` advances the simulation by exactly `1/60s` regardless of how long the previous frame took, so stepping is reproducible. It works while paused: queued steps bypass the `timeScale` multiplier in `GameLoop.tick`.

---

## ⌨️ Hotkey ownership — do not reuse these

| Key | Owner |
|---|---|
| <kbd>F1</kbd> | `DebugManager` (system dashboard) |
| <kbd>F2</kbd> | `DebugOverlay`, `FeatureMenuUI` |
| <kbd>F3</kbd> | Debug inspector |
| <kbd>F4</kbd> | `DODInspector` |
| <kbd>F6</kbd> | Legacy `DebugMenu` |
| <kbd>`</kbd> | `GameConsole` |

---

## ✅ Verification status (2026-09-28)

Verified live in-browser against a loaded `forest_arena` world.

| Feature | Status | Evidence |
|---|---|---|
| RENDER · collision | ✅ draws | 108 lines, 10 boxes |
| RENDER · navmesh | ✅ draws | +524k triangles (2 `InstancedMesh`) |
| RENDER · spatial grid | ✅ draws | 2 lines |
| RENDER · light gizmos | ✅ draws | 720 lines (5 wireframe spheres) |
| RENDER · camera frustum | ✅ draws | 1 line |
| RENDER · player hitbox | ✅ draws | capsule + head marker + ground plumb line |
| SIM · gravity scale | ✅ works | `physicsSystem.gravity.y` −24 → −6 at 0.25x |
| SIM · time scale / pause | ✅ works | `getGameLoopStats().timeScale` 0.25, pause 0↔1 |
| SIM · frame step | ✅ works | queues deterministic 1/60s steps |
| VENDOR · visit | ✅ works | teleports to vendor XZ, shop opens |
| VENDOR · gold | ✅ works | grant +1000 → 1500, spend −300 → 1200; vendors display 1200 |
| CHEATS · noclip | ⚠️ partial | camera fly works, body gravity does not |
| STRESS · 1 000 | ✅ works | 1 138 ms, ~55 FPS |
| STRESS · 10 000 | ✅ works | 9.0 s headless |

### Known gaps

**Gold is inert — FIXED 2026-09-28.** Root cause was two bugs in `InventoryGridManager`, not in the panel:

1. `_fetchCatalog()` called `res.json()` on the dev server's `index.html`. `historyApiFallback: true` returns HTML with **HTTP 200** and `text/html`, so the status check passed, the parse threw, and the `catch` swallowed it. The catalog stayed **empty**, which broke *every* offline item add, not just gold.
2. `addItemLocal()` early-returned on a null inventory, so the Aurelia gold economy failed whenever the grid had not been initialised yet — the caller could not distinguish "not initialised" from "bag full".

Fixed by gating `_fetchCatalog` on the JSON content type, seeding the full `FALLBACK_ITEM_CATALOG` up front (`_seedFallbackCatalog`), and materialising an empty offline inventory on demand in `addItemLocal`. `giveItem` already had this on-demand materialisation; `addItemLocal` now matches it.

**Noclip cannot zero body gravity.** `physicsSystem.getBodyIds()` returns an empty array in a local session — the local player entity has no physics body at all, so `applyNoclip` takes its warn branch ("player has no physics body"). Camera fly mode still engages, and the global `setGravityScale` cheat still works. This is a bootstrap gap: nothing registers a body for the local player, not a panel bug. It is deliberate that this was left alone — player physics is server-authoritative in multiplayer, so wiring a local body in is a design decision, not a typo fix.

**God mode tops up rather than bypasses.** It calls `health.setHp()` whenever HP drops, which is correct behaviour but means damage events still fire — useful for testing, but it is not true invulnerability.

**Free:** <kbd>F5</kbd>, <kbd>F7</kbd>, <kbd>Ctrl+Shift+D</kbd>

The panel originally defaulted to `F1` and was invisible because `DebugManager` handled the same key — the dashboard painted over it. This map now lives in code as `ADMIN_HOTKEYS` in `AdminPanelUI.ts`. **Adding a debug overlay? Add it here too.**

---

## ⚠️ Registry id collisions

**`dummyEnemySystem` is not the real enemy system.**

`RuntimeAuxiliaryAssembly` registers an *update-only shim* under that id:

```js
dummyEnemySystem: { update: (dt) => { if (!isEngineInPlayMode()) return; real.update(dt) } }
```

It shares the same container as `Engine.registerRuntimeSystem` (`bindRuntimeRegistry` re-points the `1-kernel/core` envelope at the engine's kernel registry), and `register()` performs a **silent `upsertSystem`** — no warning, no force check. The assembly is constructed late in bootstrap, so it **clobbers** anything registered earlier under that id.

Consequences:
- The real system is published as **`enemyRuntime`**.
- The admin panel resolves it by **capability**, not by id: it probes candidates for `typeof s.getActiveDummies === 'function'`. A refactor of `DummyEnemySystem` degrades the panel to "unavailable" instead of throwing every frame.
- `GameLaunchCoordinator.onExitPlayMode` now resolves the enemy system by **capability** (`getActiveDummies` + `clearAll`) instead of by id. It previously asked the registry for `dummyEnemySystem`, which is the update-only *shim* from `RuntimeAuxiliaryAssembly` — the shim has no `clearAll`, so `?.clearAll?.()` silently no-opped and every dummy survived the P cycle while the log claimed success.

**Rule:** a registry id does not imply a real instance. Probe for the method you need, and register under an id you own.

---

## Relationship to `DebugMenu`

Both exist and overlap. `DebugMenu` (F6) reaches for `window.__bootstrapState` and `globalThis.__dummyEnemySystem`; the admin panel resolves everything through the registry. When retiring F6, move `DEBUG_MENU_F6_GUIDE.md`'s remaining unique content here.

---

## ✅ Known gaps

Honest list — these are not bugs, they're unfinished:

- **Free-cam is a stub.** The toggle reports state but moves nothing. It needs a camera-authority mode in `LocalPlayerAuthorityCoordinator` (currently server-predicted). Cheaper alternative if you want it soon: a *noclip camera* — detach follow, drive from `PlayController` with Space/Shift — reuses existing movement instead of inventing an authority.
- **Tab C sliders can be stomped.** `VisualStyle._applyFog` rewrites `scene.fog` as a side effect of `configureFeatures()`. Any manual atmosphere change must run after it.
- **"Clear dropped items"** matches component names (`pickup` / `projectile` / `droppedItem`) that were inferred, not verified.
- **Menu-state vitals** read "not registered" until a game starts. Expected, not a fault.

---

## 🚀 Stress-test performance

Spawning 500 fully-meshed enemies used to take **57 000 ms**. It now takes **530 ms** — a 100x improvement, from four independent causes.

| Cause | Fix |
|---|---|
| `StateManager.set()` deep-cloned and re-froze the **entire state tree** on every key write. An entity spawn writes 13 keys, so 500 enemies caused 6 500 full-tree clones. | Added `StateManager.setMany()` — one clone, N writes, one freeze, one notify. Batched through `HealthSystem.registerBatch()` and `Transform.registerEntities()`. |
| `EntityManager.createEntity` fanned out to both state-backed registries, ~30 ms/entity. | Added `createDetachedEntity()` for headless spawns, which skips `transformSystem`/`sceneGraph` registration entirely. |
| Boid separation scanned **all** live positions per enemy — O(n²), 71.5 ms/frame at 1 000. | Replaced with a separation spatial hash (0.95 m cells, 3×3 neighbourhood query). |
| Every active enemy ran its own 0.45–0.6 s A* timer, unsynchronised — ~2 000 `findPath`/sec at 1 000 enemies. | Capped at `maxPathRequestsPerFrame = 24`; overflow retries next frame via `pathRefreshTimer = 0`. |

### Measured results

| Count | Result |
|---|---|
| 500 (full fidelity) | 57 000 ms → **530 ms** |
| 1 000 | frozen → **1 138 ms**, ~55 FPS |
| 10 000 (headless) | **9.0 s** |
| Update loop @ 1 000 | 71.5 ms → **5.1 ms** |
| Update loop @ 5 000 | **12.9 ms** |

`KernelMovementIntegration.maxEntities` and `commandCapacity` were raised from 2 048 / 4 096 to **65 536**. They were silently dropping entities past the limit — see the stress-testing section above for why that matters.
