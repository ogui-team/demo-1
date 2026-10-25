/**
 * The prop palette atlas, as a material and as typed data.
 *
 * WHAT ARRIVED HERE
 * -----------------
 * This replaces `modelle neu/shaders/MasterInstancedMaterial.ts`, a 21-line
 * factory whose header claimed two things it did not do:
 *
 *   "Draw 10,000+ props in 1 Draw Call with GPU Instancing
 *    (EXT_mesh_gpu_instancing)"
 *      A material cannot produce instancing. It is the material HALF of it —
 *      `THREE.InstancedMesh` is the other half, and no prop in the pack carries
 *      `EXT_mesh_gpu_instancing` at all. `three@0.152` has no `BatchedMesh`
 *      either (r159+), so "one draw call" is not reachable on this version by
 *      any material that could be written here.
 *
 *   `map: atlasTexture`
 *      With no UV remap. A loaded prop's UVs span 0..1, so it would sample the
 *      ENTIRE 128-cell atlas across its surface — every prop would render as the
 *      same striped smear. There was no notion of a palette cell anywhere in the
 *      file, which means the one thing a palette atlas requires was missing.
 *
 * So the file is kept as a factory and given the missing half: cells. The
 * settling of what it can and cannot do for the pack is measured, and lives in
 * `client/public/assets/textures/README.md`. Short version: the atlas carries
 * base colour only, while 96 of the 106 props use several materials that differ
 * in roughness, metalness or emissive, so it is NOT a drop-in material for them.
 * It is a colour palette and the material half of a flat-colour merge.
 *
 * WHAT READS WHAT
 * ---------------
 * Nothing in the render path uses this yet, and that is deliberate rather than
 * an oversight: applying it to the pack today would repaint 96 props wrongly and
 * flatten 64 emissive ones, with no error anywhere. The consumer this is built
 * for is a merge pass over the 10 props that carry a single material tuple —
 * scoped separately, and it needs exactly the two halves below: a shared
 * material, and geometry whose UVs point at one cell.
 *
 * The palette table is a decode of the PNG, and
 * `test/client/render/PropPaletteMaterial.test.ts` re-decodes the image on every
 * run and asserts the two agree. That is what keeps one owner instead of two:
 * the table cannot quietly drift from the asset it claims to describe.
 */

import * as THREE from 'three';

/**
 * The atlas contract. Cell indexing is row-major over this grid.
 *
 * Row 0 is the biome the 106-prop pack uses; the other seven rows are the rest
 * of the family, present in the asset and unused by anything in the repo.
 */
export const PROP_PALETTE_ATLAS = {
  url: '/assets/textures/prop_palette_atlas.png',
  width: 16,
  height: 8,
  rows: 8,
  cellsPerRow: 16,
  cells: 128,
} as const;

/**
 * Cell colours, row-major, as sRGB `0xRRGGBB`. Index into this array IS the cell
 * index used by `paletteCellCenterUv` and `applyPaletteCellUv`.
 *
 * Within each row: cells 0–11 are six colours each stored twice, then two
 * shades, white and black. The doubling is layout, not information — it makes a
 * cell two pixels wide so that a texture read that is off by half a texel still
 * lands inside it.
 */
