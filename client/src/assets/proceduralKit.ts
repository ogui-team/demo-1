/**
 * ProceduralKit — deterministic, zero-download 3D asset pipeline for Aurelia Frontier.
 *
 * Every model built here:
 * - is seeded (mulberry32): same seed → identical mesh everywhere
 * - generates its own canvas PBR textures (0 bytes downloaded)
 * - uses hard-locked ART_BIBLE palette tokens, never random hex codes
 * - sits on y = 0 (seated on ground) via seatOnGround
 * - bakes fake contact AO into vertex colours via applyVerticalAO
 * - declares a tri/material budget enforced by procedural.spec.ts
 *
 * Material style: MeshLambertMaterial + flatShading for all structural
 * geometry (see shared.ts for the deliberate enemy exception).
 */

import * as THREE from 'three';
import { applyVertexAO } from '@engine/2-systems/render/VertexAO';

/** ───────── ART_BIBLE palette tokens ───────── */

export const palette = {
  stoneDark: 0x2a2a2a,
  stoneMid: 0x525252,
  stoneLight: 0x808080,
  woodWarm: 0xa0522d,
  woodPale: 0xd2b48c,
  foliageMid: 0x3b992f,
  foliageDark: 0x2c5a24,
  skyBlue: 0x4a90e2,
  accentGlow: 0xffd700,
  skyTint: 0x87ceeb,
  surfaceGrey: 0xe0e0e0,
  ironRust: 0xb7410e,
} as const;

export type PaletteToken = keyof typeof palette;
export function paletteColor(token: PaletteToken): number {
  return palette[token];
}

/** ───────── Seeded PRNG (mulberry32) ───────── */

export class Mulberry32 {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + (t ^ (t >>> 7) ^ (t >>> 16));
    t = Math.imul(t ^ (t >>> 16), t | 1);
    return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)]!;
  }
  normal(): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = this.next();
    while (v === 0) v = this.next();
    const num = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    return num / 3.0;
  }
}

/** ───────── Canvas PBR texture generator (0 bytes downloaded) ───────── */

export interface CanvasTextureOpts {
  size?: number;
  seed?: number;
}

export interface CanvasTextureResult {
  texture: THREE.CanvasTexture;
  dispose: () => void;
}

export function canvasTexture(
  layers: Array<(ctx: CanvasRenderingContext2D, rng: Mulberry32) => void>,
  opts: CanvasTextureOpts = {},
): CanvasTextureResult {
  const size = opts.size ?? 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = new Mulberry32(opts.seed ?? 1);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  for (const layer of layers) layer(ctx, rng);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    texture.dispose();
  };
  return { texture, dispose };
}

export function stoneTexture(opts: CanvasTextureOpts = {}): CanvasTextureResult {
  return canvasTexture(
    [
      (ctx, rng) => {
        ctx.fillStyle = '#2a2a2a';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 12; i++) {
          const x = rng.range(0, 256);
          const y = rng.range(0, 256);
          const r = rng.range(16, 64);
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, '#4a4a4a');
          g.addColorStop(1, '#1a1a1a');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = '#1a1a1a';
        ctx.lineWidth = 2;
        for (let i = 0; i < 6; i++) {
          ctx.beginPath();
          ctx.moveTo(rng.range(0, 256), rng.range(0, 256));
          ctx.lineTo(rng.range(0, 256), rng.range(0, 256));
          ctx.stroke();
        }
      },
    ],
    opts,
  );
}

export function woodTexture(opts: CanvasTextureOpts = {}): CanvasTextureResult {
  return canvasTexture(
    [
      (ctx, rng) => {
        ctx.fillStyle = '#a0522d';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 4; i++) {
          const x = rng.range(0, 256);
          const grd = ctx.createLinearGradient(x, 0, x + rng.range(-64, 64), 256);
          grd.addColorStop(0, '#8c4424');
          grd.addColorStop(0.5, '#b86a3a');
          grd.addColorStop(1, '#7f4826');
          ctx.fillStyle = grd;
          ctx.fillRect(x, 0, 32, 256);
        }
      },
    ],
    opts,
  );
}

export function foliageTexture(opts: CanvasTextureOpts = {}): CanvasTextureResult {
  return canvasTexture(
    [
      (ctx, rng) => {
        ctx.fillStyle = '#3b992f';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 20; i++) {
          const x = rng.range(0, 256);
          const y = rng.range(0, 256);
          const r = rng.range(8, 32);
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, '#2c5a24');
          g.addColorStop(1, 'transparent');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      },
    ],
    opts,
  );
}

export function metalTexture(opts: CanvasTextureOpts = {}): CanvasTextureResult {
  return canvasTexture(
    [
      (ctx, rng) => {
        ctx.fillStyle = '#525252';
        ctx.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 8; i++) {
          const x = rng.range(0, 256);
          const y = rng.range(0, 256);
          const r = rng.range(12, 48);
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, '#b7410e');
          g.addColorStop(1, 'transparent');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      },
    ],
    opts,
  );
}

/** ───────── Silhouette primitive geometries ───────── */

/** Bevelled extrude geometry from a 2D shape path. */
export function beveledExtrudeGeom(
  shape: THREE.Shape,
  depth: number,
  opts: { bevelThickness?: number; bevelSize?: number; bevelSegments?: number } = {},
): THREE.ExtrudeGeometry {
  const { bevelThickness = 0.05, bevelSize = 0.05, bevelSegments = 2 } = opts;
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments,
    steps: 1,
  });
}

