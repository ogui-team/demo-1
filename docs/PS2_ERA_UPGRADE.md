# PS2-Era Upgrade

Status: Phase 1 in progress (foundational capabilities landed; builder integration opt-in).

## What landed

- **Render look `ps2`** — `client/src/2-systems/render/world/CompositeLooks.ts`. Higher-resolution feel, warm-neutral grading, subtle bloom on bright pixels, light vignette, no Bayer dithering, no quantisation gate. Selectable in Settings; default for new installs.
- **Settings panel** — `graphicsLook` now includes `'ps2'`; migration resets unknown/missing values to `'ps2'`.
- **Vertex AO** — `client/src/2-systems/render/VertexAO.ts`: `applyVertexAO(geometry)` bakes ground-proximity + cavity darkening into `geometry.attributes.color`; `applyVertexAOToGroup(root)`; `meshAO(geometry, color)` in `client/src/assets/models/shared.ts` wraps it for procedural models. Zero runtime cost with `MeshLambertMaterial({ vertexColors: true, flatShading: true })`.
- **Environment material factory** — `client/src/2-systems/render/EnvironmentMaterialFactory.ts`: `createEnvironmentMaterial(options)` centralises colour tint, surface family/variant, emissive, vertex colours, shadow flags; `applyShadowFlags(mesh, options)`.
- **Surface texture detail pass** — `SurfaceTextureLibrary` gained `detail?: boolean` option (micro-scratches + wear speckles at 2x frequency) and `drawDetail`.
- **Terrain vertex colours** — `client/src/2-systems/render/TerrainVertexColors.ts`: biome classification (meadow/forest/cliff/snow/sand/seabed), slope rock blending, path wear, moisture darkening. Pure functions.
- **Accent light pool** — `client/src/2-systems/render/AccentLightPool.ts`: strict cap of 4 active `PointLight`s, distance/luminance promotion; distant lanterns should use emissive geometry instead.
- **Contact shadows** — `client/src/2-systems/render/ContactShadow.ts`: concentric quad, `depthWrite=false`, negative polygon offset, anchored to entity root group (avoids z-fighting and `RenderOriginShift` drift).

## How to apply (builder integration)

- Swap `mesh(geometry, color)` → `meshAO(geometry, color)` in environment builders for grounded AO.
- Use `createEnvironmentMaterial({ prefabId, color, vertexColors: true })` for new materials; call `applyShadowFlags(mesh, options)`.
- Request tiled textures with `detail: true` for weathered PS2 surfaces.
- Use `terrainVertexColor(input)` / `fillTerrainVertexColors(colors, inputs)` when generating terrain meshes.
- Register torches/lanterns as `AccentLightCandidate`s; call `pool.update()` each frame; render distant ones as emissive geometry.
- Attach contact shadows via `createContactShadow(anchor, options)` and dispose with `disposeContactShadow`.

## Constraints honoured

- `MeshLambertMaterial` + `flatShading` only for structural geometry; enemies stay `MeshPhongMaterial`.
- Layer order preserved; helpers live in `2-systems/render`.
- No `Math.random()`; seeded LCG / determinism shim.
- Floating-origin compliance: contact shadows parented to entity roots, not world space.
- Culling/shadow budgets: accent lights capped at 4.
