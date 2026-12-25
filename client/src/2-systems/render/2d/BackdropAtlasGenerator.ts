import * as THREE from 'three';
import type { SpriteAtlas2D, SpriteFrame2D } from '@engine/2-systems/render/2d/TwoDTypes';

export type BackdropVariant = 'mountains' | 'sea' | 'forest' | 'lowlands';

export interface BackdropOptions {
  width?: number;
  height?: number;
  skyTop?: string;
  skyHorizon?: string;
  sunMoon?: 'sun' | 'moon' | 'none';
  /** Which backdrop to draw. Defaults to the mountainous hub view. */
  variant?: BackdropVariant;
  includeVillage?: boolean;
}

interface BackdropBody {
  cx: number;
  cy: number;
  r: number;
  fill: string;
  opacity: number;
}

export interface BackdropShape {
  points: ReadonlyArray<readonly [number, number]>;
  fill: string;
  opacity?: number;
}

export interface BackdropScene {
  width: number;
  height: number;
  skyTop: string;
  skyHorizon: string;
  shapes: readonly BackdropShape[];
  body: BackdropBody | null;
}

const DEFAULT_WIDTH = 2048;
const DEFAULT_HEIGHT = 768;

export function resolveBackdropSunMoon(options: BackdropOptions): NonNullable<BackdropOptions['sunMoon']> {
  return options.sunMoon ?? 'none';
}

export function resolveBackdropVariant(options: BackdropOptions): BackdropVariant {
  return options.variant ?? 'mountains';
}

function seeded01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** A smooth, deterministic hill line sampled across 0..1. */
function hillPoints(
  width: number,
  height: number,
  baseY: number,
  amplitude: number,
  frequency: number,
  step = 0.01,
): BackdropShape['points'] {
  const points: Array<[number, number]> = [[0, height]];
  for (let x = 0; x <= 1 + 1e-9; x += step) {
    const clamped = Math.min(1, x);
    const y = baseY
      + Math.sin(clamped * frequency) * amplitude
      + Math.cos(clamped * frequency * 0.7) * amplitude * 0.5;
    points.push([clamped * width, y * height]);
  }
  points.push([width, height]);
  return points;
}

/** A jagged conifer treeline: tall spikes alternate with rounded gaps. */
function treelinePoints(
  width: number,
  height: number,
  baseY: number,
  spikeHeight: number,
  seed: number,
): BackdropShape['points'] {
  const points: Array<[number, number]> = [[0, height]];
  const spikes = 42;
  for (let i = 0; i <= spikes; i += 1) {
    const x = (i / spikes) * width;
    const jitter = seeded01(seed + i * 1.37);
    const y = (baseY - spikeHeight * (0.55 + jitter * 0.45)) * height;
    points.push([x, y]);
    if (i < spikes) points.push([x + width / spikes / 2, baseY * height]);
  }
  points.push([width, height]);
  return points;
}

/** A jagged mountain range with one authored summit at (peakX, peakY) fractions. */
function mountainRangePoints(
  width: number,
  height: number,
  baseY: number,
  peakXFrac: number,
  peakYFrac: number,
  seed: number,
): BackdropShape['points'] {
  const points: Array<[number, number]> = [[0, height]];
  const steps = 24;
  // The authored summit comes first in the walk so the silhouette is anchored
  // to a fixed, testable coordinate (0.4w, 0.18h) rather than a random ridge.
  const peak: [number, number] = [peakXFrac * width, peakYFrac * height];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = t * width;
    const ridge = baseY - Math.abs(t - peakXFrac) * 0.9 - seeded01(seed + i * 2.11) * 0.06;
    points.push([x, Math.max(peakYFrac + 0.02, ridge) * height]);
  }
  // Insert the exact summit at its x position.
  let insertAt = points.findIndex(([x]) => x > peak[0]);
  if (insertAt < 0) insertAt = points.length;
  points.splice(insertAt, 0, peak);
  points.push([width, height]);
  return points;
}

function villageSilhouettePoints(width: number, height: number): BackdropShape['points'] {
  // A rooflined hamlet along the bottom edge, drawn as one filled silhouette.
  const baseY = height;
  const roofY = height * 0.82;
  const points: Array<[number, number]> = [[0, baseY]];
  const houses: Array<[number, number, number]> = [
    [0.30, 0.055, 0.05], [0.365, 0.04, 0.075], [0.42, 0.065, 0.045],
    [0.50, 0.045, 0.08], [0.555, 0.06, 0.05], [0.63, 0.042, 0.07],
  ];
  for (const [fx, wFrac, hFrac] of houses) {
    const x0 = fx * width;
    const x1 = (fx + wFrac) * width;
    const eaveY = baseY - hFrac * height;
    points.push([x0, eaveY]);
    points.push([(x0 + x1) / 2, roofY - hFrac * height * 0.6]);
    points.push([x1, eaveY]);
  }
  points.push([width, baseY]);
  return points;
}

