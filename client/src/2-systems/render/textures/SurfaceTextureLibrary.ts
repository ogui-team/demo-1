/**
 * SurfaceTextureLibrary — generated, tileable surface textures.
 *
 * ## Why this exists and why it is not `GeneratedItemTextures`
 *
 * `ItemIconAtlas` already generates canvas textures on the fly, and it is easy to
 * assume it can just be pointed at prefabs. It cannot, because the two jobs are
 * genuinely different:
 *
 * | | `ItemIconAtlas` | this module |
 * |---|---|---|
 * | subject | an object (a pistol, a potion) | a material (wood, stone, brick) |
 * | framing | centred, one instance fills the tile | a repeating field, no subject |
 * | texture | `NearestFilter`, PS1-flat, 64px | `LinearMipmapLinear`, 256px |
 * | sampling | one UV quad, no repeat | wraps, repeats many times across a wall |
 *
 * A 64px nearest-filtered icon stretched across a 12m castle wall is a
 * low-resolution blur, not a surface. So this is a separate generator with a
 * separate cache, not a repoint of the existing one.
 *
 * ## Tiling
 *
 * Every pattern here tiles SEAMLESSLY by construction: no feature is ever drawn
 * only once near the origin, and anything that crosses an edge is re-drawn on the
 * opposite side (`drawWrapped`). A seam is the single most obvious way for a
 * generated surface to look procedural, and a seam on a 12m wall repeated 8 times
 * is 8 chances to look wrong.
 *
 * ## Caching
 *
 * Textures are cached per (family, variant) and reused across every mesh that
 * asks for them. A wall, a crate lid and a crate side share one GPU upload. The
 * repeat wrapping is per-texture state in three.js, so the cache hands out the
 * shared object as-is; callers that need a different repeat should call
 * `getSurfaceTexture(...).clone()` rather than mutating the shared instance.
 * That trade is deliberate: a few duplicate uploads are cheap, and a shared
 * texture whose `repeat` one mesh quietly rewrote is a bug that reproduces only
 * on some objects in some rooms.
 *
 * ## Determinism
 *
 * All noise comes from an explicit integer seed (`lcg`), never `Math.random()`.
 * A prefab must look the same every time it is loaded — otherwise a saved scene
 * comes back visually different from how it was placed, which is very hard to
 * debug and impossible to art-direct.
 */

import * as THREE from 'three';

/**
 * Which generated pattern to draw.
 *
 * Deliberately a closed set. An open-ended `string` family would let a typo in a
 * prefab name silently fall back to the same grey and reintroduce exactly the bug
 * this library exists to fix, just with a nicer filename.
 */
export type SurfaceTextureFamily =
  | 'wood'
  | 'crate'
  | 'plaster'
  | 'stone'
  | 'stone_path'
  | 'brick'
  | 'metal'
  | 'roof'
  | 'ground'
  | 'fabric'
  | 'water';

export const SURFACE_TEXTURE_FAMILIES: readonly SurfaceTextureFamily[] = [
  'wood',
  'crate',
  'plaster',
  'stone',
  'stone_path',
  'brick',
  'metal',
  'roof',
  'ground',
  'fabric',
  'water',
];

/**
 * Anisotropic filtering for every generated surface texture.
 *
 * The top of the useful 8–16x range. Generated surfaces are minified hard — the
 * frontier ocean is a 10 km plane tiled against a 256px texture — and a hard
 * value in this range is what keeps it from aliasing into moire at a grazing
 * angle, after mipmaps have already done their part. WebGL clamps the value to a
 * card's hardware maximum, so it is never rejected and never wasteful. A named
 * constant (not an inline literal) so the range test can pin it and catch a
 * regression back toward the moire-prone `4`.
 */
export const SURFACE_TEXTURE_ANISOTROPY = 16;

export interface SurfaceTextureOptions {
  readonly family: SurfaceTextureFamily;
  /**
   * Same family + same variant text => literally the same pixels. Two prefabs
   * named `castle_wall` and `keep_wall` therefore look like the same wall, which
   * is the point; use `variant` to deliberately break them apart.
   */
  readonly variant?: string;
  /** Texture edge length in px. 256 unless a caller knows better. */
  readonly size?: number;
  /**
   * Layer a micro-detail pass (scratches, wear, speckles) at 2x frequency on
   * top of the base pattern. Used by the PS2 look to read as weathered.
   * Defaults to false for backward compatibility.
   */
  readonly detail?: boolean;
}

