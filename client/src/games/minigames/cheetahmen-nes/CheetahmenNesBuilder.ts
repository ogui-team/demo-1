/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesBuilder.ts
 * Procedural pixel-art atlas. Every frame is drawn into one nearest-filtered
 * DataTexture — no image files, no downloads.
 *
 * UVs are inset by half a texel on every side so a sprite can never sample its
 * neighbour's pixels at a tile border (the "pink stripe / cyan stripe" bleed).
 */

import * as THREE from 'three';
import { NES_FRAME_IDS, type NesFrameId } from './CheetahmenNesTypes';
import { NES_MASTER_PALETTE } from './CheetahmenNesPalette';

export interface NesAtlasRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface NesAtlas {
  readonly frames: Map<NesFrameId, NesAtlasRect>;
  readonly texture: THREE.DataTexture;
  dispose(): void;
}

const ATLAS_SIZE = 256;
const CELL = 32;
const COLS = ATLAS_SIZE / CELL;
const HALF_TEXEL = 0.5;

type PixelSetter = (px: number, py: number, r: number, g: number, b: number, a: number) => void;

/** Draw one 32x32 cell as recognisable pixel art (transparent background). */
function drawCell(set: PixelSetter, ox: number, oy: number, id: NesFrameId, color: number): void {
  const size = CELL;
  const r = (color >> 16) & 0xff;
  const g = (color >> 8) & 0xff;
  const b = color & 0xff;

  if (id.startsWith('tile_')) {
    // Opaque brick/mortar tile — the continuous floor.
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const mortar = y % 8 === 0 || (x + (y < 8 ? 0 : 8)) % 8 === 0;
        const k = mortar ? 0.45 : 1;
        set(ox + x, oy + y, (r * k) | 0, (g * k) | 0, (b * k) | 0, 255);
      }
    }
    return;
  }

  if (id === 'projectile_arrow') {
    const cy = (size / 2) | 0;
    for (let x = 3; x < size - 3; x += 1) set(ox + x, oy + cy, r, g, b, 255);
    return;
  }

  if (id === 'icon_1up' || id === 'icon_heart') {
    const c = size / 2;
    const rad = size * 0.34;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if ((x - c) ** 2 + (y - c) ** 2 <= rad * rad) set(ox + x, oy + y, r, g, b, 255);
      }
    }
    return;
  }

  // Humanoid: head, body, two legs — opaque figure on a transparent cell.
  const cx = size / 2;
  const headR = size * 0.14;
  const headCy = size * 0.2;
  const bodyHalf = size * 0.17;
  const bodyTop = size * 0.34;
  const bodyBot = size * 0.76;
  const legHalf = size * 0.06;
  const legOffset = size * 0.09;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let on = (x - cx) ** 2 + (y - headCy) ** 2 <= headR * headR;
      if (y >= bodyTop && y <= bodyBot && Math.abs(x - cx) <= bodyHalf) on = true;
      if (y > bodyBot && y <= size * 0.94 && Math.abs(Math.abs(x - cx) - legOffset) <= legHalf) on = true;
      if (on) set(ox + x, oy + y, r, g, b, 255);
    }
  }
}

/** Build the whole atlas and return the frame table + texture. */
export function buildCheetahmenNesAtlas(): NesAtlas {
  const data = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  const frames = new Map<NesFrameId, NesAtlasRect>();
  let disposed = false;

  const set: PixelSetter = (px, py, r, g, b, a) => {
    if (px < 0 || py < 0 || px >= ATLAS_SIZE || py >= ATLAS_SIZE) return;
    const idx = (py * ATLAS_SIZE + px) * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = a;
  };

  for (let i = 0; i < NES_FRAME_IDS.length; i += 1) {
    const id = NES_FRAME_IDS[i];
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const ox = col * CELL;
    const oy = row * CELL;
    frames.set(id, {
      x: ox,
      y: oy,
      width: CELL,
      height: CELL,
      u0: (ox + HALF_TEXEL) / ATLAS_SIZE,
      v0: (oy + HALF_TEXEL) / ATLAS_SIZE,
      u1: (ox + CELL - HALF_TEXEL) / ATLAS_SIZE,
      v1: (oy + CELL - HALF_TEXEL) / ATLAS_SIZE,
    });
    // Tile frames get deliberate NES colours — the hash assignment gave the
    // ground near-black navy (0x000058) and water brown (0x503000).
    const TILE_COLORS: Partial<Record<NesFrameId, number>> = {
      tile_ground: 0x503000,
      tile_brick: 0xf87800,
      tile_ladder: 0xfce0a0,
      tile_water: 0x0078f8,
    };
    const color = TILE_COLORS[id] ?? NES_MASTER_PALETTE[(i * 5 + 1) % NES_MASTER_PALETTE.length] ?? 0xffffff;
    drawCell(set, ox, oy, id, color);
  }

  const texture = new THREE.DataTexture(data, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  return {
    frames,
    texture,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      texture.dispose();
    },
  };
}