// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TexturePaintTool } from '@engine/4-runtime/editor/tools/TexturePaintTool';

/**
 * The record of one `drawImage(sprite, x, y, w, h)` the tool issued. The tool
 * never reads pixels back, so the recorded destination rectangles ARE the
 * observable stroke geometry.
 */
interface RecordedDraw {
  x: number;
  y: number;
  w: number;
  h: number;
}

const originalGetContext = HTMLCanvasElement.prototype.getContext;

function installRecordingCanvas(): { draws: RecordedDraw[]; cleared: HTMLCanvasElement[] } {
  const draws: RecordedDraw[] = [];
  const cleared: HTMLCanvasElement[] = [];
  HTMLCanvasElement.prototype.getContext = function getContextStub(
    this: HTMLCanvasElement,
    contextId: string,
  ) {
    if (contextId !== '2d') return null as never;
    const gradient = { addColorStop: () => undefined };
    return {
      canvas: this,
      fillStyle: '',
      drawImage: (_sprite: unknown, x: number, y: number, w: number, h: number) => {
        draws.push({ x, y, w, h });
      },
      fillRect: () => undefined,
      clearRect: () => { cleared.push(this); },
      createRadialGradient: () => gradient,
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
  return { draws, cleared };
}

function makeGroundPlane(size: number): THREE.Mesh {
  // Mirrors AureliaFrontierWorldBuilder: a PlaneGeometry rotated flat, no
  // repeat, linear 0..1 UVs across the whole plane, identified by userData.
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  );
  mesh.name = 'aurelia_terrain';
  mesh.rotation.x = -Math.PI / 2;
  mesh.userData.isStaticLevelGround = true;
  mesh.userData.aureliaTerrain = true;
  return mesh;
}

describe('TexturePaintTool stroke placement (Aurelia-scale ground)', () => {
  let ctx: { draws: RecordedDraw[]; cleared: HTMLCanvasElement[] };

  beforeEach(() => {
    document.body.innerHTML = '';
    ctx = installRecordingCanvas();
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  });

  it('interpolates dragged strokes in canvas space, not from the vertical mirror of the previous blob', () => {
    const scene = new THREE.Scene();
    const ground = makeGroundPlane(100);
    scene.add(ground);
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => true);
    // 100 m plane: brush 3 m -> 3/100 * 512 = 15.36 px radius.
    (tool as any).config.brushRadius = 3;
    (tool as any).config.selectedTexture = 'grass';

    const normal = new THREE.Vector3(0, 1, 0);
    const stubPoint = new THREE.Vector3(0, 0, 0);

    (tool as any).paintAt(ground, stubPoint, new THREE.Vector2(0.5, 0.7), normal, 0);
    expect(ctx.draws).toHaveLength(1);
    // First stamp lands at the flipped canvas Y: (1 - 0.7) * 512 = 153.6.
    expect(ctx.draws[0].y).toBeCloseTo(153.6 - 15.36, 5);

    (tool as any).lastPaintAt = -1000; // defeat the stroke throttle
    (tool as any).paintAt(ground, stubPoint, new THREE.Vector2(0.5, 0.75), normal, 0);

    // Correct interpolation spans ONLY the two blob centres [128, 153.6]. The
    // defect re-derived the previous Y from the raw UV (0.7 * 512 = 358.4) and
    // stroked from that mirror down to 128 — a streak across 230 px of ground
    // the cursor never crossed, read at runtime as "paints sorta parallel".
    const interpolated = ctx.draws.slice(1);
    expect(interpolated.length).toBeGreaterThan(1);
    const centreYs = interpolated.map((draw) => draw.y + draw.h / 2);
    expect(Math.min(...centreYs)).toBeGreaterThanOrEqual(128 - 16.5);
    expect(Math.max(...centreYs)).toBeLessThanOrEqual(153.6 + 16.5);
    expect(Math.max(...centreYs)).toBeLessThan(200); // the mirror leg is never touched
    tool.dispose();
  });

  it('derives the brush footprint from the mesh world extent, so the slider works on a 10 km terrain', () => {
    const scene = new THREE.Scene();
    const terrain = makeGroundPlane(10000);
    scene.add(terrain);
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => true);
    (tool as any).config.brushRadius = 100; // 100 m on a 10 km plane
    (tool as any).config.selectedTexture = 'grass';

    // 100 / 10000 * 512 = 5.12 px. The previous formula divided by
    // boundingSphere.radius (~7071) and floored at 2 px — a ~78 m blob that
    // ignored this setting entirely.
    (tool as any).paintAt(terrain, new THREE.Vector3(), new THREE.Vector2(0.5, 0.5), new THREE.Vector3(0, 1, 0), 0);
    expect(ctx.draws).toHaveLength(1);
    expect(ctx.draws[0].w).toBeCloseTo(10.24, 5);
    expect(ctx.draws[0].h).toBeCloseTo(10.24, 5);
    tool.dispose();
  });

  it('keeps the blob and the indicator ring on one world-space radius', () => {
    const scene = new THREE.Scene();
    const terrain = makeGroundPlane(10000);
    scene.add(terrain);
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => true);
    (tool as any).config.brushRadius = 40;
    (tool as any).ensureIndicator();
    (tool as any).updateIndicator(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
    const indicator = (tool as any).indicator as THREE.LineLoop;
    expect(indicator.scale.x).toBeCloseTo(40, 5);

    const radiusPx = (tool as any).computeBrushRadiusPx(terrain);
    // 40 / 10000 * 512 = 2.048 px — the ring and the blob now agree.
    expect(radiusPx).toBeCloseTo(2.048, 5);
    tool.dispose();
  });

  it('resolves the surface id from the painted mesh so clear() names Aurelia correctly', () => {
    const scene = new THREE.Scene();
    const terrain = makeGroundPlane(100);
    scene.add(terrain);
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => true);
    (tool as any).config.brushRadius = 3;
    (tool as any).config.selectedTexture = 'grass';
    (tool as any).paintAt(terrain, new THREE.Vector3(), new THREE.Vector2(0.5, 0.5), new THREE.Vector3(0, 1, 0), 0);

    // clear('aurelia_terrain') previously returned early: the config surfaceId
    // is the never-matching constant 'static_level_ground', so the Aurelia
    // terrain could never be cleared.
    const clearsBefore = ctx.cleared.length;
    tool.clear('aurelia_terrain');
    expect(ctx.cleared.length - clearsBefore).toBe(1);
    expect((tool as any).lastPaintSurfaceId).toBe('aurelia_terrain');
    tool.dispose();
  });

  it('refuses material mode on vertex-coloured surfaces instead of silently doing nothing', () => {
    const scene = new THREE.Scene();
    const terrain = makeGroundPlane(100);
    terrain.userData.entityId = 'terrain-entity';
    scene.add(terrain);
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => true);
    (tool as any).config.selectedTexture = 'brick';
    const before = (terrain.material as THREE.MeshLambertMaterial).color.getHexString();

    (tool as any).applyPaletteMaterial(terrain);

    // MeshLambertMaterial + vertexColors: `color` is ignored at render time.
    // The old generic else-branch set it anyway and reported success.
    expect((terrain.material as THREE.MeshLambertMaterial).color.getHexString()).toBe(before);
    expect(terrain.userData.whiteboxTexture).toBeUndefined();
    tool.dispose();
  });

  it('re-shows overlays on returning to TEXTURE mode (paint must not read as undone)', () => {
    const scene = new THREE.Scene();
    const terrain = makeGroundPlane(100);
    scene.add(terrain);
    let active = true;
    const tool = new TexturePaintTool(scene, new THREE.PerspectiveCamera(), () => active);
    (tool as any).config.selectedTexture = 'grass';
    (tool as any).paintAt(terrain, new THREE.Vector3(), new THREE.Vector2(0.5, 0.5), new THREE.Vector3(0, 1, 0), 0);

    const overlay = terrain.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(overlay).toBeDefined();
    expect(overlay.visible).toBe(true);

    // Leave TEXTURE: move hides every overlay (existing behaviour).
    active = false;
    (tool as any).handlePointerMove({} as MouseEvent);
    expect(overlay.visible).toBe(false);

    // Return to TEXTURE and hover the surface: overlays must come back
    // WITHOUT a new click, or existing paint reads as undone.
    active = true;
    (tool as any).pickGround = () => ({
      mesh: terrain,
      point: new THREE.Vector3(),
      uv: new THREE.Vector2(0.5, 0.5),
      normal: new THREE.Vector3(0, 1, 0),
      faceIndex: 0,
    });
    (tool as any).handlePointerMove({} as MouseEvent);
    expect(overlay.visible).toBe(true);
    tool.dispose();
  });
});