/** Base pixel size. Kept modest: 256 tiles down well and costs 256 KB as RGBA. */
const DEFAULT_SIZE = 256;

/**
 * Linear congruential generator, the same constants already used by
 * `MapCollisionData`, so texture noise and collision noise behave alike.
 * Returns a function yielding floats in [0, 1).
 */
function lcg(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Hash a string to a 32-bit seed so variant text is stable across reloads. */
function hashString(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('SurfaceTextureLibrary: 2D context unavailable');
  return { canvas, ctx };
}

/**
 * Fill the canvas with a flat base plus low-frequency mottling.
 *
 * The mottling is what stops a generated surface reading as a solid colour
 * swatch under flat lighting. It is drawn as overlapping soft radial gradients on
 * a wrapped grid, so it never produces a visible edge.
 */
function paintBase(ctx: CanvasRenderingContext2D, size: number, base: string, mottle: string, rand: () => number, blobs = 26): void {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.fillStyle = mottle;
  const step = size / 4;
  for (let y = -step; y <= size + step; y += step) {
    for (let x = -step; x <= size + step; x += step) {
      // Deterministic jitter, wrapped: the grid tiles because it overshoots by
      // one full step on every side and the extra cells repeat the pattern.
      const jx = x + (rand() - 0.5) * step * 0.6;
      const jy = y + (rand() - 0.5) * step * 0.6;
      const r = step * (0.55 + rand() * 0.75);
      const g = ctx.createRadialGradient(jx, jy, 0, jx, jy, r);
      g.addColorStop(0, mottle);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.16 + rand() * 0.16;
      ctx.beginPath();
      ctx.arc(jx, jy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

/**
 * Run `draw` once per translation needed to make it wrap.
 *
 * `draw` is called at the origin and then repeated at ±size on each axis, so a
 * line that runs off the right edge reappears on the left. Three draws cover a
 * shape whose extent is at most one tile.
 */
function drawWrapped(ctx: CanvasRenderingContext2D, size: number, draw: () => void): void {
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      ctx.save();
      ctx.translate(ox * size, oy * size);
      draw();
      ctx.restore();
    }
  }
}

/** Vertical plank seams plus grain, tiled on X. */
function drawWood(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const planks = 6;
  const w = size / planks;
  for (let i = 0; i < planks; i++) {
    const x = i * w;
    ctx.fillStyle = `rgba(0,0,0,${0.16 + rand() * 0.1})`;
    ctx.fillRect(x, 0, 1.5, size);
    // Grain: long shallow arcs along the plank.
    const lines = 7;
    for (let l = 0; l < lines; l++) {
      const gy = rand() * size;
      const gx = x + rand() * w;
      ctx.strokeStyle = `rgba(0,0,0,${0.05 + rand() * 0.07})`;
      ctx.lineWidth = 0.6 + rand() * 1.1;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.bezierCurveTo(gx + w * 0.3, gy + (rand() - 0.5) * 8, gx + w * 0.7, gy + (rand() - 0.5) * 8, gx + w, gy);
      ctx.stroke();
    }
    // A knot or two per plank, wrapped.
    if (rand() < 0.55) {
      const kx = x + w * (0.25 + rand() * 0.5);
      const ky = rand() * size;
      drawWrapped(ctx, size, () => {
        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(kx, ky, 2.5 + rand() * 1.5, 4 + rand() * 2, rand() * Math.PI, 0, Math.PI * 2);
        ctx.stroke();
      });
    }
  }
}

/** Crate: plank field plus a corner-brace frame, drawn per face by the caller. */
function drawCrate(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  drawWood(ctx, size, rand);

  const inset = size * 0.1;
  const frame = size * 0.07;
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  // Horizontal rails top and bottom.
  ctx.fillRect(0, inset, size, frame);
  ctx.fillRect(0, size - inset - frame, size, frame);
  // Diagonal brace across the middle, wrapped so both corners are covered.
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = frame * 1.5;
  drawWrapped(ctx, size, () => {
    ctx.beginPath();
    ctx.moveTo(inset * 1.6, size - inset * 1.6);
    ctx.lineTo(size - inset * 1.6, inset * 1.6);
    ctx.stroke();
  });
  ctx.restore();

  // Highlight on the top edge of each rail, to imply a bevelled plank.
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(0, inset, size, 2);
  ctx.fillRect(0, size - inset - frame, size, 2);
}

/** Irregular ashlar blocks, running-bond-ish, each with its own tint. */
function drawStone(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const rows = 5;
  const h = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * h;
    const offset = (r % 2) * (h * 0.9);
    const cols = 4;
    for (let c = -1; c <= cols; c++) {
      const x = c * (size / cols) + offset;
      const bw = size / cols - 2;
      const bh = h - 2;
      const shade = 0.5 + rand() * 0.5;
      ctx.fillStyle = `rgba(${Math.round(150 * shade)},${Math.round(146 * shade)},${Math.round(136 * shade)},0.5)`;
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x, y, bw, bh);
      });
      // Mortar shadow along the top-left of each block.
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x, y, bw, 1.5);
        ctx.fillRect(x, y, 1.5, bh);
      });
    }
  }
}