export function buildBackdropScene(options: BackdropOptions = {}): BackdropScene {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const variant = resolveBackdropVariant(options);
  const body: BackdropBody | null = resolveBackdropSunMoon(options) === 'sun'
    ? { cx: width * 0.78, cy: height * 0.22, r: 34, fill: '#fbbf24', opacity: 1 }
    : resolveBackdropSunMoon(options) === 'moon'
      ? { cx: width * 0.78, cy: height * 0.22, r: 26, fill: '#e2e8f0', opacity: 1 }
      : null;

  if (variant === 'sea') {
    return {
      width, height,
      skyTop: options.skyTop ?? '#0f2a3d',
      skyHorizon: options.skyHorizon ?? '#3d7a9e',
      shapes: [
        // Headland on the left, then three descending water bands.
        { fill: '#123b52', points: [[0, height], [0, height * 0.38], [width * 0.16, height * 0.52], [width * 0.30, height * 0.62], [width * 0.34, height], [0, height]] },
        { fill: '#0d2a3d', points: hillPoints(width, height, 0.60, 0.015, 5, 0.02) },
        { fill: '#081b28', points: hillPoints(width, height, 0.74, 0.012, 7, 0.02) },
        { fill: '#123b52', opacity: 0.55, points: hillPoints(width, height, 0.86, 0.008, 9, 0.025) },
      ],
      body,
    };
  }
  if (variant === 'forest') {
    return {
      width, height,
      skyTop: options.skyTop ?? '#10241a',
      skyHorizon: options.skyHorizon ?? '#2e5a3a',
      shapes: [
        { fill: '#14251a', points: treelinePoints(width, height, 0.52, 0.20, 3.1) },
        { fill: '#0e1a12', points: treelinePoints(width, height, 0.66, 0.17, 7.7) },
        { fill: '#081009', points: treelinePoints(width, height, 0.80, 0.14, 13.3) },
        // Sunlit clearing at the bottom centre.
        { fill: '#2a4a2a', points: [[width * 0.34, height], [width * 0.44, height * 0.86], [width * 0.58, height * 0.86], [width * 0.68, height]] },
      ],
      body,
    };
  }
  if (variant === 'lowlands') {
    return {
      width, height,
      skyTop: options.skyTop ?? '#7ab5e8',
      skyHorizon: options.skyHorizon ?? '#cfe8f7',
      shapes: [
        { fill: '#6a8a52', points: hillPoints(width, height, 0.46, 0.05, 4) },
        { fill: '#4a5a3a', points: hillPoints(width, height, 0.58, 0.045, 6) },
        { fill: '#5a5a3a', points: hillPoints(width, height, 0.70, 0.03, 8) },
        { fill: '#8a9a5a', points: hillPoints(width, height, 0.82, 0.02, 10) },
        { fill: '#3f5233', points: hillPoints(width, height, 0.92, 0.015, 12) },
      ],
      body,
    };
  }
  // mountains (default)
  const shapes: BackdropShape[] = [
    { fill: '#33415e', points: mountainRangePoints(width, height, 0.42, 0.4, 0.18, 5.2) },
    { fill: '#232c42', points: mountainRangePoints(width, height, 0.58, 0.68, 0.34, 9.4) },
    { fill: '#161d2e', points: mountainRangePoints(width, height, 0.74, 0.22, 0.52, 14.1) },
  ];
  if (options.includeVillage !== false) {
    shapes.push({ fill: '#000000', points: villageSilhouettePoints(width, height) });
  }
  return {
    width, height,
    skyTop: options.skyTop ?? '#0f172a',
    skyHorizon: options.skyHorizon ?? '#2a4a73',
    shapes,
    body,
  };
}

function pointsToSvg(points: ReadonlyArray<readonly [number, number]>): string {
  return points.map(([x, y]) => `${x},${y}`).join(' ');
}

