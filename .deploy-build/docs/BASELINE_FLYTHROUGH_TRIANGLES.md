# Baseline — fly-through triangle census

**Measured:** 2026-10-04, 24 km field, `showcase` stage, headless Chrome
(`channel: 'chrome'`, ANGLE/SwiftShader — software rasteriser).
**Reproduce:** `node scripts/flythrough-triangle-census.mjs 24`

These are LOADED triangles (whole meshes), which is not the same number the
overlay prints. The overlay counts DRAWN triangles after frustum culling; this
counts everything the scene holds. Loaded ≫ drawn means the cost is
submission, not shading — a different fix again, and the reason a total alone
cannot settle the argument.

| Object | Tris | Per instance | Instances | Share | Culled |
|---|---:|---:|---:|---:|---|
| `flythrough-showcase-terrain` | 2,747,168 | 2,747,168 | 1 | **67.5%** | yes |
| `flythrough-showcase-rocks` | 686,640 | 20 | 34,332 | 16.9% | **no** |
| `flythrough-sky-island-instances` | 203,040 | **2,256** | 90 | 5.0% | **no** |
| `flythrough-showcase-trunks` | 198,360 | 20 | 9,918 | 4.9% | **no** |
| `flythrough-showcase-canopies` | 178,524 | 18 | 9,918 | 4.4% | **no** |
| `flythrough-swarm-birds` | 50,000 | 10 | 5,000 | 1.2% | **no** |
| `flythrough-island-dweller-instances` | 3,584 | 14 | 256 | 0.1% | **no** |
| **Total visible** | **4,067,318** | | | | |

Frame at that moment: `1.1 fps`, `cpu 10.47 ms`, verdict **"GPU-bound — 99% of
the frame is GPU"**, 0 shadow triangles, 6 of 10 objects unculled.

## What the numbers say

1. **Two thirds of the frame is one mesh.** `flythrough-showcase-terrain` is a
   single 2.75 M-triangle draw. A single mesh cannot be partially culled — the
   entire buffer is submitted every frame no matter where the camera looks, so
   `frustumCulled: true` buys nothing here. The only fixes are *split it into
   chunks* (then culling works) or *shrink it* (fewer triangles over the same
   area). At 24 km the current mesh is already ~14 m per quad, so shrinking it
   costs visible fidelity across the whole vista.
2. **The engine already has the answer to (1), and this stage does not use it.**
   `TerrainChunkPool` implements per-sector LOD (resolutions 8/16/32, `LOD_VERTEX_COUNTS`)
   and `TerrainChunkRenderer` streams sectors. The fly-through has a `streamed`
   stage that uses that path. The `showcase` stage deliberately builds one
   landscape mesh instead — it is a **stress case**, which is why
   `FlythroughSweep` scales a field size on top of it.
   **So the showcase stage must not be used as the perf baseline for gameplay.**
3. **Instancing is working, and the decorations are still submitted whole.**
   Rocks are 20 triangles each — minimal — but there are 34,332 of them in one
   `InstancedMesh` with `frustumCulled: false`, because one bounding sphere
   spanning 24 km cannot be culled usefully. The fix is spatial partitioning
   (one instanced mesh per sector), not flipping the flag: flipping it would
   cull the whole set whenever any part leaves the frustum, which is the exact
   silent-no-op shape documented in `AGENTS.md` §3.
4. **`flythrough-sky-island-instances` is the real outlier:** 2,256 triangles per
   instance, against 20 for a rock and 18 for a canopy. Ninety of them cost
   203 k triangles — more than four times the entire bird swarm. That is a
   detail-budget decision, and it falls under audit points 3 (hardware
   instancing) and 4 (vertex animation textures).

## Gameplay, for contrast — measured in a live session

`window.__Engine.getEngineScene()` walked in a running session (63 objects):

| Metric | Gameplay session | Fly-through, 24 km showcase |
|---|---:|---:|
| Objects | 63 | 10 |
| Visible triangles | **19,985** | **4,067,318** |
| Heaviest object | `forest_ground` — 18,432 (92%) | `flythrough-showcase-terrain` — 2,747,168 (67.5%) |
| Shadow triangles | 0 | 0 |

