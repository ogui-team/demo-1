# Plan — Robust model spawn/preview pipeline (rework, not patches)

## Root causes (verified)
1. **Hover → 404.** `GridSpawnLibrary.startHoverAnimation` (L1197) rebuilds the preview
   via `buildRenderDataPreview` → `RenderDataPreview.ts:178`: `if (!hasLoadedGltfModel(key))
   return create404Placeholder()`. `hasLoadedGltfModel` is `cache.has(key)`, and the world
   cache is an **LRU 32**. A card that rendered the real model gets **evicted**; on hover the
   re-resolve sees "not loaded" → 404. The card and the hover resolve the SAME key through an
   evictable cache, so the hover can disagree with the card.
3. **Dangling keys look buggy.** `barrel_rust` has **no `.glb`, no manifest row, no template**
  (grep: not in `props/*.json`, `props/*.ts`, or `models/`). The preview shows the 404 slab /
   procedural stand-in, which reads as "a buggy model" instead of "this asset is missing".
4. **Per-key parse** (the lag) — the parse-once cache was reverted for stability; the lag is
   the price. The rework must not reintroduce the shared-geometry lifetime bug.

## The rework — one resolution rule, three states, a non-evicting preview cache

### A. One resolution function (single source of truth)
`resolveModel(key): { state: 'loaded', object } | { state: 'loading' } | { state: 'missing' }`
in `GltfModelCache` (or a thin `modelResolution.ts`):
- `loaded` — a prototype exists (world cache) → clone.
- `loading` — a load is in flight / never tried with a file behind it.
- `missing` — **no `.glb` AND no procedural template** (use `hasAsset`/`hasModelTemplate`) →
  terminal, never retried, no 404 flicker.
Card, hover, Inspector, and the world all call THIS. No second "which body is this key".

### B. Non-evicting preview cache (kills hover 404)
`previewModelCache: Map<key, {object, clips}>` — a **separate** cache for previews that loads
via `loadGltfModel` and **holds** the prototype (no LRU eviction). Card + hover read it:
- First render: `loading` → wait frame; on settle → real model.
- Hover: the prototype is resident → real model, never 404.
- Bounded by the library size (hundreds), not the world's 32.

### C. Three-state preview (kills "buggy model")
`buildRenderDataPreview` uses `resolveModel`:
- `loaded` → the model.
- `loading` → the red 404 **wait** frame (existing) + subscribe.
- `missing` → a distinct **grey "missing asset" glyph** (not the red 404, not a procedural
  stand-in) + log the key once. `barrel_rust` then reads as "missing", not "buggy".

### D. On-the-fly / procedural models
`resolveModel` returns `loaded` (procedural) when a template exists → previews and spawns are
uniform. No special case.

### E. Cleanup
`clearGltfModelCache` also clears `previewModelCache`; previews own their clones (dispose on
clear), never the shared master (there is no master — per-key parse).

## In-scope files
- `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts` (add `resolveModel` + `previewModelCache` + `getPreviewModel`).
- `client/src/4-runtime/ui/preview/RenderDataPreview.ts` (three-state `buildRenderDataPreview`, "missing" glyph).
- `client/src/4-runtime/ui/docking/GridSpawnLibrary.ts` (hover uses `getPreviewModel`, not `buildRenderDataPreview` re-resolve).
- `client/src/4-runtime/ui/docking/ModelBrowserPanel.ts` + `InspectorPanel.ts` (use `resolveModel`).
- New test `test/client/assets/ModelResolution.test.ts` (loaded/loading/missing; preview cache not evicted).

## Acceptance
- Hovering a card never flips a loaded model to 404 (preview cache resident).
- A dangling key (`barrel_rust`) shows a "missing" glyph + one log, not a buggy/404 slab.
- `npx vitest … ModelResolution.test.ts` green + type-check + validate:architecture.

## Out of scope
- Re-introducing the parse-once cache (stability first).
- CSG / new content.

## Open follow-up
- `barrel_rust`: decide add a model or keep as a deliberate "missing" example.