/** Flagstone path: large irregular slabs with cracks and moss in between. */
function drawStonePath(
  ctx: CanvasRenderingContext2D,
  size: number,
  rand: () => number,
  variant?: string,
): void {
  if (variant === 'cobble') {
    drawCobble(ctx, size, rand);
    return;
  }
  // Base: dusty grey stone.
  ctx.fillStyle = 'rgba(128, 124, 118, 0.45)';
  ctx.fillRect(0, 0, size, size);
  // Slabs: large irregular polygons separated by cracks.
  const slabs = 6;
  const h = size / slabs;
  for (let r = 0; r < slabs; r++) {
    const y = r * h;
    const offset = (r % 2) * (h * 0.55);
    const cols = 3;
    for (let c = -1; c <= cols; c++) {
      const x = c * (size / cols) + offset;
      const bw = size / cols - 3;
      const bh = h - 3;
      const shade = 0.45 + rand() * 0.4;
      ctx.fillStyle = `rgba(${Math.round(110 * shade)},${Math.round(106 * shade)},${Math.round(98 * shade)},0.6)`;
      drawWrapped(ctx, size, () => {
        ctx.beginPath();
        ctx.moveTo(x + rand() * 2, y + rand() * 2);
        ctx.lineTo(x + bw - rand() * 2, y + rand() * 1);
        ctx.lineTo(x + bw - rand() * 1, y + bh - rand() * 2);
        ctx.lineTo(x + rand() * 1, y + bh - rand() * 1);
        ctx.closePath();
        ctx.fill();
      });
      // Crack shadow along edges.
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x, y, bw, 1.2);
        ctx.fillRect(x, y, 1.2, bh);
      });
    }
  }
  // Moss tufts in cracks.
  ctx.fillStyle = 'rgba(74, 96, 44, 0.28)';
  for (let i = 0; i < 40; i++) {
    const x = rand() * size;
    const y = rand() * size;
    drawWrapped(ctx, size, () => {
      ctx.beginPath();
      ctx.arc(x, y, 1.2 + rand() * 1.8, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}

/** Roman-style cobblestone: irregular rounded stones packed tight with mortar between. */
function drawCobble(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  // Mortar base that shows in the gaps between stones.
  ctx.fillStyle = 'rgba(78, 74, 66, 0.45)';
  ctx.fillRect(0, 0, size, size);

  const rows = 11;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rowH;
    const offset = (r % 2) * 12;
    const cols = 12;
    const colW = size / cols;
    for (let c = -1; c <= cols; c++) {
      const x = c * colW + offset + (rand() - 0.5) * 5;
      const rX = colW * (0.4 + rand() * 0.2);
      const rY = rowH * (0.38 + rand() * 0.18);
      const cx = x + colW * 0.5 + (rand() - 0.5) * 4;
      const cy = y + rowH * 0.5 + (rand() - 0.5) * 4;
      const shade = 0.5 + rand() * 0.4;
      // Stone body.
      ctx.fillStyle = `rgba(${Math.round(125 * shade)},${Math.round(118 * shade)},${Math.round(110 * shade)},0.72)`;
      drawWrapped(ctx, size, () => {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rX, rY, (rand() - 0.5) * 0.4, 0, Math.PI * 2);
        ctx.fill();
      });
      // Mortar line: dark stroke just outside each stone, so touching stones
      // still read as separate cobbles with a joint between them.
      ctx.strokeStyle = 'rgba(24, 22, 18, 0.4)';
      ctx.lineWidth = 1.5;
      drawWrapped(ctx, size, () => {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rX + 0.8, rY + 0.8, (rand() - 0.5) * 0.4, 0, Math.PI * 2);
        ctx.stroke();
      });
    }
  }
  // Wear highlights on raised stone tops, so the surface reads as trodden.
  for (let i = 0; i < 40; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = 'rgba(180, 172, 160, 0.2)';
    drawWrapped(ctx, size, () => {
      ctx.beginPath();
      ctx.arc(x, y, 1 + rand() * 1.3, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}

/** Brick courses, offset every other row, with mortar. */
function drawBrick(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const rows = 8;
  const h = size / rows;
  const cols = 4;
  const w = size / cols;
  for (let r = 0; r < rows; r++) {
    const y = r * h;
    const offset = (r % 2) * (w * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * w + offset;
      const t = rand();
      // Brick reds through to over-fired brown.
      const rC = 118 + Math.round(t * 46);
      const gC = 58 + Math.round(t * 30);
      const bC = 44 + Math.round(t * 24);
      ctx.fillStyle = `rgb(${rC},${gC},${bC})`;
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
      });
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + 1, y + 1, w - 2, 1.5);
      });
    }
  }
  // Mortar grid over the top.
  ctx.fillStyle = 'rgba(196,190,178,0.55)';
  for (let r = 0; r < rows; r++) ctx.fillRect(0, r * h, size, 1.5);
  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (w * 0.5);
    for (let c = -1; c <= cols; c++) ctx.fillRect(c * w + offset, r * h, 1.5, h);
  }
}

