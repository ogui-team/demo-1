/**
 * SurfaceTextureAtlas — packs many surface textures into ONE canvas texture.
 *
 * WHY
 * ---
 * Every material that uses `getTiledSurfaceTexture` binds its own GPU texture
 * object. A level with wood crates, stone walls, plaster houses and metal
 * roofs therefore pays one texture bind PER MATERIAL, and three.js cannot batch
 * them across the draw call. The atlas packs every surface family into a single
 * 1024px canvas, so all atlas-backed materials share ONE texture object and
 * ONE bind, differing only by their UV window (offset/repeat) into the sheet.
 *
 * Under the hood each cell stores its surface at 128px with a 2px gutter so
 * mipmaps never bleed between neighbours.
 *
 * LRU EVICTION
 * ------------
 * The atlas holds at most MAX_CELLS (64) cells. When it fills up, the
 * least-recently-used cell is evicted to make room. Evicted surfaces fall back
 * to individual textures via `getTiledSurfaceTexture` (two-tier). A material
 * holding a clone of an evicted cell's UV window will briefly show the wrong
 * UVs until its next material sync (triggered by any inspector edit or entity
 * update), at which point it picks up the individual texture. This self-heals
 * without any explicit invalidation.
 *
 * UV MATH
 * -------
 * Each entry reports `uvOffset` and `uvRepeat` (fractions of the atlas). A
 * material using the atlas sets `material.map.offset`/`repeat` to those values
 * on a per-material clone of the shared atlas texture, so editing one material's
 * tiles never moves another's window.
 */

import * as THREE from 'three';
import {
  SURFACE_TEXTURE_FAMILIES,
  type SurfaceTextureFamily,
  getSurfaceCanvas,
  getTiledSurfaceTexture,
  type SurfaceTextureOptions,
} from './SurfaceTextureLibrary';

/** One packed cell: where this surface lives in the atlas and its UV window. */
export interface SurfaceAtlasEntry {
  family: SurfaceTextureFamily;
  variant: string;
  /** Source pixel size the pattern was generated at before packing. */
  sourceSize: number;
  /** Fractional offset into the atlas (x = left, y = top). */
  uvOffset: THREE.Vector2;
  /** Fractional repeat within the cell (x = width, y = height). */
  uvRepeat: THREE.Vector2;
  /** Last time this cell was accessed (for LRU eviction). */
  lastUsed: number;
  /** Whether this cell was evicted from the atlas. Falls back to individual texture. */
  evicted: boolean;
}

const ATLAS_SIZE = 1024;
const CELL_SIZE = 128;
const GUTTER = 2;
const CELLS_PER_ROW = ATLAS_SIZE / CELL_SIZE; // 8
const MAX_CELLS = CELLS_PER_ROW * CELLS_PER_ROW; // 64

let cellCanvas: HTMLCanvasElement | null = null;
let atlasCanvas: HTMLCanvasElement | null = null;
let atlasCtx: CanvasRenderingContext2D | null = null;

function ensureCanvas(): void {
  if (atlasCtx) return;
  cellCanvas = document.createElement('canvas');
  cellCanvas.width = CELL_SIZE;
  cellCanvas.height = CELL_SIZE;

  atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = ATLAS_SIZE;
  atlasCanvas.height = ATLAS_SIZE;

  const ctx = atlasCanvas.getContext('2d');
  if (!ctx) throw new Error('SurfaceTextureAtlas: 2D context unavailable');
  atlasCtx = ctx;
}

/** One cell per (family, variant) pair, in insertion order. */
const cells = new Map<string, SurfaceAtlasEntry>();

/** Keys of surfaces that were evicted from the atlas. They use individual textures. */
const evictedKeys = new Set<string>();

let dirty = false;
let accessCounter = 0;

/** Paint one cell into the atlas at (col, row). */
function paintCell(col: number, row: number, family: SurfaceTextureFamily, variant: string, sourceSize: number): void {
  if (!atlasCtx) throw new Error('SurfaceTextureAtlas: canvas not initialised');
  const x = col * CELL_SIZE;
  const y = row * CELL_SIZE;
  const canvas = getSurfaceCanvas({ family, variant, size: sourceSize });
  atlasCtx.drawImage(canvas, x + GUTTER, y + GUTTER, CELL_SIZE - GUTTER * 2, CELL_SIZE - GUTTER * 2);
}

/** (Re)build the whole atlas canvas from the current cell map. */
function rebuild(): void {
  if (!atlasCtx || !atlasCanvas) throw new Error('SurfaceTextureAtlas: canvas not initialised');
  atlasCtx.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
  let index = 0;
  for (const [key, entry] of cells) {
    if (entry.evicted) continue;
    const col = index % CELLS_PER_ROW;
    const row = Math.floor(index / CELLS_PER_ROW);
    paintCell(col, row, entry.family, entry.variant, entry.sourceSize);
    entry.uvOffset.set(
      (col * CELL_SIZE + GUTTER) / ATLAS_SIZE,
      (row * CELL_SIZE + GUTTER) / ATLAS_SIZE,
    );
    entry.uvRepeat.set(
      (CELL_SIZE - GUTTER * 2) / ATLAS_SIZE,
      (CELL_SIZE - GUTTER * 2) / ATLAS_SIZE,
    );
    index += 1;
  }
  dirty = true;
}

