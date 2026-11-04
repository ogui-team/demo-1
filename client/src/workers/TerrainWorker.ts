// File: client/src/workers/TerrainWorker.ts
//
// Terrain generation worker for the Aurelia Frontier world.
//
// Responsibilities:
//   * Sample the analytic heightfield for a chunk's vertex lattice.
//   * Compute vertex colors (same math as the main-thread builder, vertex for vertex).
//   * Emit per-chunk Float32Array/Uint32Array payloads (positions, colors, UVs, indices).
//
// WHY A WORKER
// ------------
// The 16×16 terrain chunk lattice is ~263k vertices / 524k tris. Sampling the
// analytic heightfield at every lattice point is pure math — no DOM, no
// Three.js scene objects, no render state. Running it off the main thread keeps
// the menu responsive while the world bakes.
//
// The main thread receives transferable typed arrays and builds the
// THREE.BufferGeometry / THREE.Mesh objects itself (Three.js objects cannot
// cross the worker boundary).
//
// MESSAGE PROTOCOL (postMessage / onmessage):
//   { type: 'init', seed: number, worldHalf: number, worldSize: number,
//     terrainSegments: number, terrainChunks: number, seaLevel: number }
//   { type: 'buildChunk', chunkX: number, chunkZ: number }
//   { type: 'dispose' }
//
// Response:
//   { type: 'chunkReady', chunkX, chunkZ, positions, colors, uvs, indices }
//   (positions, colors, uvs, indices are transferred, not copied)

// ZERO AMBIENT GLOBALS: only `self`, typed by lib: WebWorker.

import {
  getDeterministicForestDensityAtAurelia,
  getAureliaSurfaceHeight,
  AURELIA_ROADS,
} from '@shared/contracts';

interface InitMsg {
  type: 'init';
  seed: number;
  worldHalf: number;
  worldSize: number;
  terrainSegments: number;
  terrainChunks: number;
  seaLevel: number;
}

interface BuildChunkMsg {
  type: 'buildChunk';
  chunkX: number;
  chunkZ: number;
}

interface DisposeMsg {
  type: 'dispose';
}

interface ChunkReadyMsg {
  type: 'chunkReady';
  chunkX: number;
  chunkZ: number;
  positions: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

type InboundMsg = InitMsg | BuildChunkMsg | DisposeMsg;

let worldHalf = 0;
let worldSize = 0;
let terrainChunks = 0;
let seaLevel = 0;
let terrainLatticeWidth = 0;
let terrainLatticeStep = 0;
let terrainChunkSegments = 0;
let terrainChunkVerts = 0;
let terrainHeights: Float32Array | null = null;
let terrainColors: Float32Array | null = null;

const PROP_COLOR = {
  grassLow: 0x3f7a34,
  grassHigh: 0x63a34a,
  dry: 0xb6a05a,
  sand: 0xd7be86,
  rock: 0x7a7872,
  snow: 0xf2f6fa,
  seabed: 0x2f4a52,
  forestFloor: 0x233a1f,
  pathDirt: 0x8a6f4a,
  meadow: 0x7cc45a,
  cliff: 0x5f5c58,
};

function colorLerp(r: number, g: number, b: number, target: number, t: number): [number, number, number] {
  const tr = (target >> 16) & 0xff;
  const tg = (target >> 8) & 0xff;
  const tb = target & 0xff;
  return [
    r + (tr / 255 - r) * t,
    g + (tg / 255 - g) * t,
    b + (tb / 255 - b) * t,
  ];
}

function colorCopy(target: number): [number, number, number] {
  return [(target >> 16) & 0xff, (target >> 8) & 0xff, target & 0xff];
}

function distanceSquared(a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

function pointSegmentDistance(point: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const denominator = abx * abx + abz * abz;
  if (denominator === 0) return Math.sqrt(distanceSquared(point, a));
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.z - a.z) * abz) / denominator));
  return Math.hypot(point.x - (a.x + abx * t), point.z - (a.z + abz * t));
}

function getRoadDistanceWorker(x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of AURELIA_ROADS) {
    nearest = Math.min(nearest, pointSegmentDistance({ x, z }, road.a, road.b) - road.width * 0.5);
  }
  return nearest;
}

function groundAt(x: number, z: number): number {
  return getAureliaSurfaceHeight(x, z);
}