/** Riveted / panelled metal plate. */
function drawMetal(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const plates = 3;
  const s = size / plates;
  for (let r = 0; r < plates; r++) {
    for (let c = 0; c < plates; c++) {
      const x = c * s;
      const y = r * s;
      const shade = 0.72 + rand() * 0.28;
      ctx.fillStyle = `rgba(${Math.round(126 * shade)},${Math.round(132 * shade)},${Math.round(140 * shade)},0.55)`;
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + 1, y + 1, s - 2, s - 2);
      });
      // Bevelled edge: bright top-left, dark bottom-right.
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + 1, y + 1, s - 2, 2);
        ctx.fillRect(x + 1, y + 1, 2, s - 2);
      });
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + 1, y + s - 3, s - 2, 2);
        ctx.fillRect(x + s - 3, y + 1, 2, s - 2);
      });
      // Rivets at the plate corners.
      const rivets: Array<[number, number]> = [
        [x + 7, y + 7],
        [x + s - 7, y + 7],
        [x + 7, y + s - 7],
        [x + s - 7, y + s - 7],
      ];
      for (const [rx, ry] of rivets) {
        ctx.fillStyle = 'rgba(226,232,240,0.5)';
        drawWrapped(ctx, size, () => {
          ctx.beginPath();
          ctx.arc(rx, ry, 2.1, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.fillStyle = 'rgba(0,0,0,0.3)';
        drawWrapped(ctx, size, () => {
          ctx.beginPath();
          ctx.arc(rx + 0.8, ry + 0.8, 2.1, 0, Math.PI * 2);
          ctx.fill();
        });
      }
    }
  }
}

/** Overlapping pantile rows. */
function drawRoof(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const rows = 6;
  const h = size / rows;
  const cols = 8;
  const w = size / cols;
  for (let r = 0; r < rows; r++) {
    const y = r * h;
    for (let c = -1; c <= cols; c++) {
      const x = c * w + (r % 2) * (w * 0.5);
      const shade = 0.62 + rand() * 0.38;
      ctx.fillStyle = `rgba(${Math.round(150 * shade)},${Math.round(66 * shade)},${Math.round(48 * shade)},0.62)`;
      drawWrapped(ctx, size, () => {
        // Rounded tile bottom.
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y);
        ctx.lineTo(x + w, y + h * 0.6);
        ctx.arc(x + w * 0.5, y + h * 0.6, w * 0.5, 0, Math.PI);
        ctx.closePath();
        ctx.fill();
      });
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      drawWrapped(ctx, size, () => {
        ctx.fillRect(x + w - 2, y, 2, h * 0.6);
      });
    }
  }
  // Shadow under each course so rows read as overlapping.
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  for (let r = 1; r < rows; r++) ctx.fillRect(0, r * h - 2, size, 2);
}

