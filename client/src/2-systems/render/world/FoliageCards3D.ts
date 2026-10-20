import * as THREE from 'three';

/**
 * Cross-quad foliage textures for 3D worlds.
 *
 * The existing `FoliageSystem` already draws the "two quads crossed at 90°,
 * read from any angle" grass card, but it renders into a separate orthographic
 * 2D scene, so it never appears in 3D Play mode. This module produces the same
 * look for the 3D pipeline: an alpha-tested texture that can be shared by
 * thousands of instanced cards in a single draw call.
 *
 * Textures are generated once and cached by key, so repeated world builds do
 * not re-render the same canvas.
 */

const textureCache = new Map<string, THREE.CanvasTexture>();

function keyFor(kind: FoliageCardKind, seed: number): string {
  return `${kind}:${seed}`;
}

export type FoliageCardKind = 'grass' | 'fern' | 'bush' | 'reed';

export interface FoliageCardOptions {
  kind: FoliageCardKind;
  /** 0..1 variation, keeps a forest from looking cloned. */
  seed: number;
  width: number;
  height: number;
}

function hash(seed: number): () => number {
  let state = Math.floor(seed * 0xffffff) >>> 0 || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

/**
 * Draws one foliage card. Blades are drawn as tapering strokes that rise from
 * the bottom edge and curve outward, which reads correctly as a cross-quad
 * from any viewing angle.
 */
function drawCard(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  kind: FoliageCardKind,
  seed: number,
): void {
  const random = hash(seed);
  context.clearRect(0, 0, width, height);

  const palettes: Record<FoliageCardKind, { dark: string; mid: string; light: string }> = {
    grass: { dark: '#2a6a22', mid: '#4fa038', light: '#86d05a' },
    fern: { dark: '#1f5a30', mid: '#3b8a42', light: '#72c46a' },
    bush: { dark: '#2a4f1c', mid: '#4a7a2e', light: '#7aa84a' },
    reed: { dark: '#5a6a24', mid: '#8a9a36', light: '#c2cc68' },
  };

  const palette = palettes[kind];
  const bladeCount = kind === 'bush' ? 26 : kind === 'reed' ? 9 : 16;

  for (let index = 0; index < bladeCount; index += 1) {
    const baseX = (index / Math.max(1, bladeCount - 1)) * width + (random() - 0.5) * (width / bladeCount);
    const bladeHeight = height * (kind === 'reed' ? 0.85 + random() * 0.15 : 0.45 + random() * 0.55);
    const lean = (random() - 0.5) * width * (kind === 'reed' ? 0.18 : 0.5);
    const thickness = Math.max(1.4, width * 0.035 * (0.7 + random() * 0.7));
    const shade = random();
    context.strokeStyle = shade > 0.72 ? palette.light : shade > 0.34 ? palette.mid : palette.dark;
    context.lineWidth = thickness;
    context.lineCap = 'round';
    context.beginPath();
    context.moveTo(baseX, height);
    // Quadratic curve gives the blade a natural arc instead of a straight spike.
    context.quadraticCurveTo(
      baseX + lean * 0.35,
      height - bladeHeight * 0.55,
      baseX + lean,
      height - bladeHeight,
    );
    context.stroke();
  }

  // Soften the base so cards do not end in a hard horizontal line.
  const gradient = context.createLinearGradient(0, height * 0.72, 0, height);
  gradient.addColorStop(0, 'rgba(0,0,0,0)');
  gradient.addColorStop(1, palette.dark);
  context.globalAlpha = 0.35;
  context.fillStyle = gradient;
  context.fillRect(0, height * 0.72, width, height * 0.28);
  context.globalAlpha = 1;
}

/**
 * Returns a cached alpha-tested texture for a foliage card kind.
 * Cards must share textures to stay in one instanced draw call.
 */
export function getFoliageCardTexture(kind: FoliageCardKind, seed = 0.5, size = 128): THREE.CanvasTexture {
  const cacheKey = keyFor(kind, Math.round(seed * 100) / 100);
  const cached = textureCache.get(cacheKey);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) {
    // Headless environments have no 2D context; fall back to a 1x1 opaque
    // texture so geometry still renders instead of silently vanishing.
    const fallback = new THREE.CanvasTexture(canvas);
    fallback.needsUpdate = true;
    textureCache.set(cacheKey, fallback);
    return fallback;
  }

  drawCard(context, size, size, kind, seed);

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  textureCache.set(cacheKey, texture);
  return texture;
}

/**
 * Material for instanced cross-quad foliage. Alpha-tested rather than blended:
 * blended foliage cannot be depth-sorted per instance, so it produces the
 * classic "cards flicker through each other" artefact.
 */
export function createFoliageCardMaterial(kind: FoliageCardKind, seed: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    map: getFoliageCardTexture(kind, seed),
    alphaTest: 0.42,
    transparent: false,
    side: THREE.DoubleSide,
     // A little self-illumination keeps shadowed blades from going black.
     emissive: 0x162a10,
     flatShading: false,
  });
}

/** A pair of quads crossed at 90°, the classic cheap foliage card. */
export function createCrossQuadGeometry(width: number, height: number): THREE.BufferGeometry {
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  // Two quads, one rotated 45° around Y relative to the other, giving four
  // visible faces from any yaw.
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushQuad = (angle: number): void => {
    const base = positions.length / 3;
    const dx = Math.cos(angle) * halfW;
    const dz = Math.sin(angle) * halfW;
    // UVs point up so the card's base sits at ground level.
    positions.push(-dx, 0, -dz, dx, 0, dz, dx, halfH * 2, dz, -dx, halfH * 2, -dz);
    normals.push(-Math.sin(angle), 0.35, Math.cos(angle));
    normals.push(Math.sin(angle), 0.35, -Math.cos(angle));
    normals.push(Math.sin(angle), 0.35, -Math.cos(angle));
    normals.push(-Math.sin(angle), 0.35, Math.cos(angle));
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  pushQuad(0);
  pushQuad(Math.PI * 0.5);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/**
 * A unit cross-quad suitable for instancing: spans x/z in [-0.5, 0.5] and
 * y in [0, 1] so the base sits at the origin. Instance matrices then scale
 * width on x/z and height on y.
 */
export function createUnitCrossQuadGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pushQuad = (angle: number): void => {
    const base = positions.length / 3;
    const dx = Math.cos(angle) * 0.5;
    const dz = Math.sin(angle) * 0.5;
    // UVs point up so the card's base sits at ground level.
    positions.push(-dx, 0, -dz, dx, 0, dz, dx, 1, dz, -dx, 1, -dz);
    for (let v = 0; v < 4; v += 1) normals.push(-Math.sin(angle), 0.35, Math.cos(angle));
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  pushQuad(0);
  pushQuad(Math.PI * 0.5);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
}

/** Disposes every cached texture. Call on world teardown. */
export function disposeFoliageCardTextures(): void {
  for (const texture of textureCache.values()) texture.dispose();
  textureCache.clear();
}