/** Lathe geometry from a profile of {x, y} points. */
export function latheProfileGeom(
  points: Array<{ x: number; y: number }>,
  segments: number = 16,
): THREE.LatheGeometry {
  const curvePoints = points.map(p => new THREE.Vector2(p.x, p.y));
  return new THREE.LatheGeometry(curvePoints, segments);
}

/** Branch tube geometry from CatmullRom points. */
export function branchTubeGeom(
  points: Array<{ x: number; y: number; z: number }>,
  radius: number = 0.1,
  tubularSegments: number = 8,
  radialSegments: number = 6,
): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(
    points.map(p => new THREE.Vector3(p.x, p.y, p.z)),
  );
  return new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
}

/** Sculpted rock geometry: IcosahedronGeometry displaced by seeded noise. */
export function sculptedRockGeom(radius: number = 1, detail: number = 0, seed: number = 1): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const rng = new Mulberry32(seed);
  const count = pos.count;
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = rng.next() * 0.15;
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    const scale = radius + n;
    pos.setXYZ(i, (x / len) * scale, (y / len) * scale, (z / len) * scale);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

/** ───────── Mesh builder (palette-locked + flat shading) ───────── */

const materialCache = new Map<PaletteToken, THREE.MeshLambertMaterial>();

/** Shared flat-shaded Lambert material per palette token. */
export function kitMaterial(token: PaletteToken): THREE.MeshLambertMaterial {
  let mat = materialCache.get(token);
  if (!mat) {
    mat = new THREE.MeshLambertMaterial({
      color: paletteColor(token),
      flatShading: true,
      vertexColors: true,
    });
    materialCache.set(token, mat);
  }
  return mat;
}

/** Build a mesh from a geometry with a palette token; bakes vertical AO. */
export function kitMesh(geom: THREE.BufferGeometry, token: PaletteToken): THREE.Mesh {
  const colorCount = geom.getAttribute('position')?.count ?? 0;
  if (!geom.getAttribute('color') && colorCount > 0) {
    const arr = new Float32Array(colorCount * 3);
    arr.fill(1);
    geom.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  applyVertexAO(geom, { groundYs: [0], groundReach: 1.2, groundMin: 0.55, intensity: 1.0 });
  return new THREE.Mesh(geom, kitMaterial(token));
}

/** ───────── Grounding + contact AO ───────── */

/**
 * Seat a group on the ground: measure Box3, shift so min.y === 0.
 * Guarantees no prop ever floats or clips through floor.
 */
export function seatOnGround(group: THREE.Group): THREE.Group {
  const box = new THREE.Box3().setFromObject(group);
  const offset = 0 - box.min.y;
  group.position.y += offset;
  return group;
}

/**
 * Bake vertical contact AO into vertex colors: grounded darkening toward y=0.
 */
export function applyVerticalAO(geom: THREE.BufferGeometry): void {
  applyVertexAO(geom, { groundYs: [0], groundReach: 1.2, groundMin: 0.55, intensity: 1.0 });
}

/** ───────── Trim band: plinths, collars, struts, rivets ───────── */

/** Add a horizontal trim band across the top of a base object. */
export function trimBand(
  base: THREE.Object3D,
  bandHeight: number = 0.1,
  color: number = palette.stoneLight,
): THREE.Group {
  const group = new THREE.Group();
  const box = new THREE.Box3().setFromObject(base);
  const band = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(0.1, box.max.x - box.min.x), bandHeight, Math.max(0.1, box.max.z - box.min.z)),
    new THREE.MeshLambertMaterial({ color, flatShading: true }),
  );
  band.position.copy(base.position);
  group.add(band);
  return group;
}

/** ───────── Procedural recipe contract type ───────── */

export interface ProceduralRecipe {
  id: string;
  maxTris: number;
  maxMaterials: number;
  detail?: 'hero' | 'mid' | 'far';
  build(seed: number, ctx: ProceduralContext): THREE.Group;
}

export interface ProceduralContext {
  rng: Mulberry32;
  palette: typeof palette;
  paletteColor: (token: PaletteToken) => number;
}

/** ───────── Batch helpers ───────── */

export function bucketByMaterial<T extends { mesh: THREE.Mesh }>(
  items: T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const k = keyOf(item);
    const arr = buckets.get(k);
    if (arr) arr.push(item);
    else buckets.set(k, [item]);
  }
  return buckets;
}

/** Dispose every mesh in a group recursively (geometry + material). */
export function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) m.dispose();
      } else {
        obj.material.dispose();
      }
    }
  });
}

/** Count triangles in a group. */
export function countTriangles(group: THREE.Group): number {
  let tris = 0;
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const geom = obj.geometry;
      const index = geom.index;
      if (index) {
        tris += Math.floor(index.count / 3);
      } else {
        tris += Math.floor(geom.attributes.position.count / 3);
      }
    }
  });
  return tris;
}

/** Count distinct materials in a group. */
export function countMaterials(group: THREE.Group): number {
  const mats = new Set<THREE.Material>();
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) mats.add(m);
      } else {
        mats.add(obj.material);
      }
    }
  });
  return mats.size;
}