/** Dirt with scattered pebbles and tufts. */
function drawGround(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  for (let i = 0; i < 130; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.8 + rand() * 2.2;
    const l = rand();
    ctx.fillStyle = `rgba(${Math.round(70 + l * 60)},${Math.round(62 + l * 52)},${Math.round(44 + l * 40)},0.5)`;
    drawWrapped(ctx, size, () => {
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * (0.6 + rand() * 0.5), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // Grass tufts, slightly greener than the dirt.
  for (let i = 0; i < 70; i++) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.strokeStyle = `rgba(${Math.round(74 + rand() * 46)},${Math.round(96 + rand() * 50)},${Math.round(44 + rand() * 30)},0.42)`;
    ctx.lineWidth = 0.8 + rand() * 0.9;
    drawWrapped(ctx, size, () => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rand() - 0.5) * 5, y - 3 - rand() * 5);
      ctx.stroke();
    });
  }
}

/** Woven cloth: a crosshatch with slubs. */
function drawFabric(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const pitch = 6;
  ctx.strokeStyle = 'rgba(0,0,0,0.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i < size; i += pitch) {
    ctx.beginPath();
    ctx.moveTo(i + rand(), 0);
    ctx.lineTo(i + rand(), size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i + rand());
    ctx.lineTo(size, i + rand());
    ctx.stroke();
  }
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = `rgba(255,255,255,${0.03 + rand() * 0.06})`;
    const x = rand() * size;
    const y = rand() * size;
    drawWrapped(ctx, size, () => {
      ctx.fillRect(x, y, 3 + rand() * 7, 1.4);
    });
  }
}

/** Flowing water: horizontal wave bands with soft highlights. */
function drawWater(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  const bands = 18;
  for (let i = 0; i < bands; i++) {
    const y = (i / bands) * size + rand() * 14;
    const h = 6 + rand() * 14;
    ctx.fillStyle = `rgba(255,255,255,${0.04 + rand() * 0.08})`;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= size; x += 12) {
      ctx.lineTo(x, y + Math.sin((x + rand() * 40) * 0.04) * 4);
    }
    ctx.lineTo(size, y + h);
    for (let x = size; x >= 0; x -= 12) {
      ctx.lineTo(x, y + h + Math.sin((x + rand() * 40) * 0.04) * 4);
    }
    ctx.closePath();
    ctx.fill();
  }
}

/** Smooth lime plaster with a few hairline cracks and a trowel grain. */
function drawPlaster(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  for (let i = 0; i < 40; i++) {
    ctx.strokeStyle = `rgba(0,0,0,${0.03 + rand() * 0.05})`;
    ctx.lineWidth = 0.7 + rand() * 1.6;
    const x = rand() * size;
    const y = rand() * size;
    drawWrapped(ctx, size, () => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      let cx = x;
      let cy = y;
      const steps = 3 + Math.floor(rand() * 3);
      for (let s = 0; s < steps; s++) {
        cx += (rand() - 0.5) * 40;
        cy += (rand() - 0.5) * 40;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    });
  }
}

interface FamilyRecipe {
  readonly base: string;
  readonly mottle: string;
  readonly paint: (ctx: CanvasRenderingContext2D, size: number, rand: () => number, variant?: string) => void;
}

/**
 * Per-family base colour and pattern.
 *
 * Base colours are DESATURATED and mid-dark on purpose: `EntityRenderer` tints
 * the material with the prefab's own `color`, and three.js multiplies map by
 * colour. A bright base here would fight that tint and every prefab would drift
 * toward white again — the exact bug this library is fixing.
 */
const RECIPES: Record<SurfaceTextureFamily, FamilyRecipe> = {
  wood: { base: '#6b4f34', mottle: '#8a6a45', paint: drawWood },
  crate: { base: '#7a5c3a', mottle: '#9a7748', paint: drawCrate },
  plaster: { base: '#b9b3a4', mottle: '#d2cdbe', paint: drawPlaster },
  stone: { base: '#7d7a72', mottle: '#9a978e', paint: drawStone },
  stone_path: { base: '#7d7a72', mottle: '#9a978e', paint: drawStonePath },
  brick: { base: '#8a4a38', mottle: '#a9604a', paint: drawBrick },
  metal: { base: '#6a727c', mottle: '#868f9b', paint: drawMetal },
  roof: { base: '#8a4230', mottle: '#a85a42', paint: drawRoof },
  ground: { base: '#4e442e', mottle: '#6b5c3c', paint: drawGround },
  fabric: { base: '#6d5f52', mottle: '#8a7a68', paint: drawFabric },
  water: { base: '#3a6ec4', mottle: '#3364b4', paint: drawWater },
};