const PALETTE_ROWS: readonly (readonly number[])[] = [
  [
    // Row 0 — the tropical-horror biome. These six paired values are, to the
    // byte, the six distinct `baseColorFactor` values across the 106 pack GLBs.
    0x241a15, 0x241a15, 0x3a4a23, 0x3a4a23, 0x1a2e19, 0x1a2e19, 0xd9cdbe, 0xd9cdbe,
    0x8b24b2, 0x8b24b2, 0x383028, 0x383028, 0x0a100d, 0x18241b, 0xffffff, 0x000000,
  ],
  [
    0x30181b, 0x30181b, 0x8a2430, 0x8a2430, 0x1f1012, 0x1f1012, 0xeae0d5, 0xeae0d5,
    0xe63946, 0xe63946, 0x9d7831, 0x9d7831, 0x14080a, 0x241215, 0xffffff, 0x000000,
  ],
  [
    0x131b26, 0x131b26, 0x1c444d, 0x1c444d, 0x0a111a, 0x0a111a, 0xcfe1e5, 0xcfe1e5,
    0x00f5d4, 0x00f5d4, 0x203340, 0x203340, 0x050c14, 0x0d1c2b, 0xffffff, 0x000000,
  ],
  [
    0x1c1b1e, 0x1c1b1e, 0x423d38, 0x423d38, 0x2b231d, 0x2b231d, 0xcfc9be, 0xcfc9be,
    0xf97316, 0xf97316, 0x52433d, 0x52433d, 0x110d0c, 0x261b17, 0xffffff, 0x000000,
  ],
  [
    0x162220, 0x162220, 0x235952, 0x235952, 0x0e1816, 0x0e1816, 0xd5e2df, 0xd5e2df,
    0x10b981, 0x10b981, 0x1e4842, 0x1e4842, 0x061311, 0x0e2621, 0xffffff, 0x000000,
  ],
  [
    0x16192b, 0x16192b, 0x283559, 0x283559, 0x0e111c, 0x0e111c, 0xeae4d5, 0xeae4d5,
    0x38bdf8, 0x38bdf8, 0xc6993a, 0xc6993a, 0x080a14, 0x141829, 0xffffff, 0x000000,
  ],
  [
    0x1c1214, 0x1c1214, 0x5c1b22, 0x5c1b22, 0x120b0c, 0x120b0c, 0xded1c8, 0xded1c8,
    0xf43f5e, 0xf43f5e, 0x92400e, 0x92400e, 0x100709, 0x240d10, 0xffffff, 0x000000,
  ],
  [
    0x172228, 0x172228, 0x254d56, 0x254d56, 0x0d161a, 0x0d161a, 0xe0ece9, 0xe0ece9,
    0x2dd4bf, 0x2dd4bf, 0xeab308, 0xeab308, 0x071217, 0x12232b, 0xffffff, 0x000000,
  ],
];

export const PROP_PALETTE_COLORS: readonly number[] = PALETTE_ROWS.flat();

function assertCellInRange(cell: number): void {
  if (!Number.isInteger(cell) || cell < 0 || cell >= PROP_PALETTE_ATLAS.cells) {
    throw new Error(
      `[PropPaletteMaterial] cell ${cell} is outside the atlas (0..${PROP_PALETTE_ATLAS.cells - 1}). ` +
      'An unchecked cell index samples a neighbouring palette colour rather than failing.',
    );
  }
}

/**
 * The UV at the CENTRE of a palette cell.
 *
 * The centre matters: a cell is two pixels wide so that minor filtering error
 * stays inside it, and sampling a cell edge is how you get half a neighbouring
 * colour on a prop.
 *
 * V is flipped because image row 0 is the TOP of the PNG while texture V = 0 is
 * the BOTTOM. Getting this backwards is silent — it selects a valid but wrong
 * palette colour, which reads as "the atlas colours are wrong" rather than "the
 * V axis is inverted".
 */
export function paletteCellCenterUv(cell: number): { u: number; v: number } {
  assertCellInRange(cell);
  const column = cell % PROP_PALETTE_ATLAS.width;
  const row = Math.floor(cell / PROP_PALETTE_ATLAS.width);
  return {
    u: (column + 0.5) / PROP_PALETTE_ATLAS.width,
    v: 1 - (row + 0.5) / PROP_PALETTE_ATLAS.height,
  };
}

/**
 * Points every UV of a geometry at one palette cell, so the geometry samples
 * exactly one palette colour.
 *
 * This REPLACES the geometry's UVs. That is correct for a prop whose materials
 * carry no texture maps (every prop in the 106-pack does) and destructive for
 * one that does: the original UVs are the only record of where a map belongs, so
 * a caller must not run this over geometry with a `map` on its material.
 *
 * Creates the `uv` attribute when the geometry has none, which is the common
 * case here — a glTF primitive only carries `TEXCOORD_0` when something samples
 * a texture, and these props sample nothing.
 */