**Gameplay geometry is trivial.** 20 k triangles across 63 objects renders
faster than anything can measure, and 92% of it is one ground mesh. Two
consequences that matter more than the numbers:

1. **The audit's rendering complaints do not explain a gameplay slowdown.**
   Points 3 (hardware instancing) and 4 (vertex animation textures), and any
   terrain-LOD work, are aimed at a cost that gameplay does not have. Do not
   spend the sprint there on the strength of a fly-through reading.
2. **The renderer is software.** `WEBGL_debug_renderer_info` reports
   `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`.
   There is no GPU in this browser. Every fps figure measured here — 12 fps in
   the fly-through, 1 fps in the 24 km showcase, 5 fps at the menu — is a
   software-rasteriser number and must never be compared against a frame time
   from a machine with a GPU.

The next question is therefore not "what is heavy" but "where does a gameplay
frame go". That is measurable from the same facade:
`__Engine.getGameLoopStats()` (`fps`, `frameMs`, `updateMs`, `renderMs`,
`dropped`) plus `__Engine.getEngineRenderer().info` (`calls`, `triangles`,
`geometries`, `textures`, program count).

## Gameplay, measured in the real Aurelia Frontier solo session

Read from the session itself: `window.__Engine.getGameLoopStats()` +
`getEngineRenderer().info` + a scene walk.

| Metric | Value |
|---|---|
| Renderer | `ANGLE (Microsoft, Microsoft Basic Render Driver (0x8C) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| fps | 13.6 |
| Frame | **51.7 ms** = update **23.4 ms** + render **28.3 ms** |
| Scene | 1,288 objects / 244,275 triangles |
| Geometries / textures / programs | 426 / 23 / 23 |

**There is no GPU.** "Microsoft Basic Render Driver" is Microsoft's software
fallback, the same class of renderer as SwiftShader. Half the frame is CPU
simulation and half is software rasterisation; neither half is geometry.

### Two corrections to earlier readings in this file

1. **The "63 objects / 19,985 triangles" figure was a different scene**, not the
   frontier world. The conclusion it supported (geometry is not the bottleneck)
   survives; the numbers quoted did not. Corrected here rather than left to rot.
2. **`renderer.info` is not readable as a frame's draw count from the console.**
   It reported `calls: 1, triangles: 2` for a scene with 1,288 objects. `info`
   auto-resets on every render, and the engine draws the scene into
   `baseSceneRenderTarget` and then composites it, so a console read lands on the
   composite pass. Draw-call figures from the fly-through overlay are measured
   inside the loop and are trustworthy; console reads are not.

### The one experiment that separates the two halves

`pixelSize` is **not** a resolution control here — it is the PS1 pixel-chunk size
(`uPixelSize` quantises UVs in `CrunchyModernPipeline`), so raising it changes
the look, not the fill cost. Do not use it as a performance A/B.

To halve the pixels, resize the window (browser zoom counts): `handleWindowResize`
is the only path that resizes the renderer, the base scene render target, the
camera aspect and the pipeline together — `setRendererSize` is internal to
`EngineRuntimeApi` and is not on the facade.

Then re-read the frame probe:

- `renderMs` drops roughly in proportion to pixels → **fill-rate bound**. The
  software rasteriser is the whole story and nothing in the 30-point list
  addresses it; the fix is hardware acceleration, not engine work.
- `renderMs` barely moves → the target is the other half: **23.4 ms of
  simulation per frame**, which is a CPU question (system profile, entity count)
  and has nothing to do with rendering.

## What this does NOT tell you

- **Nothing about gameplay.** This is the cinematic stress stage. The horde /
   multiplayer path needs the same census, which requires a probe reachable from a
   gameplay session — see the open item in `SESSION_HANDOFF_2026-10-04.md`.
- **Nothing about the user's 12 fps reading.** Their shot reported 1.26 M drawn
   triangles against 4.07 M loaded here; that gap is frustum culling doing its
  job on a different camera position, not a contradiction.
- **The GPU line differs between environments.** This run reported
  `gpuSupported: false` with the same software renderer the user's browser used;
  an earlier run with different ANGLE flags reported `supported: true`. A GPU
  timing number is only comparable within one machine and one browser config —
  which is precisely why `FlythroughSweep` exists.