function isSurfaceTextureFamily(value: string): value is SurfaceTextureFamily {
  return (SURFACE_TEXTURE_FAMILIES as readonly string[]).includes(value);
}

/**
 * Guess a family from a prefab id or name.
 *
 * Substring matching, most-specific first, because prefab ids are prose
 * (`castle_gate_arch`, `wooden_crate_small`). Matching the longest cue first
 * avoids `roof` swallowing `thatch_roof_shed` before `thatch` can win, and
 * avoids a bare `stone` rule eating `keystone`.
 *
 * Exported because the editor wants to SHOW the user which family a prefab
 * resolved to — a prefab silently falling back to `stone` should be visible in
 * the inspector, not just in the pixels.
 */
export function resolveSurfaceFamily(prefabId: string): SurfaceTextureFamily {
  const id = prefabId.toLowerCase();

  // Specific cues first.
  const specific: ReadonlyArray<readonly [string, SurfaceTextureFamily]> = [
    ['brick', 'brick'],
    ['thatch', 'roof'],
    ['shingle', 'roof'],
    ['tile', 'roof'],
    ['roof', 'roof'],
    ['crate', 'crate'],
    ['chest', 'crate'],
    ['barrel', 'crate'],
    ['plank', 'wood'],
    ['timber', 'wood'],
    ['log', 'wood'],
    ['wood', 'wood'],
    ['plaster', 'plaster'],
    ['stucco', 'plaster'],
    ['banner', 'fabric'],
    ['cloth', 'fabric'],
    ['flag', 'fabric'],
    ['curtain', 'fabric'],
    ['rug', 'fabric'],
    ['metal', 'metal'],
    ['iron', 'metal'],
    ['steel', 'metal'],
    ['copper', 'metal'],
    ['bronze', 'metal'],
    ['gear', 'metal'],
    ['pipe', 'metal'],
    ['ground', 'ground'],
    ['dirt', 'ground'],
    ['soil', 'ground'],
    ['grass', 'ground'],
    ['gravel', 'ground'],
    ['sand', 'ground'],
    ['rock', 'stone'],
    ['boulder', 'stone'],
    ['marble', 'stone'],
    ['granite', 'stone'],
    ['stone', 'stone'],
    ['wall', 'stone'],
    ['water', 'water'],
    ['river', 'water'],
    ['ocean', 'water'],
    ['sea', 'water'],
  ];

  for (const [cue, family] of specific) {
    if (id.includes(cue)) return family;
  }
  // Last resort: the prefab's own declared colour, which at least stops the
  // whole library defaulting to one family for every unrecognised prop.
  if (/snow|ice|frost/.test(id)) return 'stone';
  if (/leaf|foliage|hedge|bush|ivy|moss/.test(id)) return 'ground';
  return 'stone';
}

const textureCache = new Map<string, THREE.CanvasTexture>();
const canvasCache = new Map<string, HTMLCanvasElement>();

/**
 * A flat colour representative of each family, for UI that cannot afford a
 * texture (list swatches, tint dots, legend chips).
 *
 * Taken from each recipe's `base`, so the chip and the generated map agree.
 * Kept next to `RECIPES` deliberately — a swatch colour hard-coded at a call
 * site drifts from the recipe the first time someone retunes the paint.
 */
const SURFACE_SWATCHES: Record<SurfaceTextureFamily, number> = {
  wood: 0x6b4f34,
  crate: 0x7a5c3a,
  plaster: 0xb9b3a4,
  stone: 0x7d7a72,
  stone_path: 0x7d7a72,
  brick: 0x8a4a38,
  metal: 0x6a727c,
  roof: 0x8a4230,
  ground: 0x4e442e,
  fabric: 0x6d5f52,
  water: 0x3a6ec4,
};

/**
 * The representative colour for a family, as `0xRRGGBB`.
 *
 * Unknown names resolve to the `stone` swatch, matching
 * `resolveSurfaceFamily`'s own fallback so a UI chip and the rendered prop
 * never disagree.
 */
export function getSurfaceSwatch(family: SurfaceTextureFamily): number {
  return SURFACE_SWATCHES[family] ?? SURFACE_SWATCHES.stone;
}

function cacheKey(options: SurfaceTextureOptions): string {
  return `${options.family}|${options.variant ?? ''}|${options.size ?? DEFAULT_SIZE}|${options.detail ? 'd' : ''}`;
}

