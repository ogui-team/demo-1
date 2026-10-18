# PS2-Era Engine Upgrade Plan

## Goal

Move this procedural, PS1-flavoured browser engine one era forward to a PS2-era look and feel, while keeping every model a built `THREE.Group` (no asset files, small downloads) and honouring the existing non-negotiables (Lambert + `flatShading` on structural geometry, server authority, layer order, floating origin).

This is a multi-phase program, not a single change. Phase 1 is the concrete implementation target; later phases are a sequenced roadmap. Each phase is independently shippable and gated by `npm run type-check`, `npm run validate:architecture`, and the relevant vitest suites.

## Constraints (non-negotiable, carried from AGENTS.md)

- Structural geometry stays `MeshLambertMaterial` + `flatShading: true`. Visual richness comes from textures, vertex color, emissive, geometry layering, and lighting — never from swapping to PBR on structural meshes.
- Enemies remain the only `MeshPhongMaterial` exception (hit-flash emissive).
- Layer order `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime` is machine-enforced; no widening.
- No system-access globals; take systems from the handed context.
- Server owns authoritative state; client reads snapshots and sends intents.
- Floating origin (`RenderOriginShift`) compliance in all new render code.
- Culling/shadow budgets preserved; global camera-following sun model preserved unless deliberately replaced.
- Terrain heightfield stays the single source of truth; visual-only displacement must be clearly separated.
- Determinism: no `Math.random()` in simulation/render paths; use seeded `lcg` / the determinism shim.
- Disposal: every new listener, node, subscription, GPU resource registers teardown.
- Root keeps exactly one overview markdown (`ENGINE_OVERVIEW.md`); new detail goes to `docs/`.

## What "PS2 era" means in this engine

PS2 (2000–2006) is the bridge between PS1's retro look and modern PBR. In this engine's terms that means, concretely:

1. **Materials (vertex AO)**: PS2 masterpieces (Jak & Daxter, Ratchet & Clank, Shadow of the Colossus) rarely used dynamic point lights for environments. Their signature soft, grounded look came from precomputed vertex ambient occlusion (Vertex AO) and corner darkening. Since all geometry is built procedurally as `THREE.Group` meshes, calculate vertex AO mathematically during mesh generation (raycast inward against adjacent primitives, or darken vertices close to the ground, under roof eaves, in crevasses) and bake directly into `geometry.attributes.color`. Zero runtime shader cost: works natively with `MeshLambertMaterial({ vertexColors: true, flatShading: true })`. Grounds buildings and terrain far better than point lights. Add a "Procedural Vertex AO pass in environment/Aurelia builder primitives" to Phase 1.
2. **Lighting**: keep the global camera-following sun, but add budgeted accent lights. CRITICAL: Three.js forward rendering evaluates every active `PointLight` across materials; exceeding 4–8 lights causes shader recompilations or blows uniform budgets on mobile/laptops. Strict cap: max 4 active dynamic accent lights in the frustum at any time, promoted by distance/luminance sorting (nearest/brightest lanterns/torches). For windows or distant lanterns, use emissive geometry + vertex color tinting instead of real `PointLight` instances.
3. **Contact shadows**: implement as simple concentric quad meshes with `depthWrite = false`, negative polygon offset, and local-space vertex positioning anchored directly to the root visual group of the entity/prop — NOT complex decals. This avoids z-fighting on flat-shaded terrain and drift during `RenderOriginShift`.
3. **Model fidelity**: higher-poly procedural models (more primitives, more layered detail), simple skeletal/animated meshes where cheap, LOD via instancing distance. Still `THREE.Group` of primitives — no files.
4. **Render look**: a new `ps2` look between `ps1` and `modern`: higher internal resolution (no heavy downscale), softer colour grading, subtle bloom on emissive accents, no Bayer dithering, light film grain. Keep `ps1`/`crunchy`/`modern` available.
5. **Gameplay feel**: animation state machines for characters, better camera (smoothing, collision), more responsive input. Lower priority; do after visuals.
6. **VFX/weather**: ambient particles (dust, pollen, embers), weather-driven visibility, richer day/night.

Explicitly out of scope for this program (future leaps): PBR materials, real normal maps, cascaded shadow maps unless measured, skeletal animation beyond simple bone rigs, asset-file pipelines, multiplayer protocol changes.

## Phase 0 — Baseline Capture and Budgets

Tasks:
1. Run browser harness + FPS scorecard on Aurelia and the showcase scene to capture current frame time, shadow pass, cull pass, triangle count, draw calls.
2. Record screenshots at Crownspire, Verdant Deep, Willowmere, ocean boundary, and night for before/after comparison.
3. Define quality-tier defaults (low/medium/high) for the PS2 look: resolution scale, shadow map size, foliage density, prop LOD distance, post-processing toggles.
4. Add a "visual benchmark" scene entry if missing, reusing showcase infrastructure.

Validation:
- `npm run scorecard:fps`
- Browser harness output saved under `.artifacts/`
- No code changes except benchmark wiring.

## Phase 1 — Materials and Lighting (immediate target)

