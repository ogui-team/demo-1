/**
 * The palette atlas and its material.
 *
 * THE GUARD THAT MATTERS
 * ----------------------
 * `PropPaletteMaterial.ts` carries all 128 cell colours as a typed table, and
 * `prop_palette_atlas.png` carries the same 128 colours as pixels. Two copies of
 * one mapping is the shape that put a detailed model in singleplayer and a box
 * rig online — so the table is asserted against the IMAGE on every run, by
 * decoding the real PNG here.
 *
 * It is a decode rather than a hash on purpose: a hash would catch any change but
 * would not say which cell moved, and the failure message is what a person reads
 * at 2am. This reports the cell index and both values.
 *
 * The remaining cases cover the half the original shader file was missing
 * entirely: mapping UVs into a cell, and V being flipped (image row 0 is the top
 * of the PNG, while texture V = 0 is the bottom).
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PROP_PALETTE_ATLAS,
  PROP_PALETTE_COLORS,
  applyPaletteCellUv,
  configurePaletteTexture,
  createPropPaletteMaterial,
  findPaletteCell,
  paletteCellCenterUv,
} from '../../../client/src/2-systems/render/PropPaletteMaterial';

const ATLAS_PATH = path.resolve(
  import.meta.dirname,
  '../../../client/public/assets/textures/prop_palette_atlas.png',
);

/**
 * Minimal PNG decode for the atlas's actual format: 8-bit RGBA, non-interlaced.
 *
 * Deliberately narrow. It rejects anything it does not understand instead of
 * guessing, because a decoder that silently mis-reads a bit depth would make
 * this guard compare two wrong things and pass.
 */
function decodeRgbaPng(buffer: Buffer): { width: number; height: number; pixels: number[][] } {
  if (buffer.slice(1, 4).toString('latin1') !== 'PNG') throw new Error('not a PNG');

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const interlace = buffer[28];
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(`unsupported PNG (bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace})`);
  }

  const idat: Buffer[] = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.slice(offset + 4, offset + 8).toString('latin1');
    if (type === 'IDAT') idat.push(buffer.slice(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);

  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos];
    pos += 1;
    const line = raw.slice(pos, pos + stride);
    pos += stride;
    const prev = y > 0 ? out.slice((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    const cur = out.slice(y * stride, (y + 1) * stride);

    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) {
        throw new Error(`unknown PNG filter ${filter} on row ${y}`);
      }
      cur[x] = value & 0xff;
    }
  }

  const pixels: number[][] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      pixels.push([out[i], out[i + 1], out[i + 2]]);
    }
  }
  return { width, height, pixels };
}

const atlas = decodeRgbaPng(readFileSync(ATLAS_PATH));

describe('palette atlas: the typed table and the image are one mapping', () => {
  it('declares the dimensions the image actually has', () => {
    expect(atlas.width).toBe(PROP_PALETTE_ATLAS.width);
    expect(atlas.height).toBe(PROP_PALETTE_ATLAS.height);
    expect(PROP_PALETTE_COLORS).toHaveLength(PROP_PALETTE_ATLAS.cells);
    expect(atlas.pixels).toHaveLength(PROP_PALETTE_ATLAS.cells);
  });

  it('carries the colour the image has in every single cell', () => {
    const mismatches: string[] = [];
    atlas.pixels.forEach((rgb, cell) => {
      const fromImage = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
      const fromTable = PROP_PALETTE_COLORS[cell];
      if (fromImage !== fromTable) {
        mismatches.push(
          `cell ${cell}: image #${fromImage.toString(16).padStart(6, '0')} vs table #${fromTable.toString(16).padStart(6, '0')}`,
        );
      }
    });
    expect(mismatches).toEqual([]);
  });

  it('holds the 106-pack palette in row 0, which is why this atlas belongs to it', () => {
    // The six EXACT sRGB encodings of the pack's distinct baseColorFactor values.
    // If a future atlas moves the pack's biome to another row, this fails and
    // says so, rather than the props quietly rendering in the wrong colours.
    const packRow = PROP_PALETTE_COLORS.slice(0, PROP_PALETTE_ATLAS.cellsPerRow);
    for (const colour of [0x241a15, 0x3a4a23, 0x1a2e19, 0xd9cdbe, 0x8b24b2, 0x383028]) {
      expect(packRow).toContain(colour);
    }
  });

  it('stores each palette colour twice, because a cell is two pixels wide', () => {
    // Layout, not information: cells 0..11 are six pairs. A future edit that
    // de-pairs them would halve every cell to one texel and make sampling
    // fragile, with no other symptom.
    for (let row = 0; row < PROP_PALETTE_ATLAS.rows; row += 1) {
      const base = row * PROP_PALETTE_ATLAS.cellsPerRow;
      for (let pair = 0; pair < 6; pair += 1) {
        const even = PROP_PALETTE_COLORS[base + pair * 2];
        const odd = PROP_PALETTE_COLORS[base + pair * 2 + 1];
        expect(`row ${row} pair ${pair}: ${even}`).toBe(`row ${row} pair ${pair}: ${odd}`);
      }
    }
  });
});

