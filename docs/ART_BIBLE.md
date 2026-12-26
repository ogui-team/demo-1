# Aurelia Frontier Art Bible

## 1. Metric Scale
- **1 unit = 1 meter**
- Player hull: 1.8 m tall, origin at centre, forward = -Z
- Base centre origin: (x=0, y=0, z=0) is floor level at spawn
- All measurements in metres; no fractional-unit hacks

## 2. 12-Color Palette (never random hex codes)
| Token | Hex | Usage |
|---|---|---|
| `palette.stoneDark` | `#2a2a2a` | Dark rock, paving, foundations |
| `palette.stoneMid` | `#525252` | Stone walls, columns |
| `palette.stoneLight` | `#808080` | Trim, highlights |
| `palette.woodWarm` | `#a0522d` | Wooden structures, crates |
| `palette.woodPale` | `#d2b48c` | Light wood, beams |
| `palette.foliageMid` | `#3b992f` | Grass, low foliage |
| `palette.foliageDark` | `#2c5a24` | Dense foliage, shadows |
| `palette.skyBlue` | `#4a90e2` | Sky, distant haze |
| `palette.accentGlow` | `#ffd700` | Glowing accents, emissive |
| `palette.skyTint` | `#87ceeb` | Light sky areas |
| `palette.surfaceGrey` | `#e0e0e0` | Ground surface, flat areas |
| `palette.ironRust` | `#b7410e` | Rust, aged metal |

## 3. Triangle Budgets
| Category | Max Tris | Max Materials |
|---|---|---|
| Small prop (crate, barrel, torch) | 800 | 1 |
| Medium prop (ruin segment, arch, wreck) | 2,500 | 2 |
| Large prop (windmill, temple facade) | 6,000 | 3 |
| Visible scene total (all props) | < 100,000 | — |
| Instanced batch (same model, many copies) | — | 1 material per bucket |

> **Rule:** Every recipe must declare `maxTris` and `maxMaterials`. The contract test (`procedural.spec.ts`) enforces these at import time.

## 4. Rendering Preset
- **Fog:** Exponential `fogExp2` with density `0.008`, color `palette.skyBlue`
- **Sun/rim lighting:** Rim intensity `0.4`, aimed slightly above horizon (30° elevation)
- **Tone mapping:** `ACESFilmicToneMapping`
- **Roughness range:** `0.3 … 0.7` for natural materials; `0.1 … 0.2` for metal/emissive
- **Gamma:** 2.2 sRGB output
- **No HDR bloom** by default; bloom is a per-scene toggle, not per-asset

## 5. Naming Convention
- `AURELIA_Prop_<Category>_LOD0` for full-detail mesh
- `AURELIA_Prop_<Category>_LOD1` for simplified (half tris)
- `AURELIA_Prop_<Category>_LOD2` for instanced batch proxy ( quarter tris)
- All meshes must have `userData.isAureliaProp = true`
- Materials receive `name = 'AURELIA_mat_<token>'`

## 6. Grounding & Contact Shadow
- Every prop must have `seatOnGround(group, 0)` applied before entering scene
- `applyVerticalAO(geom, 0.4)` darkens vertices toward bottom edge
- A soft radial contact-decay decal (0.8m radius, 0.2 fade) is projected onto the ground beneath each prop at render time — generated in the shader from a per-prop height uniform

## 7. Macro → Meso → Micro Detail Rule
- **Macro:** Shape language (arches, curves, verticality) — defined by silhouette primitives
- **Meso:** Repeating structural motifs (brick courses, timber ribs, stone courses) — enforced by canvas PBR tiling
- **Micro:** Surface wear, moss patches, scratches — baked as vertex AO + micro-normal offset in the canvas texture

> **Violation:** If a prop has macro curvature but no meso tiling AND no micro wear, it reads as "flat plastic." Every recipe must include at least 2 of the 3 layers.