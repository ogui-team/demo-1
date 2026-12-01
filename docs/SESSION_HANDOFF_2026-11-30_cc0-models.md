# Session Handover — 2026-11-30 — CC0 models, model pipeline rework, editor robustness

## TL;DR
We built a **generic CC0 model import pipeline** and imported 3 packs (biome, cc0, avramania, blendswap). We reworked the **model preview/spawn resolution** (one `resolveModel` rule + non-evicting preview cache). We fixed a long chain of editor bugs (packer, skybox placement, culling, rebind, doors, white materials, geometry). **One open bug remains: clicking a placed model makes it vanish** — the obvious paths are ruled out (see §6).

> The "90k+ lines" in the worktree are `experiments/curious-agent/**` (an LLM harness), **not engine code**. The engine is `client/src/**`.

---

## 1. What was built

### 1a. Generic model-import harness
- `scripts/import-models.mjs` — point at any folder (`.glb`, or `.blend` via the `bpy` venv) → decimate/scale → measure with the REAL loader → emit `props/<pack>_manifest.json` + `props/<pack>Assets.ts` + `prefabs/<pack>_prefabs.ts`, append to `packs.json`, regenerate `packRegistry.ts`, repack `all_models.glb`. **Future packs = one command, zero code edits.**
- `scripts/blend-to-glb.py` — headless `.blend` → `.glb` (bpy venv `.venv-blend`, Python 3.11; `bpy` 5.0.1). `--tris N` (ratio = N/current; `999999999` = no decimation), `--height H` (uniform scale to H metres, base at 0).
- `scripts/pack-models.mjs` — merges per-key `.glb` into `all_models.glb`. Fixed: (a) offset `prim.material` (white-parts bug), (b) carry `extensionsUsed`/`extensionsRequired` (packed file failed to parse), (c) wrap ALL source roots under one node named the key (multi-root Blender exports no longer lose their mesh).
- `client/src/assets/packRegistry.ts` (generated) + `packs.json` — the generic registry the engine iterates (`models/index.ts`, `prefabs/index.ts`), so new packs need no code edit.

### 1b. Packs imported
- **biome** (106 tropical-horror props, pre-existing).
- **cc0** (12 Quaternius props: arch door, banner, barrel, chest, cobweb, horse statue, pedestal, tables, torch, trap door, wall).
- **avramania** (203 CC0 low-poly props, all 9 categories; keys `mdvl_*`).
- **blendswap** (6 Gorgious CC0 medieval: `castle_aujac`, `medieval_church_interior`, `medieval_house_001/005/009`, `windmill`; keys `castle_*`/`medieval_*`/`windmill`).
- Spawn-library folders: **Avramania** (`mdvl_*`) and **Medieval** (`castle_*`/`medieval_*`/`windmill`) in `GridSpawnLibrary.ts` `LIBRARY_PACKS`. Model browser groups by `blendswap`/`avramania` category.

### 1c. Model preview/spawn rework (robustness)
- `GltfModelCache.resolveModel(key)` → `loaded | loading | missing` (missing = no `.glb` AND no procedural template) — THE one rule used by card, hover, inspector, browser, world.
- `GltfModelCache.getPreviewModel(key)` — a **NON-EVICTING** preview cache (the world cache is LRU; previews hold their prototype) → a loaded card never flips to 404 on hover.
- `RenderDataPreview.buildRenderDataPreview` — three-state: loaded → model, loading → red 404 wait, missing → grey **MISSING** glyph + one log (dangling keys no longer read as "buggy").

---