export function applyPaletteCellUv(geometry: THREE.BufferGeometry, cell: number): void {
  const { u, v } = paletteCellCenterUv(cell);
  const position = geometry.getAttribute('position');
  if (!position) {
    throw new Error('[PropPaletteMaterial] geometry has no position attribute; a palette cell cannot be applied.');
  }

  const count = position.count;
  let uv = geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
  if (!uv || uv.count !== count) {
    uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2);
    geometry.setAttribute('uv', uv);
  }

  for (let index = 0; index < count; index += 1) {
    uv.setXY(index, u, v);
  }
  uv.needsUpdate = true;
}

/**
 * How far a colour may sit from a palette entry and still be considered that
 * entry. Channel distance in 0..255, so 12 is "a rounding difference between a
 * linear float and its sRGB byte", and anything beyond it is a colour the
 * palette genuinely does not contain.
 */
const PALETTE_MATCH_TOLERANCE = 12;

/**
 * Resolves a colour to the palette cell that represents it.
 *
 * Two distinct answers, and the caller needs to tell them apart: an `exact` hit
 * is a colour the atlas really holds, while `exact: false` is the nearest entry
 * within tolerance. Returning a bare index would make a quantised near-miss
 * indistinguishable from an authored colour, which is how a prop ends up one
 * shade off with nothing to point at.
 *
 * Returns null when nothing is within tolerance: a colour outside the palette is
 * the caller's problem to see, not something to snap to the nearest neighbour.
 */
export function findPaletteCell(color: number): { cell: number; exact: boolean; distance: number } | null {
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;

  let bestCell = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let cell = 0; cell < PROP_PALETTE_COLORS.length; cell += 1) {
    const entry = PROP_PALETTE_COLORS[cell];
    const dr = ((entry >> 16) & 0xff) - r;
    const dg = ((entry >> 8) & 0xff) - g;
    const db = (entry & 0xff) - b;
    const distance = Math.sqrt(dr * dr + dg * dg + db * db);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestCell = cell;
    }
  }

  if (bestCell < 0 || bestDistance > PALETTE_MATCH_TOLERANCE) return null;
  return { cell: bestCell, exact: bestDistance === 0, distance: bestDistance };
}

/**
 * Configures a texture for palette sampling.
 *
 * Exported because the rules are not optional and a caller loading its own
 * texture is the likely path: nearest filtering on both ends, no mipmaps, and
 * sRGB. Mipmaps interpolate between palette cells at distance, and a texture
 * read as linear renders the whole palette washed out — both silent.
 */
export function configurePaletteTexture(texture: THREE.Texture): THREE.Texture {
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Loads the palette atlas. Async because the only way in is an image decode. */
export function loadPropPaletteTexture(
  url: string = PROP_PALETTE_ATLAS.url,
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(
      url,
      (texture) => resolve(configurePaletteTexture(texture)),
      undefined,
      () => reject(new Error(`[PropPaletteMaterial] failed to load the palette atlas at ${url}`)),
    );
  });
}

export interface PropPaletteMaterialOptions {
  roughness?: number;
  metalness?: number;
  /** Default true: the pack is faceted, and a smooth palette blob looks unlike it. */
  flatShading?: boolean;
}

/**
 * The one material a palettised batch is drawn with. Colour comes from each
 * geometry's UV cell, never from the material — which is the whole point: one
 * material can serve every palette colour at once.
 *
 * The texture is REQUIRED and is configured here rather than loaded here, so the
 * factory stays synchronous and testable, and the caller owns the load (and thus
 * the disposal) of the texture.
 */
export function createPropPaletteMaterial(
  texture: THREE.Texture,
  options: PropPaletteMaterialOptions = {},
): THREE.MeshStandardMaterial {
  configurePaletteTexture(texture);
  return new THREE.MeshStandardMaterial({
    map: texture,
    roughness: options.roughness ?? 0.85,
    metalness: options.metalness ?? 0.15,
    flatShading: options.flatShading ?? true,
  });
}