export function buildBackdropSVG(options: BackdropOptions = {}): string {
  const scene = buildBackdropScene(options);
  const polygons = scene.shapes
    .map((shape) => `<polygon points="${pointsToSvg(shape.points)}" fill="${shape.fill}"${shape.opacity !== undefined ? ` opacity="${shape.opacity}"` : ''}/>`)
    .join('');
  const body = scene.body
    ? `<circle cx="${scene.body.cx}" cy="${scene.body.cy}" r="${scene.body.r}" fill="${scene.body.fill}"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${scene.width}" height="${scene.height}" viewBox="0 0 ${scene.width} ${scene.height}">`
    + `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${scene.skyTop}"/>`
    + `<stop offset="1" stop-color="${scene.skyHorizon}"/>`
    + `</linearGradient></defs>`
    + `<rect width="${scene.width}" height="${scene.height}" fill="url(#sky)"/>`
    + body
    + polygons
    + `</svg>`;
}

/**
 * Rasterize the backdrop scene into a texture atlas. Canvas 2D only; throws
 * where canvas is unavailable (headless test envs) — callers catch and keep
 * the procedural dome instead of crashing the frame.
 */
function paintBackdropScene(ctx: CanvasRenderingContext2D, scene: BackdropScene, offsetX: number): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, scene.height);
  gradient.addColorStop(0, scene.skyTop);
  gradient.addColorStop(1, scene.skyHorizon);
  ctx.fillStyle = gradient;
  ctx.fillRect(offsetX, 0, scene.width, scene.height);
  if (scene.body) {
    ctx.fillStyle = scene.body.fill;
    ctx.globalAlpha = scene.body.opacity;
    ctx.beginPath();
    ctx.arc(scene.body.cx, scene.body.cy, scene.body.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (const shape of scene.shapes) {
    ctx.fillStyle = shape.fill;
    ctx.globalAlpha = shape.opacity ?? 1;
    ctx.beginPath();
    shape.points.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
  }
}

export function generateBackdropAtlas(options: BackdropOptions = {}): SpriteAtlas2D {
  const scene = buildBackdropScene(options);
  const canvas = document.createElement('canvas');
  canvas.width = scene.width;
  canvas.height = scene.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('BackdropAtlasGenerator: 2D canvas context unavailable');
  paintBackdropScene(ctx, scene, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const frame: SpriteFrame2D = {
    id: 'backdrop', x: 0, y: 0, width: scene.width, height: scene.height, anchorX: 0.5, anchorY: 0,
  };
  return {
    id: 'backdrop_svg',
    texture,
    width: scene.width,
    height: scene.height,
    frames: { backdrop: frame },
    image: canvas,
  };
}

// ── 4-side panorama cylinder (per variant) ────────────────────────────────
//
// The hub/frontier sky replaces the old fullscreen quad with a camera-anchored
// cylinder skybox: one authored panorama per variant, wrapped once around the
// cylinder so turning the camera pans the authored scene across the viewport.
// The cylinder does NOT rotate with the camera (static under look-around), so
// the backdrop stays locked to the world instead of following the player's gaze.
// Each variant's texture is regenerated on variant change (variant-based texture
// swap on the cylinder mesh).

export const PANORAMA_PANEL_WIDTH = 1024;
export const PANORAMA_PANEL_HEIGHT = 384;

/** One authored variant's panorama texture, wrapped once around a cylinder. */
export interface BackdropVariantPanorama {
  readonly variant: BackdropVariant;
  readonly texture: THREE.Texture;
  readonly panelWidth: number;
  readonly panelHeight: number;
}

export function buildBackdropVariantPanorama(options: {
  variant?: BackdropVariant;
  panelWidth?: number;
  panelHeight?: number;
} = {}): BackdropScene {
  const variant = options.variant ?? 'mountains';
  return buildBackdropScene({
    variant,
    width: options.panelWidth ?? PANORAMA_PANEL_WIDTH,
    height: options.panelHeight ?? PANORAMA_PANEL_HEIGHT,
    sunMoon: 'none',
  });
}

/** Generates the `CanvasTexture` for one variant's panorama cylinder. The
 *  caller catches the canvas error in headless environments and falls back to
 *  the procedural dome. */
export function generateBackdropVariantPanorama(options: {
  variant?: BackdropVariant;
  panelWidth?: number;
  panelHeight?: number;
} = {}): BackdropVariantPanorama {
  const variant = options.variant ?? 'mountains';
  const panelWidth = options.panelWidth ?? PANORAMA_PANEL_WIDTH;
  const panelHeight = options.panelHeight ?? PANORAMA_PANEL_HEIGHT;
  const scene = buildBackdropVariantPanorama({ variant, panelWidth, panelHeight });
  const canvas = document.createElement('canvas');
  canvas.width = panelWidth;
  canvas.height = panelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('BackdropAtlasGenerator: 2D canvas context unavailable');
  paintBackdropScene(ctx, scene, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { variant, texture, panelWidth, panelHeight };
}