Tasks:
1. Add a `ps2` entry to `RenderLook` in `client/src/2-systems/render/world/CompositeLooks.ts`, with a fragment shader: high-resolution pass-through, warm-but-neutral grading, subtle bloom on bright pixels, light vignette, no dithering, no quantisation gate. Add `createLookMaterial` branch and uniform bag defaults.
2. Wire `ps2` through `PS1RenderingPipeline` (look switching already generic) and `SettingsPanel` (add `'ps2'` to `graphicsLook` union, cycle list, validation, description). Global default becomes `'ps2'` for new installs and existing players whose stored value is missing/invalid; returning players with an explicit stored choice keep it (migration rule: only reset when the value is not one of the known looks).
3. Add a procedural Vertex AO pass: a helper in `client/src/2-systems/render/` (e.g. `applyVertexAO(geometry, context)`) that darkens vertices near the ground, under roof eaves, and inside crevasses by writing `geometry.attributes.color`. Enable `vertexColors: true` on the Lambert materials used by environment builders. Zero runtime cost.
4. Extend `SurfaceTextureLibrary` with a "detail" pass: per-family micro-detail (scratches, wear, moss) layered at 2x frequency, controlled by a variant suffix, so PS2 surfaces read as weathered rather than flat. Keep 256px base; bump to 512 for `ground`/`stone` families only if budget allows.
5. Add an environment material factory in `client/src/2-systems/render/` that centralises: color tint, texture family/variant, emissive accents, vertex-color blending (AO), cast/receive shadow flags. Apply to Aurelia builder materials (walls, roofs, roads, fields, props).
6. Improve terrain vertex colors: biome-aware palettes (meadow, forest, cliff, snow, sand, seabed), slope-based rock blending, path wear near roads/settlements, moisture darkening in valleys. Visual only; collision heightfield untouched.
7. Lighting: implement `AccentLightPool` with a STRICT cap of 4 active dynamic `PointLight`s in the frustum at any time, promoted by distance/luminance sorting (nearest/brightest lanterns/torches). For windows/distant lanterns use emissive geometry + vertex color tinting instead of real light instances. Keep global sun as primary shadow caster.
8. Contact shadows: implement as simple concentric quad meshes with `depthWrite = false`, negative polygon offset, local-space vertex positioning anchored to the root visual group of the entity/prop. No complex decals.

Dependencies: Phase 0 budgets.

Validation:
- `npm run type-check`
- `npm run validate:architecture`
- `npm run validate:authority`
- Targeted vitest: `PS1RenderingPipeline.test.ts`, `SettingsPanel.test.ts`, Aurelia builder tests, terrain height parity tests.
- Browser harness FPS comparison before/after; shadow submission count must not regress beyond budget.

## Phase 2 — Model Fidelity

Tasks:
1. Author higher-poly procedural models: more primitives per model, layered detail (bevels, trim, secondary shapes). Keep `THREE.Group` of primitives; no files.
2. Add simple LOD: instanced props choose mesh variant by distance (near/mid/far). Reuse `AureliaInstancedProps` batching.
3. Add a cheap skeletal-ish animation for characters: boneless vertex-sway via per-frame matrix on limb groups (already partially present in motion code). No real skinning unless measured worthwhile.
4. Update `PrefabSystem.toSpawnDef` mapping only if new model keys are added; single owner rule preserved.

Validation: prefab spawn tests, culling tests, visual check.

## Phase 3 — Render Polish

Tasks:
1. Implement bloom for emissive accents in the `ps2` look (threshold + blur pass before composite) — budgeted, quality-gated.
2. Add subtle motion blur (camera-velocity based) behind quality tier, only on high.
3. Add depth-of-field only if measured affordable; otherwise skip.
4. Wire settings panel: look selector already exists; add bloom toggle that only enables under `ps2`/`modern`.

Validation: pipeline tests, settings tests, FPS.

## Phase 4 — Gameplay Feel

Tasks:
1. Animation state machines for player and mobs (idle/walk/run/attack/hit).
2. Camera smoothing and collision (no clipping into walls).
3. Input responsiveness (already mostly done via keybinding store).

Validation: gameplay tests, input tests.

## Phase 5 — VFX and Weather

Tasks:
1. Ambient particles: dust motes, pollen, leaves, snow, rain, ember sparks near forges/torches.
2. Weather-driven visibility: rain reduces visibility, darkens sky, fog banks in valleys.
3. Hook into existing `WeatherSystem` and environment controller.

Validation: weather sync multiplayer tests.

## Phase 6 — Validation and Adaptive Tiers

Tasks:
1. Implement quality tier controller extensions for PS2 look (low: ps1-ish, no bloom; medium: ps2 look, medium shadows; high: full).
2. Runtime auto-downgrade when frame time exceeds budget (already present; extend).
3. Add tests: material factory determinism, terrain color range, water shader compiles, quality tier switches without crash, Aurelia builder collider counts.
4. Update docs: `docs/AURELIA_FRONTIER_TECH_DEMO.md` visual section, new `docs/PS2_ERA_UPGRADE.md`.

Validation: full hardening suite.

## Risks

- Visual-only terrain displacement can be mistaken for collision if not clearly separated.
- Additional lights/props can break shadow and culling budgets; gate by quality tier and measure.
- Procedural textures increase build time and memory; cache and reuse (already cached).
- Two+ render looks require testing both paths; mutation-check new tests.
- Model fidelity increases draw calls; LOD and instancing must keep budgets.
- Scope creep: keep each phase shippable; do not merge phases.

## Open Questions

- Default look for new installs moves to `ps2` (decided). Returning players keep an explicit stored choice; invalid/missing values migrate to `ps2`.
- What minimum hardware tier must "high" support? (Recommendation: mid-range laptop, 30-45 FPS.)
- Should character models get skeletal animation in Phase 2, or defer to a later leap? (Recommendation: defer; vertex-sway only now.)
- Is bloom acceptable on mobile/touch (the engine supports `?touch=1`)? (Recommendation: quality-gated off on low.)

## Definition of Done (Phase 1)

- `ps2` look selectable in settings and renders correctly with no console errors; it is the default for new installs and invalid/missing stored values.
- Aurelia surfaces use the environment material factory and look visibly richer (textured, weathered, better lighting) at 30+ FPS on mid-range hardware.
- All type-check, architecture, authority, and targeted tests pass.
- Before/after screenshots captured and documented.
- No regression in culling, shadow submission, or floating-origin correctness.
