// @vitest-environment happy-dom
//
// SurfaceTextureAtlas tests — the atlas packs many surface families into ONE
// GPU texture so the whole level shares a single texture bind. LRU eviction
// kicks in past 64 cells, falling evicted surfaces back to individual textures.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  clearSurfaceTextureAtlas,
  getAtlasTexture,
  resolveSurfaceTexture,
  atlasMaterialMap,
  atlasCellCount,
  evictedSurfaceCount,
} from '@engine/render/textures/SurfaceTextureAtlas';

// Mock 2D canvas context so the atlas can build in a headless environment.
const fakeCtx = {
  clearRect: () => {},
  drawImage: () => {},
  save: () => {},
  restore: () => {},
  translate: () => {},
  fillStyle: '',
  fillRect: () => {},
  beginPath: () => {},
  arc: () => {},
  stroke: () => {},
  lineTo: () => {},
  moveTo: () => {},
  closePath: () => {},
  ellipse: () => {},
  bezierCurveTo: () => {},
} as unknown as CanvasRenderingContext2D;
HTMLCanvasElement.prototype.getContext = (() => fakeCtx) as any;

// SurfaceTextureLibrary.getSurfaceCanvas and getTiledSurfaceTexture need
// working canvases so the atlas and individual textures can be built.
vi.mock('@engine/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/render/textures/SurfaceTextureLibrary')>();
  return {
    ...actual,
    getSurfaceCanvas: (options: { family: string; variant?: string; size?: number }): HTMLCanvasElement => {
      const canvas = document.createElement('canvas');
      canvas.width = options.size ?? 256;
      canvas.height = options.size ?? 256;
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      if (ctx) {
        ctx.fillStyle = '#8a6a45';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      return canvas;
    },
    getTiledSurfaceTexture: (
      options: { family: string; variant?: string },
      repeatX: number,
      repeatY: number,
    ): THREE.CanvasTexture => {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      if (ctx) {
        ctx.fillStyle = '#7d7a72';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      return new THREE.CanvasTexture(canvas);
    },
  };
});

afterEach(() => {
  clearSurfaceTextureAtlas();
});

describe('surface texture atlas', () => {
  it('resolves a surface to an atlas entry with UV windows', () => {
    const resolved = resolveSurfaceTexture('wood', 'pine', 256);
    expect(resolved.kind).toBe('atlas');
    if (resolved.kind !== 'atlas') throw new Error('expected atlas');
    const entry = resolved.entry;
    expect(entry.family).toBe('wood');
    expect(entry.variant).toBe('pine');
    expect(entry.sourceSize).toBe(256);
    expect(entry.uvOffset.x).toBeGreaterThanOrEqual(0);
    expect(entry.uvOffset.y).toBeGreaterThanOrEqual(0);
    expect(entry.uvRepeat.x).toBeGreaterThan(0);
    expect(entry.uvRepeat.y).toBeGreaterThan(0);
    expect(atlasCellCount()).toBe(1);
  });

  it('returns the same entry for the same family+variant+size', () => {
    const a = resolveSurfaceTexture('stone', 'cobble', 256);
    const b = resolveSurfaceTexture('stone', 'cobble', 256);
    if (a.kind !== 'atlas' || b.kind !== 'atlas') throw new Error('expected atlas');
    expect(a.entry).toBe(b.entry);
    expect(atlasCellCount()).toBe(1);
  });

  it('creates separate entries for different sizes', () => {
    const a = resolveSurfaceTexture('stone', 'cobble', 128);
    const b = resolveSurfaceTexture('stone', 'cobble', 256);
    if (a.kind !== 'atlas' || b.kind !== 'atlas') throw new Error('expected atlas');
    expect(a.entry).not.toBe(b.entry);
    expect(atlasCellCount()).toBe(2);
  });

  it('creates separate entries for different families', () => {
    resolveSurfaceTexture('wood', 'pine', 256);
    resolveSurfaceTexture('metal', 'iron', 256);
    expect(atlasCellCount()).toBe(2);
  });

  it('returns the shared atlas texture with all cells painted', () => {
    resolveSurfaceTexture('wood', 'pine', 256);
    resolveSurfaceTexture('stone', 'cobble', 256);
    const texture = getAtlasTexture();
    expect(texture).toBeDefined();
    expect(texture.image).toBeInstanceOf(HTMLCanvasElement);
    expect((texture.image as HTMLCanvasElement).width).toBe(1024);
    expect((texture.image as HTMLCanvasElement).height).toBe(1024);
  });

  it('atlasMaterialMap returns a clone with the entry UV window', () => {
    const resolved = resolveSurfaceTexture('brick', 'red', 256);
    if (resolved.kind !== 'atlas') throw new Error('expected atlas');
    const map = atlasMaterialMap(resolved.entry);
    expect(map).not.toBe(getAtlasTexture());
    expect(map.offset.x).toBeCloseTo(resolved.entry.uvOffset.x, 4);
    expect(map.offset.y).toBeCloseTo(resolved.entry.uvOffset.y, 4);
    expect(map.repeat.x).toBeCloseTo(resolved.entry.uvRepeat.x, 4);
    expect(map.repeat.y).toBeCloseTo(resolved.entry.uvRepeat.y, 4);
  });

  it('evicts the least-recently-used cell when the atlas is full', () => {
    // Fill the atlas completely (64 cells).
    for (let i = 0; i < 64; i += 1) {
      resolveSurfaceTexture('stone', `cobble_${i}`, 256);
    }
    expect(atlasCellCount()).toBe(64);
    expect(evictedSurfaceCount()).toBe(0);

    // Access cell 0 to make it recently used.
    resolveSurfaceTexture('stone', 'cobble_0', 256);

    // Add one more -> cell 1 (LRU, never re-accessed) should be evicted.
    resolveSurfaceTexture('wood', 'pine', 256);
    expect(atlasCellCount()).toBe(64);
    expect(evictedSurfaceCount()).toBe(1);

    // Cell 0 is still in the atlas (it was re-accessed).
    const r0 = resolveSurfaceTexture('stone', 'cobble_0', 256);
    expect(r0.kind).toBe('atlas');

    // Cell 1 was evicted. On re-access it is re-admitted to the atlas
    // (self-healing), evicting yet another LRU cell in the process.
    const r1 = resolveSurfaceTexture('stone', 'cobble_1', 256);
    expect(r1.kind).toBe('atlas');
    expect(evictedSurfaceCount()).toBe(1);
  });

  it('re-admits an evicted surface back into the atlas on next access', () => {
    // Fill the atlas.
    for (let i = 0; i < 64; i += 1) {
      resolveSurfaceTexture('stone', `cobble_${i}`, 256);
    }
    // Evict cell 0 by never re-accessing it and adding one more.
    resolveSurfaceTexture('wood', 'pine', 256);
    expect(evictedSurfaceCount()).toBe(1);

    // Re-access cell 0: it is immediately re-admitted to the atlas,
    // evicting another LRU cell in the process.
    const r0 = resolveSurfaceTexture('stone', 'cobble_0', 256);
    expect(r0.kind).toBe('atlas');
    expect(atlasCellCount()).toBe(64);
    // Some other cell must now be evicted.
    expect(evictedSurfaceCount()).toBe(1);
  });

  it('clears all cells and texture on reset', () => {
    resolveSurfaceTexture('wood', 'pine', 256);
    expect(atlasCellCount()).toBe(1);
    clearSurfaceTextureAtlas();
    expect(atlasCellCount()).toBe(0);
    expect(evictedSurfaceCount()).toBe(0);
  });
});