## 2. Key files
- Pipeline: `scripts/import-models.mjs`, `scripts/blend-to-glb.py`, `scripts/pack-models.mjs`.
- Model resolution: `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts`.
- Preview: `client/src/4-runtime/ui/preview/RenderDataPreview.ts`.
- Spawn library: `client/src/4-runtime/ui/docking/GridSpawnLibrary.ts`.
- Placement: `client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts`.
- Culling: `client/src/2-systems/gameplay/systems/rendering/CullingSystem.ts`.
- Render/rebind: `client/src/2-systems/render/EntityRenderer.ts`.
- Doors: `client/src/2-systems/gameplay/systems/world/DoorRuntimeSystem.ts`, `.../components/InteractableComponent.ts`.
- Prefabs: `client/src/assets/prefabs/{cc0,avramania,blendswap}_prefabs.ts`, `.../props/{cc0,avramania,blendswap}_manifest.json`, `.../props/{...}Assets.ts`.
- Tests: `test/client/assets/{Cc0AssetPack,PackModels.roundtrip,ModelResolution}.test.ts`, `test/client/engine/gameplay/systems/{PickupSystem.doorCooldown,DoorRuntimeSystem.frame}.test.ts`.

---

## 3. Fixes landed (thematic)
- **Packer**: `prim.material` offset (white parts); `extensionsUsed` union (packed file parse fail); multi-root wrap (Blender exports); `--manifest` arg.
- **Skybox placement** (`PrefabPlacementSystem.isPlacementSurface`): reject `entityType === 'skybox'` (the 12000×400×12000 box top = y270 = "+270 in the sky").
- **Doors**: `interactable` on CC0 doors (E prompt); per-door cooldown (`PickupSystem` gates on `door.cooldownMs`, not the player); `e.repeat` guard (key auto-repeat); directional push (opens away from player) to `maxAngle`; door frame generator (`door.frame`); wall opening core (`wallOpening.ts` + `WallOpeningSystem`).
- **Culling**: scale the cull sphere by world scale (scaled-model pop); **never cull `editorPlacement` entities** (placed models vanished).
- **Rebind** (`EntityRenderer.rebindSceneMeshes`): reset `visible=true` on P-cycle clones (stuck culled).
- **Materials**: patch materials with no baseColor → neutral (white `WOOD`).
- **Geometry**: restored originals (the ratio 0.02–0.06 simplify punched holes).

---

## 4. How to run / verify
```
npm run dev:client            # or: npm --prefix client run dev
npm run type-check
npm run validate:architecture
npx vitest run --config test/vitest.config.ts test/client/assets/PackModels.roundtrip.test.ts
```
- Rebuild pack: `node scripts/pack-models.mjs --manifest=…/cc0_manifest.json --manifest=…/avramania_manifest.json --manifest=…/blendswap_manifest.json`
- Import a pack: `node scripts/import-models.mjs --src <folder> --pack <name>`
- `.blend` convert: `.venv-blend/Scripts/python.exe scripts/blend-to-glb.py -- <in.blend> <out.glb> --tris 999999999 --height H`

---

## 5. Traps / gotchas
- `pack-models.mjs` ALWAYS includes the default biome manifest — pass only non-biome packs (passing biome double-packs).
- `GltfModelCache` parse is per-key (parse-once cache was reverted for stability — it caused freezes).
- `MAX_CACHED_MODELS = 32`; previews use a separate non-evicting cache.
- Decimation: ratio < ~0.1 punches holes in detailed scans — use ~0.5–0.7 for lofi, or 1.0 for none.
- `all_models.glb` is ~33 MB (no decimation). Lofi pass (mild) is a follow-up.
- Multi-agent tree: stage only your files; the tree is dirty with `experiments/curious-agent/**`.

---

## 6. OPEN BUG (the #1 to fix)
**Placing a model, then clicking it again, makes it vanish.** Ruled out:
- Selection (`SelectionSystem.handlePointerDown` → `toggleEntity`) is non-destructive (select/deselect only).
- Placement is drag/drop + `EDITOR_SPAWN_PREFAB` (creates a new entity, removes none).
- Cull skips `editorPlacement`.
- Authority offline (no send).
- No fixed `entityId` collision.

Remaining suspects: **render-window / entityRoot offset** (`EntityRootOriginOffset`), **scene serialization / re-sync**, or a **double-click** handler. Need the exact repro: click the placed model in the viewport vs the card; instant vs next-frame.

## 7. Next steps
1. Fix §6 (the vanish).
2. Optional: mild lofi decimation pass (ratio ~0.5–0.6) on blendswap + avramania.
3. Optional: per-file/streaming instead of one 33 MB `all_models.glb`.
4. Commit/merge (lead), write handover.