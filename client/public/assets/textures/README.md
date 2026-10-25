# Texture assets

## `prop_palette_atlas.png` — the prop palette

A 16 x 8 palette atlas: **8 rows x 16 cells = 128 cells, one row per biome
palette**. It is not a surface texture and it is not meant to be tiled across a
model. It is a lookup table that lives in an image so a single material can draw
many differently-coloured things.

### Row layout

Within each row of 16 cells:

| cells | contents |
|---|---|
| 0–11 | six palette colours, each stored **twice** (so a cell is 2 px wide and bilinear sampling stays inside it) |
| 12–13 | two shade values, dark to less dark |
| 14 | white |
| 15 | black |

Rows are biome themes. **Row 0 is the palette the 106-prop biome pack actually
uses** — its six paired colours are, to the byte, the six distinct
`baseColorFactor` values in those GLBs. The other seven rows are the rest of the
family and are unused by anything in the repo today.

### Sampling rules, which are not optional

- `magFilter` and `minFilter` must both be `NearestFilter`, with
  `generateMipmaps = false`. Any interpolation at all blends one palette cell
  into its neighbour, which puts colours on a model that no author chose. A
  mipmap does the same thing at distance, which is exactly where it is least
  noticeable and most wrong.
- `texture.colorSpace` must be `SRGBColorSpace`. The PNG is authored in sRGB and
  `baseColorFactor` in the source GLBs is **linear**; a texture read as linear
  renders the palette washed out, and nothing errors.
- A geometry only samples a palette cell if its UVs point **inside** that cell.
  A geometry with ordinary 0..1 UVs samples the entire 128-cell atlas across its
  surface. `applyPaletteCellUv()` in
  `client/src/2-systems/render/PropPaletteMaterial.ts` is how UVs get pointed at
  a cell.

### What this atlas cannot do, measured

The file this atlas shipped with claimed "10,000+ props in 1 draw call".
Measured against the 106-prop pack it belongs to:

- **96 of 106 props use more than one distinct material tuple.** They differ in
  `baseColorFactor` *and* in `roughnessFactor` (seven distinct values), metallic
  factor (four) and emissive (two, plus `KHR_materials_emissive_strength` at 1
  and 2.5, and two `KHR_materials_unlit`). This atlas carries **base colour
  only**. Collapsing a prop onto it loses its roughness, its metalness and its
  emissive.
- Only **10 of 106** props have a single material tuple, and those are the only
  ones it can represent without visual loss.
- **No prop in the pack uses `EXT_mesh_gpu_instancing`**, and `three@0.152` has
  no `BatchedMesh` (r159+). A material cannot produce instancing on its own; it
  is the material *half* of it.

So the atlas is a **colour palette for authoring and for merging flat-coloured
geometry**, not a drop-in render path for this pack. The GLB materials are
strictly more informative and remain authoritative — see
`isAuthoredModelBody` and `applyMaterialSettings` in the renderer.

`client/src/2-systems/render/PropPaletteMaterial.ts` is the code half, and
`test/client/render/PropPaletteMaterial.test.ts` re-decodes this PNG on every
run to prove the typed palette table and the image cannot drift apart.
