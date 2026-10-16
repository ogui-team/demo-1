# Session Handoff — 2026-10-03

Paste everything below the line into a new session.

---

## ENVIRONMENT RULES (read first — these are hard constraints)

1. **TERMINAL IS UNAVAILABLE.** Never call `run_in_terminal`,
   `create_and_run_task`, or `run_task` — not even "safe" ones like vitest or npm
   scripts. Do not apologize repeatedly; just use `get_errors`, file tools, and the
   integrated browser. Anything needing a generated artifact must self-seed on
   first run.
2. **`get_errors` does NOT check the webpack/bundler.** It reports duplicate
   `const` declarations in a module as CLEAN. Only the dev-server overlay or a
   real build catches those. When the overlay appears, read the FIRST parse
   error's line number and go look at that line.
3. **Another agent owns `client/src/2-systems/render/cinematic/FlythroughCameraSystem.ts`**
   (benchmark flythrough). Do not edit it. If it breaks the build, wait or work
   around it — do not "fix" it.
4. **Other agents edit files concurrently.** The page hot-reloads constantly and
   clears selection/scene state. Re-select and re-place inside the SAME
   `page.evaluate` block as the measurement, or the probe measures nothing and
   reads like "the fix failed".
5. **`.kilo/worktrees/*` are other agents' copies of the codebase.** Always pass
   `includePattern: 'client/src/**'` when grepping, or you will read their stale
   duplicates and conclude the wrong thing.
6. **`historyApiFallback: true`** — any unknown path returns index.html with HTTP
   200 `text/html`. Any `fetch` + `res.json()` must gate on
   `content-type.includes('application/json')` and must not swallow the parse
   error in a bare `catch {}`.
7. **Canvas-rendered menus ignore synthetic clicks.** `dispatchEvent('click')`
   and Playwright `.click()` do nothing. Only `page.mouse.click(x, y)` on a
   measured bounding box works.
8. **Never measure a saturated frame loop with rAF** — it stops firing and the
   probe times out, reading as "the page hung". Call the update function directly
   in a loop instead.

## REPO-SPECIFIC ARCHITECTURE

- Layers: `0-foundation` < `1-kernel` < `2-systems` < `3-network` < `4-runtime`.
  `client/src/assets/` is layer-null. Enforced by
  `scripts/validate-layer-boundaries.mjs`.
- Three.js r0.152, webpack 5 + ts-loader. **Zero model files** — every model is a
  procedurally built `THREE.Group`.
- `InputContext = 'editor' | 'game' | 'ui'`.
- `AssetRegistry.registerModelTemplate` is idempotent; `resolveTemplate` checks
  templates BEFORE `AssetLoader`, so procedural templates always beat `.glb`.
- Style rule: `MeshLambertMaterial` + `flatShading` for all structural geometry
  (`assets/models/shared.ts`). Enemies are the deliberate exception
  (`MeshPhongMaterial`) because hit-flash needs per-variant emissive.

## RELEVANT MEMORY FILES

Read these — they contain verified findings and hard-won traps:

- `/memories/repo/editor-gizmo-and-preview-bugs-2026-10-03.md`
- `/memories/repo/composite-prefab-color-overwrite-2026-10-03.md`
- `/memories/repo/spawn-library-category-collapse.md`
- `/memories/repo/editor-spawn-systems-and-dead-tools.md`
- `/memories/repo/editor-polish-and-concurrent-build-break.md`
- `/memories/user/patterns.md` and the debugging-patterns section of user memory

## WHAT IS DONE AND VERIFIED

| Item | Evidence |
|---|---|
| Generated tileable surface textures (`client/src/2-systems/render/textures/SurfaceTextureLibrary.ts`) — 9 families, seamless, cached, name-derived via `resolveSurfaceFamily` | user confirmed "assets look better"; `get_errors` clean |
| Composite prefab colour overwrite fixed — `EntityRenderer.applyMaterialSettings` was stamping `data.color` onto every mesh, flattening 6 authored part colours to one swatch | verified live: 6 meshes / 4 distinct colours matching prefab |
| Editor flycam no longer falls through terrain — `EDITOR_MIN_FLYCAM_Y = -2` clamp in `EditorController.update` | verified live: 3.15 → clamped at exactly -2 |
| Spawn library re-categorised — 12 source categories, prefix rules longest-first, glyphs for set-piece vs decoration | verified live: bar reads All(180) Primitives(7) Structures(42) Props(49) Foliage(6) Enemies(24) FX(23) Pickups(22) Spawns(5) Logic(2) |
| Selection bounding box follows the object — `BoxHelper.update()` is a silent no-op because `helper.box` is `undefined` in this three build; now writes corner vertices directly | verified live: x=0/15/-33 tracked exactly |
| Toolbar hidden in editor, physgun out of hotbar, tabs reordered (Spawn Library / Models / Systems), Systems panel collapsed, editor default map has terrain + props | `get_errors` clean |

## CODE-COMPLETE BUT NOT YET VERIFIED — VERIFY THESE FIRST

The build was down (other agent) when these were written. Each is `get_errors`
clean but has NOT been confirmed in the browser.

