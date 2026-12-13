# Launch Time Improvement — Sprint Plan

**Target:** Reduce time-to-main-menu for the browser client
**Version:** v0.3.2
**Date:** 2026-11-02
**Architecture:** Browser-based Three.js game, webpack 5 + ts-loader, TypeScript strict

## Decision: No Rust

Rust/WASM was considered (Epic Games launcher uses Rust natively), but rejected for this product:

- This is a **browser game**, not a native desktop launcher. Rust compiles to WASM here, which adds toolchain complexity without addressing the real bottlenecks.
- The launch bottleneck is **bundle size, asset count (106 GLB files), and main-thread world generation** — none of which Rust fixes in this architecture.
- `@dimforge/rapier3d-compat` already brings Rust physics via WASM where needed.

Focus is on webpack/TypeScript/asset optimizations that fit the existing architecture.

---

## Milestone 1 — Launch Time Audit & Bundle Analysis (PENDING)

**Goal:** Establish a baseline and identify the largest contributors to launch time.

### Tasks
1. Run production build with bundle analysis:
   ```bash
   ANALYZE_BUNDLE=true npm run build:client:prod
   ```
2. Open `client/dist/stats.html` (webpack-bundle-analyzer) and record:
   - Total bundle size (bootloader.js + all chunks)
   - Entry point composition (what's in `bootloader.ts` vs lazy-loaded)
   - Largest modules/libraries
   - Duplicate or dead code
3. Count asset requests: 106 `.glb` files in `client/public/assets/models/` — each is a separate HTTP request.
4. Measure current time-to-main-menu using `validate:reload-time`:
   ```bash
   npm run validate:reload-time
   ```
5. Record baseline numbers in this document.

### Acceptance
- Baseline bundle size, chunk count, and asset request count documented.
- `validate:reload-time` passes (current baseline).

---

## Milestone 2 — Code Split: Menu Bundle vs Game Bundle (PENDING)

**Goal:** Load only the main menu code initially; lazy-load the game world on "Play" click.

### Current state
- Single entry: `client/src/bootloader.ts` — everything bundled together.
- The menu and the full game engine (Three.js scene, Aurelia builder, pack systems, multiplayer client) all load before the menu shows.

### Plan
1. Split `bootloader.ts` into:
   - `bootloader.menu.ts` — menu UI, input, settings, server browser (minimal deps).
   - `bootloader.game.ts` — Three.js renderer, world builder, Aurelia systems, network sync (lazy-loaded).
2. Use dynamic `import()` for the game bundle, triggered when the player clicks "Play".
3. Ensure shared code (contracts, constants, utils) is extracted into a shared chunk via `splitChunks`.
4. Verify the menu renders without Three.js being parsed/evaluated.

### Files likely to touch
- `client/src/bootloader.ts` → split into menu + game entry points
- `client/webpack.config.js` — add second entry point, tune `splitChunks`
- `client/src/4-runtime/ui/MainMenu.ts` — trigger dynamic import on Play

### Acceptance
- Menu bundle is significantly smaller than the full bundle.
- Time-to-first-paint (menu visible) improves measurably.
- `npm run type-check` passes.
- `npm run validate:architecture` passes (no layer violations from splitting).

---

## Milestone 3 — Asset Bundling & Compression (PENDING)

**Goal:** Reduce HTTP requests and transfer size for the 106 GLB model files.

### Current state
- 106 individual `.glb` files in `client/public/assets/models/`, each a separate HTTP request.
- No compression beyond what the browser/server provides.

### Plan
1. Bundle GLBs into fewer packages (e.g., by biome or category) using `gltfpack` or similar.
2. Apply Draco mesh compression to reduce geometry size.
3. Consider meshopt compression for faster decode.
4. Ensure `CopyPublicAssetsPlugin` emits the bundled assets correctly.
5. Update asset loading paths in the world builder to reference bundled files.

### Files likely to touch
- `client/webpack.config.js` — `CopyPublicAssetsPlugin` configuration
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` — asset references
- `client/public/assets/models/` — rebundle GLBs

### Acceptance
- HTTP requests for models reduced from 106 to a small number (target: <10).
- Total model transfer size reduced (target: >30% smaller).
- All models still load correctly in the live game.

---

## Milestone 4 — Web Worker for World Generation (PENDING)

**Goal:** Keep the main thread free during Aurelia world generation so the menu stays responsive.

### Current state
- `AureliaFrontierWorldBuilder.ts` generates terrain, props, roads, and instanced meshes on the main thread.
- This blocks the main thread and delays time-to-interactive.

### Plan
1. Move terrain heightfield sampling and prop placement logic into a Web Worker (`client/src/workers/`).
2. The worker returns serialized data (positions, types, transforms) — not Three.js objects (which can't cross the worker boundary).
3. Main thread receives the data and builds Three.js meshes.
4. Follow the existing worker pattern in `client/src/workers/ChunkSeedWorker.ts`.
5. Use `tsconfig.worker.json` for the worker's TypeScript config.

### Files likely to touch
- `client/src/workers/AureliaWorldWorker.ts` (new)
- `client/webpack.config.js` — worker rule already exists for `src/workers/`
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts` — delegate to worker

### Acceptance
- World generation does not block the main thread.
- Menu remains interactive (60 FPS) while world loads.
- No regressions in world correctness (terrain, props, spawn points all correct).

---

## Milestone 5 — Measure & Validate (PENDING)

**Goal:** Confirm launch time improvements and ensure no regressions.

### Tasks
1. Re-run `ANALYZE_BUNDLE=true npm run build:client:prod` and compare bundle sizes.
2. Re-run `npm run validate:reload-time` and compare against baseline.
3. Run full validation gate:
   ```bash
   npm run type-check
   npm run validate:architecture
   npm run validate:doctrine
   npx vitest run --config test/vitest.config.ts
   ```
4. Live playtest: open main menu, verify it loads quickly and all UI works.
5. Document final numbers vs baseline.

### Acceptance
- Time-to-main-menu improved vs baseline (target: >30% faster).
- All validation checks pass.
- No test regressions.

---

## Success Metrics (to be filled in during Milestone 1)

| Metric | Baseline | Target | Actual |
|--------|----------|--------|--------|
| Total bundle size | TBD | -30% | |
| Menu bundle size | TBD | -60% | |
| HTTP requests (models) | 106 | <10 | |
| Time-to-main-menu | TBD | -30% | |
| Cold build time | ~1 min | <1 min | |

---

## Notes

- **Do not add Rust.** The complexity cost outweighs the benefit for a browser game.
- **Future-proof:** Code splitting and asset bundling create a foundation for adding more content without linearly increasing launch time.
- **Worker boundary:** Only serializable data crosses the worker/main thread boundary. Three.js objects stay on the main thread.
- **Cache:** webpack filesystem cache is already configured — warm rebuilds are <2 s. Don't break the `sourceTreeVersion` cache key when restructuring.
