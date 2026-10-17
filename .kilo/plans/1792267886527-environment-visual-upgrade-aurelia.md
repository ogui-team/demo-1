# Environment Visual Upgrade Plan (Aurelia Baseline)

## Goal

Raise Aurelia Frontier from its current flat-shaded, box-and-vertex-color baseline to a richer, Palworld-inspired open-world look: saturated biomes, layered vegetation, animated water, warmer settlement detail, stronger atmosphere, and modern (but budgeted) lighting/shadows — while preserving the engine's existing correctness, culling, authority, and floating-origin guarantees.

This is a client-rendering plan only. No authoritative state, protocol, or server changes are required.

## Constraints

- Keep `MeshLambertMaterial` + `flatShading` for structural geometry (AGENTS non-negotiable). Visual richness comes from textures, vertex color, emissive, geometry layering, and lighting — not from swapping to PBR on structural meshes.
- Enemies remain the only `MeshPhongMaterial` exception.
- Preserve `RenderOriginShift` compliance: render-space camera following, no world-space assumptions in overlays.
- Preserve culling/shadow budgets and the floating-origin shadow model (global camera-following sun; no coarse full-world cascade unless replacing it deliberately).
- Preserve terrain heightfield as single source of truth; visual terrain must not drift from collision.
- Target 30-45 FPS on mid-range hardware with adaptive quality tiers (low/medium/high).

## Current Baseline (Aurelia)