1. **Rotate gizmo** — `GizmoSystem.applyRotation`. Two compounding bugs fixed:
   `worldDelta` is CUMULATIVE (offset from drag start) but was being
   premultiplied onto the live gizmo quaternion every frame; now `copy()`
   (absolute). Also removed `rotationBase` / `dragStartRotation`, which were
   captured every drag, never read, and whose docblock falsely claimed to
   guarantee stability.
   **How to verify:** select an object, press `E`, drag the rotate ring. The
   handle must stay glued to the object and the object must settle where the
   cursor points. Drive `gizmoSystem.applyRotation(worldDelta)` directly if
   simulating.

2. **ObjectBehavior Rotate/Fire/Damage Zone** — `ObjectBehaviorRuntimeSystem`.
   `init` scanned entities ONCE at boot with no `onEntityCreated` /
   `onEntityUpdated`, so anything placed or edited in the editor was never
   tracked. Both hooks are now subscribed; `trackEntity` refreshes `effects` on an
   existing entry while PRESERVING `runtime` (spin angle + burn elapsed) so an
   inspector tweak does not snap the object or restart a burn timer.
   **How to verify:** `registry.get('objectBehaviorSystem')` returns the ADAPTER
   `{ update, getTrackedObjectCount }`, NOT the class. Call
   `entry.system.getTrackedObjectCount()` — if it is 0, the system still has no
   entityManager. Then `entry.system.update(1/60)` x60 and check the entity's
   `getRotation().y` changed by ~180 deg for `speedDegPerSec: 180`.
   NOTE: `bootstrapRuntime` (which constructs this system) only runs when
   Freeplay mode is selected — confirm you are on that path.

3. **Model browser "no preview" cards** — `AssetLoader`'s registry holds
   `kind: 'gltf' | 'texture' | 'object3d'`; `listRegisteredAssets()` flattened
   all of them, so every TEXTURE became a model card that can never preview.
   `RegisteredAssetInfo` now carries `kind?` and `ModelBrowserPanel.reload`
   filters to `template | glltf | object3d`.
   **How to verify:** open the Models tab; no card should say "no preview" or
   "empty (0 meshes)" for a texture key.

## NOT STARTED

1. **Animated rising bubble VFX** — `createToxicBubble` in
   `client/src/assets/models/fx.ts` places 7 spheres at fixed positions with
   `bubble.position.set(..., 0.2 + i * 0.24, ...)` and they NEVER MOVE. The
   comment says "the upward motion is the whole character", so the model lies
   about its own intent. There is no animation system for procedural model parts.
   `ObjectEffect` supports `rotate` / `burn` / `damageZone` but has nothing for
   rise-and-disappear. Bubbles should rise, scale/fade near the top, and loop.
   Consider adding an `orbit`/`rise` effect kind to `ObjectEffect` rather than
   hardcoding motion in the builder — so it is data-driven like the rest, and
   reusable by `fx_swamp_fog`, spores, embers, etc.

2. **Prop lighting correctness pass** — user reported "some props don't seem to
   have proper lighting". NOT YET INVESTIGATED AT ALL. Check whether this is
   another instance of the overwrite pattern that caused the colour bugs
   (something later stomping a builder's correct values).

3. **WoW-style paper doll inventory** — character model centred, equipment slots
   around it, inventory grid to the right. User asked for this early in the
   session; still untouched.

## KNOWN ISSUE NOT FIXED (flagged to user, awaiting decision)

**`EditorAuthorityCoordinator` duplicates the prefab→renderData mapping inline**
(~line 180 of `client/src/4-runtime/runtime/EditorAuthorityCoordinator.ts`):

```ts
const renderData = prefab?.compositeMesh
  ? { meshType: 'composite', color: prefab?.color ?? 0xffffff,
      geometry: { compositeParts: prefab.compositeMesh } }
  : prefab?.assetKey ? {...} : {...};
```

This bypasses `PrefabSystem.toSpawnDef`, so every fix made to `toSpawnDef`
(surface textures, colour) does NOT reach it. This is why the editor and the
gameplay path kept disagreeing. It should call `prefabSystem.create()` instead.
NOT DONE because it has undo/serialization implications — the user was told and
has not yet answered.

## THE RECURRING BUG SHAPE — recognise it

Three of today's bugs were the same shape: **a builder did the right thing, and a
later pass silently undid it, with no error.**

- composite part colours → flattened by `applyMaterialSettings`
- selection box → `BoxHelper.update()` no-op, frozen silently
- gizmo quaternion → `premultiply` compounding every frame

When a builder produces per-child or per-frame values, always check whether
something later collapses them to one parent value or applies them
incrementally. The tell is: **entity/component data is provably correct while
the scene graph is uniformly wrong.** That divergence is the diagnostic.

Also: a `catch-all return` in a classifier is a black hole, not a fallback
(`GridSpawnLibrary.normalizeCategory` returned `'whitebox'` for everything it did
not recognise, filing 24 enemies + 23 FX as throwaway blockout).

And: a field whose docblock asserts a guarantee the code does not provide is
worse than no field — `rotationBase` claimed "rotation delta is stable across all
frames" while never being read.

## FIRST ACTIONS FOR THE NEW SESSION

1. Read the memory files listed above.
2. Check whether the build is green (the flythrough owner may still be mid-edit).
3. Verify items 1-3 under "CODE-COMPLETE BUT NOT YET VERIFIED".
4. Then pick up "NOT STARTED" — suggest the bubble VFX first, since the user
   explicitly asked for it and it is self-contained.