describe('palette cells: UVs, and the V flip that is otherwise silent', () => {
  it('puts cell 0 at the TOP of the image, not the bottom', () => {
    const { u, v } = paletteCellCenterUv(0);
    expect(u).toBeCloseTo(0.5 / 16, 9);
    // Image row 0 is the top, so its V must be near 1 (V=0 is the bottom).
    expect(v).toBeCloseTo(1 - 0.5 / 8, 9);
  });

  it('puts the last cell at the bottom-right corner', () => {
    const { u, v } = paletteCellCenterUv(PROP_PALETTE_ATLAS.cells - 1);
    expect(u).toBeCloseTo(15.5 / 16, 9);
    expect(v).toBeCloseTo(0.5 / 8, 9);
  });

  it('gives every cell a distinct UV, and keeps them all inside the texture', () => {
    const seen = new Set<string>();
    for (let cell = 0; cell < PROP_PALETTE_ATLAS.cells; cell += 1) {
      const { u, v } = paletteCellCenterUv(cell);
      expect(u).toBeGreaterThan(0);
      expect(u).toBeLessThan(1);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
      seen.add(`${u},${v}`);
    }
    expect(seen.size).toBe(PROP_PALETTE_ATLAS.cells);
  });

  it('rejects an out-of-range cell instead of sampling a neighbour', () => {
    // The original file had no cell concept at all; the next step after adding
    // one is to make a wrong index LOUD, because an off-by-one silently renders
    // a valid but wrong colour.
    expect(() => paletteCellCenterUv(-1)).toThrow(/outside the atlas/);
    expect(() => paletteCellCenterUv(PROP_PALETTE_ATLAS.cells)).toThrow(/outside the atlas/);
    expect(() => paletteCellCenterUv(2.5)).toThrow(/outside the atlas/);
  });
});

describe('applyPaletteCellUv', () => {
  function triangle(withUvs: boolean): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0], 3));
    if (withUvs) {
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1], 2));
    }
    return geometry;
  }

  it('creates UVs when the geometry has none, which is the glTF case', () => {
    const geometry = triangle(false);
    applyPaletteCellUv(geometry, 5);
    const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
    expect(uv).toBeDefined();
    expect(uv.count).toBe(3);
    expect(uv.itemSize).toBe(2);
  });

  it('points every vertex at the cell centre, and marks the buffer for upload', () => {
    const geometry = triangle(true);
    const { u, v } = paletteCellCenterUv(9);
    const uv = geometry.getAttribute('uv') as THREE.BufferAttribute;
    const versionBefore = uv.version;

    applyPaletteCellUv(geometry, 9);

    for (let index = 0; index < uv.count; index += 1) {
      expect(uv.getX(index)).toBeCloseTo(u, 6);
      expect(uv.getY(index)).toBeCloseTo(v, 6);
    }
    // `needsUpdate` is a WRITE-ONLY accessor in three: assigning `true` bumps
    // `version` and there is no getter, so reading it yields `undefined` and an
    // assertion on it would pass against a version of this function that never
    // requested a re-upload. `version` is the thing that actually changes, and
    // it is what the renderer compares to decide to re-upload the buffer.
    expect(uv.version).toBeGreaterThan(versionBefore);
  });

  it('makes two geometries with different cells sample different colours', () => {
    const warm = triangle(true);
    const purple = triangle(true);
    applyPaletteCellUv(warm, 0); // 0x241a15
    applyPaletteCellUv(purple, 8); // 0x8b24b2
    const a = warm.getAttribute('uv') as THREE.BufferAttribute;
    const b = purple.getAttribute('uv') as THREE.BufferAttribute;
    expect(a.getX(0)).not.toBeCloseTo(b.getX(0), 3);
    expect(PROP_PALETTE_COLORS[0]).not.toBe(PROP_PALETTE_COLORS[8]);
  });

  it('fails loudly on geometry it cannot address', () => {
    expect(() => applyPaletteCellUv(new THREE.BufferGeometry(), 0)).toThrow(/no position attribute/);
  });
});

describe('findPaletteCell', () => {
  it('finds an exact palette colour and says it is exact', () => {
    const match = findPaletteCell(0x8b24b2);
    expect(match).not.toBeNull();
    expect(match!.exact).toBe(true);
    expect(match!.distance).toBe(0);
    expect(PROP_PALETTE_COLORS[match!.cell]).toBe(0x8b24b2);
  });

  it('reports a near colour as inexact rather than passing it off as authored', () => {
    const match = findPaletteCell(0x8b24b4);
    expect(match).not.toBeNull();
    expect(match!.exact).toBe(false);
    expect(match!.distance).toBeGreaterThan(0);
  });

  it('returns null for a colour the palette does not contain', () => {
    // Snapping this to "nearest" would silently paint a prop the wrong colour;
    // the caller has to know its colour is not in the atlas.
    expect(findPaletteCell(0x00ff00)).toBeNull();
  });
});

describe('palette material', () => {
  it('enforces the sampling rules that make palette reads stable', () => {
    const texture = new THREE.Texture();
    const material = createPropPaletteMaterial(texture);

    expect(material.map).toBe(texture);
    expect(texture.magFilter).toBe(THREE.NearestFilter);
    expect(texture.minFilter).toBe(THREE.NearestFilter);
    // Mipmaps would blend neighbouring palette cells at distance.
    expect(texture.generateMipmaps).toBe(false);
    // Read as linear, the sRGB palette renders washed out and nothing errors.
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
  });

  it('is one shared material for many colours, and keeps the pack faceted', () => {
    const material = createPropPaletteMaterial(new THREE.Texture());
    expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(material.flatShading).toBe(true);
    // Colour must come from the UV cell, not from the material.
    expect(material.color.getHex()).toBe(0xffffff);
  });

  it('accepts authored overrides', () => {
    const material = createPropPaletteMaterial(new THREE.Texture(), {
      roughness: 0.3,
      metalness: 0.7,
      flatShading: false,
    });
    expect(material.roughness).toBeCloseTo(0.3, 6);
    expect(material.metalness).toBeCloseTo(0.7, 6);
    expect(material.flatShading).toBe(false);
  });

  it('configurePaletteTexture is idempotent, so re-configuring is harmless', () => {
    const texture = new THREE.Texture();
    configurePaletteTexture(texture);
    configurePaletteTexture(texture);
    expect(texture.magFilter).toBe(THREE.NearestFilter);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
  });
});