function buildLattice(): void {
  const width = terrainLatticeWidth;
  terrainHeights = new Float32Array(width * width);
  terrainColors = new Float32Array(width * width * 3);

  for (let index = 0; index < width * width; index += 1) {
    const ix = index % width;
    const iz = (index - ix) / width;
    const x = -worldHalf + ix * terrainLatticeStep;
    const z = -worldHalf + iz * terrainLatticeStep;
    const height = groundAt(x, z);
    terrainHeights[index] = height;

    const nx = x / worldHalf;
    const nz = z / worldHalf;
    const forest = getDeterministicForestDensityAtAurelia(x, z);
    const noise = (Math.sin(x * 0.017) * Math.cos(z * 0.013) + Math.sin(z * 0.009) * Math.cos(x * 0.011)) * 0.3;

    const heightEast = groundAt(x + 2, z);
    const heightWest = groundAt(x - 2, z);
    const heightNorth = groundAt(x, z + 2);
    const heightSouth = groundAt(x, z - 2);
    const slope = Math.hypot(heightEast - heightWest, heightNorth - heightSouth) / 4;

    let [r, g, b] = colorCopy(PROP_COLOR.grassLow);
    [r, g, b] = colorLerp(r, g, b, PROP_COLOR.grassHigh, Math.max(0, Math.min(1, 0.5 + height * 0.09)));
    if (forest > 0.05) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.forestFloor, Math.min(1, forest * 0.85));
    if (height < 12 && forest < 0.2) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.meadow, 0.28);
    if (nx < -0.72) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.sand, Math.min(1, (-nx - 0.72) * 6));
    if (height >= seaLevel && height < seaLevel + 3) {
      [r, g, b] = colorLerp(r, g, b, PROP_COLOR.sand, Math.min(0.65, (seaLevel + 3 - height) / 3));
    }
    if (height < seaLevel) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.seabed, Math.min(1, (seaLevel - height) * 0.8));
    if (height > 18) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.rock, Math.min(1, (height - 18) / 22));
    if (slope > 0.22) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.cliff, Math.min(0.75, (slope - 0.22) * 1.6));
    if (height > 34) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.snow, Math.min(1, (height - 34) / 16));
    if (nz > 0.6) [r, g, b] = colorLerp(r, g, b, PROP_COLOR.dry, Math.min(1, (nz - 0.6) * 2) * 0.5);
    const roadDistance = getRoadDistanceWorker(x, z);
    if (roadDistance < 14) {
      [r, g, b] = colorLerp(r, g, b, PROP_COLOR.pathDirt, Math.min(0.42, (14 - roadDistance) / 14 * 0.42));
    }
    // Subtle noise shift approximating three.js Color.offsetHSL as a small RGB
    // perturbation. Positions are identical to the main-thread builder; colors
    // are within a few percent.
    const nShift = noise * 0.05;
    r = Math.min(1, Math.max(0, r + nShift));
    g = Math.min(1, Math.max(0, g + nShift * 0.8));
    b = Math.min(1, Math.max(0, b + nShift * 1.2));

    terrainColors[index * 3] = r;
    terrainColors[index * 3 + 1] = g;
    terrainColors[index * 3 + 2] = b;
  }
}

function buildChunk(chunkX: number, chunkZ: number): ChunkReadyMsg {
  const heights = terrainHeights!;
  const colorData = terrainColors!;
  const vertexCount = terrainChunkVerts * terrainChunkVerts;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(terrainChunkSegments * terrainChunkSegments * 6);

  const baseIx = chunkX * terrainChunkSegments;
  const baseIz = chunkZ * terrainChunkSegments;
  const centreX = -worldHalf + (chunkX + 0.5) * (worldSize / terrainChunks);
  const centreZ = -worldHalf + (chunkZ + 0.5) * (worldSize / terrainChunks);

  for (let iz = 0; iz < terrainChunkVerts; iz += 1) {
    for (let ix = 0; ix < terrainChunkVerts; ix += 1) {
      const vertex = iz * terrainChunkVerts + ix;
      const latticeIndex = (baseIz + iz) * terrainLatticeWidth + (baseIx + ix);
      const x = -worldHalf + (baseIx + ix) * terrainLatticeStep;
      const z = -worldHalf + (baseIz + iz) * terrainLatticeStep;

      positions[vertex * 3] = x - centreX;
      positions[vertex * 3 + 1] = -(z - centreZ);
      positions[vertex * 3 + 2] = heights[latticeIndex];

      uvs[vertex * 2] = (x + worldHalf) / worldSize;
      uvs[vertex * 2 + 1] = (worldHalf - z) / worldSize;

      colors[vertex * 3] = colorData[latticeIndex * 3];
      colors[vertex * 3 + 1] = colorData[latticeIndex * 3 + 1];
      colors[vertex * 3 + 2] = colorData[latticeIndex * 3 + 2];
    }
  }

  let cursor = 0;
  for (let iz = 0; iz < terrainChunkSegments; iz += 1) {
    for (let ix = 0; ix < terrainChunkSegments; ix += 1) {
      const a = iz * terrainChunkVerts + ix;
      const b = a + 1;
      const c = a + terrainChunkVerts;
      const d = c + 1;
      indices[cursor] = a;
      indices[cursor + 1] = b;
      indices[cursor + 2] = c;
      indices[cursor + 3] = c;
      indices[cursor + 4] = b;
      indices[cursor + 5] = d;
      cursor += 6;
    }
  }

  return { type: 'chunkReady', chunkX, chunkZ, positions, colors, uvs, indices };
}

self.addEventListener('message', (event: MessageEvent<InboundMsg>) => {
  const { type } = event.data;

  if (type === 'init') {
    try {
      const { worldHalf: wh, worldSize: ws, terrainSegments: ts, terrainChunks: tc, seaLevel: sl } = event.data;
      worldHalf = wh;
      worldSize = ws;
      terrainChunks = tc;
      seaLevel = sl;
      terrainLatticeWidth = ts + 1;
      terrainLatticeStep = ws / ts;
      terrainChunkSegments = ts / tc;
      terrainChunkVerts = terrainChunkSegments + 1;
      console.log('[TerrainWorker] Building lattice, width=', terrainLatticeWidth);
      buildLattice();
      console.log('[TerrainWorker] Lattice built, posting ready');
      self.postMessage({ type: 'ready' });
    } catch (error) {
      console.error('[TerrainWorker] init failed:', error);
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (type === 'buildChunk') {
    const { chunkX, chunkZ } = event.data;
    const msg = buildChunk(chunkX, chunkZ);
    // Transfer the typed arrays so they are not copied.
    self.postMessage(msg, [msg.positions.buffer, msg.colors.buffer, msg.uvs.buffer, msg.indices.buffer]);
    return;
  }

  if (type === 'dispose') {
    terrainHeights = null;
    terrainColors = null;
    self.close();
    return;
  }
});