Primary files:
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaEnvironmentController.ts`
- `client/src/2-systems/render/textures/SurfaceTextureLibrary.ts`
- `client/src/2-systems/render/world/FoliageCards3D.ts`
- `client/src/2-systems/render/sky/AtmosphericSkyCoordinator.ts`
- `client/src/2-systems/render/Lights.ts`
- `client/src/2-systems/render/PS1RenderingPipeline.ts`
- `client/src/2-systems/render/world/WorldFrameStage.ts`

Observed limitations:
- Structural meshes are mostly flat-colored boxes/cylinders with simple tiled textures.
- Terrain uses vertex colors only; no splatting, cliff breakup, or micro-detail.
- Water is a single translucent plane with a repeating texture.
- Foliage is alpha-tested cross-quads; no wind, LOD, or impostors.
- Shadows come from a camera-following global sun; no cascades or contact detail.
- Render pipeline is PS1-oriented (resolution scaling, quantization, dither); no modern look option.
- Settlements are functional but visually sparse (few props, no lighting accents).

## Phase 0 — Baseline Capture and Budgets

Tasks:
1. Run browser harness + FPS scorecard on Aurelia to capture current frame time, shadow pass, cull pass, triangle count, draw calls.
2. Record screenshots at Crownspire, Verdant Deep, Willowmere, ocean boundary, and night.
3. Define quality-tier defaults (low/medium/high) based on measured budgets:
   - resolution scale
   - shadow map size
   - foliage density multiplier
   - prop LOD distance
   - post-processing toggles
4. Add a "visual benchmark" scene entry if missing, using existing showcase infrastructure.

Validation:
- `npm run scorecard:fps`
- Browser harness output saved under `.artifacts/`
- No code changes in this phase except benchmark wiring if needed.

## Phase 1 — Material and Texture Upgrade

Tasks:
1. Extend `SurfaceTextureLibrary` with richer variants:
   - grass/forest floor, cliff rock, sand, snow, plaster, roof, wood, water, path dirt.
   - Add normal/bump companion textures where Lambert can consume them (or bake shading into albedo as fallback).
2. Add an environment material factory (client 2-systems render) that centralizes:
   - color tint
   - texture family/variant
   - emissive accents
   - vertex-color blending
   - shadow receive/cast flags
3. Apply factory to Aurelia builder materials (walls, roofs, roads, fields, props).
4. Improve terrain vertex colors:
   - biome-aware palettes (meadow, forest, cliff, snow, sand, seabed)
   - slope-based rock blending
   - path wear near roads/settlements
   - moisture/darkening in valleys.

Dependencies: Phase 0 budgets.

Validation:
- Type-check client.
- Visual check in dev client.
- Existing Aurelia builder tests still pass.

## Phase 2 — Terrain Shape and Ground Detail

Tasks:
1. Add terrain micro-detail without changing analytic height:
   - secondary noise for vertex displacement? Must not affect collision; visual mesh only.
   - cliff/rock outcrops on steep slopes.
   - beach transition band between sand and grass.
2. Add terrain decals/patches:
   - dirt paths between settlements
   - moss on north-facing slopes (approximated by normal or position)
   - snow caps above threshold.
3. Keep collision heightfield untouched; visual-only displacement must be documented as render-space.

Validation:
- `TerrainHeightProvider` parity unchanged.
- Respawn altitude tests pass.

## Phase 3 — Vegetation and Foliage

Tasks:
1. Upgrade `FoliageCards3D`:
   - more card variants and colors
   - wind sway via vertex shader or per-frame matrix update
   - biome-driven density maps
   - distance LOD (cards → simplified cards → culled)
2. Upgrade trees:
   - layered canopy (trunk + 2-3 canopy blobs)
   - bark texture
   - seasonal palette
   - billboards/impostors at long distance.
3. Add small ground cover:
   - flowers, mushrooms, rocks, fallen logs
   - instanced via `AureliaInstancedProps` batching.
4. Add trampling/interaction only if cheap and gated by quality tier.

Validation:
- Culling tests pass.
- Foliage shadow submission test (if present) passes.
- Frame budget measured.

## Phase 4 — Water

Tasks:
1. Replace simple ocean plane with animated shader material:
   - wave normal/height approximation
   - foam near shore (depth-based where available)
   - depth tint and transparency
   - specular highlight from sun direction.
2. Upgrade rivers/streams if present; otherwise add ribbon water meshes along roads/valleys.
3. Keep water collision/navigation rules unchanged.

Validation:
- Water renders in all quality tiers.
- No z-fighting with terrain (lift/depth bias).

## Phase 5 — Lighting, Shadows, and Atmosphere

Tasks:
1. Keep global camera-following sun as primary shadow caster.
2. Add optional cascaded shadow maps only if measured improvement and budget allows; otherwise improve existing shadow:
   - PCFSoft + bias tuning
   - contact shadow decals for characters/props (cheap fake shadows)
3. Add settlement accent lights:
   - torches, lanterns, window glow as limited-range point lights (quality-gated).
4. Enhance atmospheric sky:
   - cloud layer variety
   - weather presets (clear, overcast, rain, fog, sunset)
   - god rays (optional, high tier).
5. Improve day/night tandem:
   - smoother transitions
   - moonlight color
   - emissive window/torch activation at night.

Validation:
- Shadow tests/passing.
- Night tandem tests pass.
- Performance measured.

## Phase 6 — Settlements and World Props

Tasks:
1. Enrich Crownspire, Willowmere, Emberfall, Greenford, outposts:
   - roofs with overhangs
   - chimneys, fences, carts, crates, barrels, banners
   - market stalls with awnings
   - bridges with railings.
2. Add decals:
   - dirt, moss, cracks, footpaths.
3. Add signage/labels with improved sprite text.
4. Ensure all new colliders route through `addCollider`/`addBlocker` correctly and geometry handshake remains green.

Validation:
- `FrontierBuilderGeometryGuard` tests pass.
- Collider counts documented.

## Phase 7 — Render Looks and Post-Processing

Tasks:
1. Extend `RenderLook` with a `modern` look in `CompositeLooks`.
2. Add optional effects behind quality tiers:
   - bloom (emissive accents)
   - SSAO-lite or contact shadows
   - color grading
   - subtle film grain/vignette (existing)
3. Keep PS1 look available; default for Aurelia can be `modern` if performance allows.
4. Wire settings panel to select look and quality tier; persist choice.

Dependencies: Phase 0/5.

Validation:
- Pipeline tests pass.
- Settings panel tests pass.

## Phase 8 — VFX and Weather

Tasks:
1. Add ambient particles:
   - dust motes, pollen, leaves, snow, rain
   - ember sparks near forges/torches.
2. Weather-driven visibility:
   - rain reduces visibility and darkens sky
   - fog banks in valleys.
3. Hook into existing `WeatherSystem` and environment controller.

Validation:
- Weather sync multiplayer (if applicable) remains intact.

## Phase 9 — Performance, Adaptive Tiers, and Validation

Tasks:
1. Implement quality tier controller:
   - low: PS1-ish, no post FX, reduced foliage, small shadows
   - medium: modern look, medium foliage, medium shadows
   - high: full foliage, accents, bloom, high shadows.
2. Add runtime auto-downgrade when frame time exceeds budget.
3. Add tests:
   - material factory determinism
   - terrain color range
   - water shader compiles
   - quality tier switches without crash
   - Aurelia builder still produces expected collider counts.
4. Update docs:
   - `docs/AURELIA_FRONTIER_TECH_DEMO.md` visual section
   - new `docs/ENVIRONMENT_VISUAL_UPGRADE.md`.

Validation:
- `npm run type-check`
- `npm run validate:architecture`
- `npm run validate:authority`
- Targeted vitest suites.
- Browser harness FPS comparison before/after.

## Risks

- Visual-only terrain displacement can accidentally be interpreted as collision if not clearly separated.
- Additional lights/props can break shadow and culling budgets.
- Procedural textures increase build time and memory; cache and reuse.
- Modern post-processing may conflict with PS1 pipeline assumptions.
- Two render looks require testing both paths.

## Open Questions

- Should Palworld-like style include character/creature art changes, or environment only?
- Should default Aurelia look switch to `modern`, or remain PS1 with opt-in?
- What minimum hardware tier must high quality support?

## Definition of Done

Aurelia Frontier reads as a lush, colorful, modern open world with distinct biomes, richer vegetation and water, atmospheric lighting, and settlement detail, while maintaining deterministic builds, correct collision, and acceptable frame rates across quality tiers.