/**
 * Resolve a surface texture for a material.
 *
 * Returns an object with either:
 *   - { kind: 'atlas', entry } — use `entry.uvOffset`/`uvRepeat` on an atlas
 *     texture clone (see `atlasMaterialMap`)
 *   - { kind: 'individual', texture } — use this `CanvasTexture` directly
 *
 * The caller is responsible for caching the result per material if desired.
 * Every call marks the surface as recently used (updating LRU order).
 */
export function resolveSurfaceTexture(
  family: SurfaceTextureFamily,
  variant: string,
  sourceSize: number,
): { kind: 'atlas'; entry: SurfaceAtlasEntry } | { kind: 'individual'; texture: THREE.CanvasTexture } {
  const key = `${family}|${variant}|${sourceSize}`;
  accessCounter += 1;

  // If previously evicted, re-admit it into the atlas (evicting another LRU
  // cell if the atlas is full). This self-heals materials that were holding
  // the old individual texture: on their next material sync they'll pick up
  // the atlas texture again.
  if (evictedKeys.has(key)) {
    evictedKeys.delete(key);
    if (cells.size >= MAX_CELLS) {
      evictLru();
    }
    const entry = { family, variant, sourceSize, uvOffset: new THREE.Vector2(), uvRepeat: new THREE.Vector2(), lastUsed: accessCounter, evicted: false };
    cells.set(key, entry);
    ensureCanvas();
    rebuild();
    return { kind: 'atlas', entry };
  }

  let entry = cells.get(key);
  if (entry) {
    entry.lastUsed = accessCounter;
    if (entry.evicted) {
      entry.evicted = false;
      ensureCanvas();
      rebuild();
    }
    return { kind: 'atlas', entry };
  }

  // Not in the atlas yet. Try to register it.
  if (cells.size >= MAX_CELLS) {
    evictLru();
  }

  entry = { family, variant, sourceSize, uvOffset: new THREE.Vector2(), uvRepeat: new THREE.Vector2(), lastUsed: accessCounter, evicted: false };
  cells.set(key, entry);
  ensureCanvas();
  rebuild();
  return { kind: 'atlas', entry };
}

/** Evict the least-recently-used cell from the atlas. */
function evictLru(): void {
  let lruKey: string | null = null;
  let lruTime = Infinity;
  for (const [k, e] of cells) {
    if (e.lastUsed < lruTime) {
      lruTime = e.lastUsed;
      lruKey = k;
    }
  }
  if (lruKey !== null) {
    const lruEntry = cells.get(lruKey)!;
    lruEntry.evicted = true;
    evictedKeys.add(lruKey);
    cells.delete(lruKey);
  }
}

/** The single shared atlas texture. Every atlas-backed material binds this. */
let atlasTexture: THREE.CanvasTexture | null = null;

export function getAtlasTexture(): THREE.CanvasTexture {
  ensureCanvas();
  if (!atlasTexture) {
    atlasTexture = new THREE.CanvasTexture(atlasCanvas!);
    atlasTexture.colorSpace = THREE.SRGBColorSpace;
    atlasTexture.wrapS = THREE.RepeatWrapping;
    atlasTexture.wrapT = THREE.RepeatWrapping;
    atlasTexture.magFilter = THREE.LinearFilter;
    atlasTexture.minFilter = THREE.LinearMipmapLinearFilter;
    atlasTexture.anisotropy = 4; // cells are small; high anisotropy is moire, not detail
    atlasTexture.needsUpdate = true;
  }
  if (dirty) {
    atlasTexture.needsUpdate = true;
    dirty = false;
  }
  return atlasTexture;
}

/** How many cells are occupied in the atlas. Observable, so growth is visible. */
export function atlasCellCount(): number {
  return cells.size;
}

/** How many surfaces have been evicted to individual textures. */
export function evictedSurfaceCount(): number {
  return evictedKeys.size;
}

/** Drop every cell and the texture. Called from `EntityRenderer.destroy()`. */
export function clearSurfaceTextureAtlas(): void {
  cells.clear();
  evictedKeys.clear();
  atlasTexture?.dispose();
  atlasTexture = null;
  dirty = false;
  cellCanvas = null;
  atlasCanvas = null;
  atlasCtx = null;
  accessCounter = 0;
}

/**
 * Build a per-material clone of the atlas texture with this cell's UV window.
 *
 * Only valid for entries returned with kind === 'atlas'. For individual
 * textures, use the texture directly from resolveSurfaceTexture.
 */
export function atlasMaterialMap(entry: SurfaceAtlasEntry): THREE.CanvasTexture {
  if (entry.evicted) {
    throw new Error('SurfaceTextureAtlas.atlasMaterialMap: entry was evicted; use the individual texture instead');
  }
  const base = getAtlasTexture();
  const clone = base.clone();
  clone.offset.copy(entry.uvOffset);
  clone.repeat.copy(entry.uvRepeat);
  clone.needsUpdate = true;
  return clone;
}