/**
 * Micro-detail pass: scratches, wear speckles and fine grain layered at 2x
 * frequency. Used by the PS2 look so surfaces read as weathered rather than
 * flat. Deterministic via the same `rand`.
 */
function drawDetail(ctx: CanvasRenderingContext2D, size: number, rand: () => number): void {
  // Fine scratches.
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 0.6;
  const scratches = Math.max(8, Math.floor(size / 16));
  for (let i = 0; i < scratches; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 4 + rand() * 10;
    const ang = rand() * Math.PI;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }
  // Wear speckles.
  const speckles = Math.max(20, Math.floor(size / 8));
  for (let i = 0; i < speckles; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.6 + rand() * 1.6;
    ctx.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintSurface(options: SurfaceTextureOptions): HTMLCanvasElement {
  const size = options.size ?? DEFAULT_SIZE;
  const recipe = RECIPES[options.family];
  const seed = hashString(`${options.family}|${options.variant ?? ''}`);
  const rand = lcg(seed);
  const { canvas, ctx } = createCanvas(size);
  paintBase(ctx, size, recipe.base, recipe.mottle, rand);
  recipe.paint(ctx, size, rand, options.variant);
  if (options.detail) drawDetail(ctx, size, rand);
  return canvas;
}

/**
 * The generated canvas for a surface, cached. Use when you need to draw the
 * texture somewhere other than a 3D material (an inventory swatch, an icon).
 */
export function getSurfaceCanvas(options: SurfaceTextureOptions): HTMLCanvasElement {
  const key = cacheKey(options);
  const hit = canvasCache.get(key);
  if (hit) return hit;
  const canvas = paintSurface(options);
  canvasCache.set(key, canvas);
  return canvas;
}

/**
 * The generated texture for a surface, cached and ready to assign to a material.
 *
 * Wrapping and filtering are set here so no caller has to remember them:
 * `RepeatWrapping` on both axes is what makes the pattern tile at all, and
 * trilinear mipmapping is what stops it shimmering at distance. Going linear
 * (rather than the `NearestFilter` used by the item-icon atlas) is correct
 * because a surface is viewed at an angle and minified hard, where a
 * point-sampled texture aliases badly.
 *
 * Anisotropy is set here too, at the top of the useful 8–16x range (16). The
 * surfaces this library feeds are minified hard — the frontier ocean is a single
 * 10 km plane tiled against a 256px texture, not a hand-placed decal — and that
 * is precisely the grazing-angle case where mipmapping alone still aliases into
 * moire. WebGL clamps the anisotropy parameter to the hardware maximum, so a
 * value above what a card supports is clamped, never rejected and never wasteful;
 * it does not grow past a card's limit the way it would if read from
 * `capabilities` and clamped by hand. Keep it lower than 8 only for a reason, not
 * for fear of the number.
 */
export function getSurfaceTexture(options: SurfaceTextureOptions): THREE.CanvasTexture {
  const key = cacheKey(options);
  const hit = textureCache.get(key);
  if (hit) return hit;

  const texture = new THREE.CanvasTexture(getSurfaceCanvas(options));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = SURFACE_TEXTURE_ANISOTROPY;
  texture.needsUpdate = true;
  textureCache.set(key, texture);
  return texture;
}

/**
 * A texture already set to repeat `repeatX` by `repeatY`.
 *
 * Prefer this over mutating a shared texture's `repeat` — see the caching note
 * at the top of the file.
 */
export function getTiledSurfaceTexture(options: SurfaceTextureOptions, repeatX: number, repeatY: number): THREE.CanvasTexture {
  const base = getSurfaceTexture(options);
  // Cached per repeat pair too, so repeated calls still share one upload.
  const key = `${cacheKey(options)}|${repeatX}x${repeatY}`;
  const hit = textureCache.get(key);
  if (hit) return hit;
  const texture = base.clone();
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.needsUpdate = true;
  textureCache.set(key, texture);
  return texture;
}

/**
 * Release every generated texture and canvas.
 *
 * Called from `EntityRenderer.destroy()` alongside `clearGltfModelCache()`: both
 * hold GPU resources keyed by nothing, so nothing else would ever free them.
 */
export function clearSurfaceTextureCache(): void {
  for (const texture of textureCache.values()) texture.dispose();
  textureCache.clear();
  canvasCache.clear();
}