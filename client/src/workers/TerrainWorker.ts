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

interface BuildLatticeBatchMsg {
  type: 'buildLatticeBatch';
  batchRows: number;
}

interface LatticeProgressMsg {
  type: 'latticeProgress';
  fraction: number;
  done: boolean;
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

type InboundMsg = InitMsg | BuildChunkMsg | DisposeMsg | BuildLatticeBatchMsg;

let worldHalf = 0;
let worldSize = 0;
let terrainChunks = 0;
let seaLevel = 0;
let terrainLatticeWidth = 0;
let terrainLatticeStep = 0;
let terrainChunkSegments = 0;
let terrainChunkVerts = 0;
/** Per-chunk cache: built chunks are stored by "chunkX,chunkZ" so a reload
 *  never re-samples the heightfield for the same chunk. */
const chunkCache = new Map<string, ChunkReadyMsg>();
let latticePhase: 0 | 1 | 2 = 0;
let latticeRow = 0;

/** Coordinate cache for height/density/road lookups during lattice build.
 *
 *  Adjacent lattice vertices sample coordinates only ~19.5 m apart, and the
 *  four neighbour samples for slope fall on coordinates that neighbour
 *  vertices also sample as their own centre. Caching at half-metre
 *  granularity collapses the ~1.3M height calls down to ~0.27M unique cells.
 */
const heightCache = new Map<string, number>();
const densityCache = new Map<string, number>();
const roadCache = new Map<string, number>();

function cacheKey(x: number, z: number): string {
  return `${Math.round(x / 0.5)},${Math.round(z / 0.5)}`;
}

function groundAt(x: number, z: number): number {
  const key = cacheKey(x, z);
  const hit = heightCache.get(key);
  if (hit !== undefined) return hit;
  const computed = getAureliaSurfaceHeight(x, z);
  heightCache.set(key, computed);
  return computed;
}

function forestDensity(x: number, z: number): number {
  const key = cacheKey(x, z);
  const hit = densityCache.get(key);
  if (hit !== undefined) return hit;
  const computed = getDeterministicForestDensityAtAurelia(x, z);
  densityCache.set(key, computed);
  return computed;
}

function roadDistance(x: number, z: number): number {
  const key = cacheKey(x, z);
  const hit = roadCache.get(key);
  if (hit !== undefined) return hit;
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of AURELIA_ROADS) {
    nearest = Math.min(nearest, pointSegmentDistance({ x, z }, road.a, road.b) - road.width * 0.5);
  }
  roadCache.set(key, nearest);
  return nearest;
}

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

/** Process a batch of lattice rows, incrementally.
 *
 *  Phase 0 samples terrain heights row by row. Phase 1 computes vertex colours
 *  row by row, reading the complete height array for slope. Phase 2 is done.
 *  Returns the fraction of total work (heights + colours phases) completed.
 */
function buildLatticeBatch(batchRows: number): { fraction: number; done: boolean } {
  const width = terrainLatticeWidth;
  const totalRows = width * 2; // heights phase + colours phase

  const endRow = Math.min(latticeRow + batchRows, width);

  for (let row = latticeRow; row < endRow; row += 1) {
    if (latticePhase === 0) {
      // ── Pass 1: sample height once per lattice vertex ──────────────────────
      // The old code called groundAt five times per vertex (centre plus four
      // neighbours for slope), each a full fbm + landform + road evaluation.
      // Sampling once per vertex and deriving slope from the array below cuts
      // height calls by 5x.
      for (let ix = 0; ix < width; ix += 1) {
        const index = row * width + ix;
        const x = -worldHalf + ix * terrainLatticeStep;
        const z = -worldHalf + row * terrainLatticeStep;
        terrainHeights[index] = groundAt(x, z);
      }
    } else if (latticePhase === 1) {
      // ── Pass 2: colours from height, slope (from neighbours), forest, roads ─
      const twoStep = terrainLatticeStep;
      for (let ix = 0; ix < width; ix += 1) {
        const index = row * width + ix;
        const x = -worldHalf + ix * terrainLatticeStep;
        const z = -worldHalf + row * terrainLatticeStep;
        const height = terrainHeights[index];

        // Slope from neighbouring lattice heights (central difference).
        const hEast = ix < width - 1 ? terrainHeights[index + 1] : height;
        const hWest = ix > 0 ? terrainHeights[index - 1] : height;
        const hNorth = row < width - 1 ? terrainHeights[index + width] : height;
        const hSouth = row > 0 ? terrainHeights[index - width] : height;
        const slope = Math.hypot(hEast - hWest, hNorth - hSouth) / (2 * twoStep);

        const nx = x / worldHalf;
        const nz = z / worldHalf;
        const forest = forestDensity(x, z);
        const noise = (Math.sin(x * 0.017) * Math.cos(z * 0.013) + Math.sin(z * 0.009) * Math.cos(x * 0.011)) * 0.3;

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
        const roadDist = roadDistance(x, z);
        if (roadDist < 14) {
          [r, g, b] = colorLerp(r, g, b, PROP_COLOR.pathDirt, Math.min(0.42, (14 - roadDist) / 14 * 0.42));
        }
        const nShift = noise * 0.05;
        r = Math.min(1, Math.max(0, r + nShift));
        g = Math.min(1, Math.max(0, g + nShift * 0.8));
        b = Math.min(1, Math.max(0, b + nShift * 1.2));

        terrainColors[index * 3] = r;
        terrainColors[index * 3 + 1] = g;
        terrainColors[index * 3 + 2] = b;
      }
    }
  }

  latticeRow = endRow;
  if (latticeRow >= width) {
    if (latticePhase === 0) {
      latticePhase = 1;
      latticeRow = 0;
    } else {
      latticePhase = 2;
    }
  }

  const rowsProcessed = latticePhase * width + latticeRow;
  const fraction = rowsProcessed / totalRows;
  const done = latticePhase === 2;
  return { fraction, done };
}

function buildChunk(chunkX: number, chunkZ: number): ChunkReadyMsg {
  const cached = chunkCache.get(`${chunkX},${chunkZ}`);
  if (cached) return cached;

  const vertexCount = terrainChunkVerts * terrainChunkVerts;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const colors = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(terrainChunkSegments * terrainChunkSegments * 6);

  const baseIx = chunkX * terrainChunkSegments;
  const baseIz = chunkZ * terrainChunkSegments;
  const centreX = -worldHalf + (chunkX + 0.5) * (worldSize / terrainChunks);
  const centreZ = -worldHalf + (chunkZ + 0.5) * (worldSize / terrainChunks);

  // ── Sample heights and colors for this chunk's vertices ──────────────────
  for (let iz = 0; iz < terrainChunkVerts; iz += 1) {
    for (let ix = 0; ix < terrainChunkVerts; ix += 1) {
      const vertex = iz * terrainChunkVerts + ix;
      const x = -worldHalf + (baseIx + ix) * terrainLatticeStep;
      const z = -worldHalf + (baseIz + iz) * terrainLatticeStep;

      const height = groundAt(x, z);

      // Slope from neighbouring lattice heights (central difference).
      const hEast = ix < terrainChunkVerts - 1 ? groundAt(x + terrainLatticeStep, z) : height;
      const hWest = ix > 0 ? groundAt(x - terrainLatticeStep, z) : height;
      const hNorth = iz < terrainChunkVerts - 1 ? groundAt(x, z + terrainLatticeStep) : height;
      const hSouth = iz > 0 ? groundAt(x, z - terrainLatticeStep) : height;
      const slope = Math.hypot(hEast - hWest, hNorth - hSouth) / (2 * terrainLatticeStep);

      const nx = x / worldHalf;
      const nz = z / worldHalf;
      const forest = forestDensity(x, z);
      const noise = (Math.sin(x * 0.017) * Math.cos(z * 0.013) + Math.sin(z * 0.009) * Math.cos(x * 0.011)) * 0.3;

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
      const roadDist = roadDistance(x, z);
      if (roadDist < 14) {
        [r, g, b] = colorLerp(r, g, b, PROP_COLOR.pathDirt, Math.min(0.42, (14 - roadDist) / 14 * 0.42));
      }
      const nShift = noise * 0.05;
      r = Math.min(1, Math.max(0, r + nShift));
      g = Math.min(1, Math.max(0, g + nShift * 0.8));
      b = Math.min(1, Math.max(0, b + nShift * 1.2));

      positions[vertex * 3] = x - centreX;
      positions[vertex * 3 + 1] = -(z - centreZ);
      positions[vertex * 3 + 2] = height;

      uvs[vertex * 2] = (x + worldHalf) / worldSize;
      uvs[vertex * 2 + 1] = (worldHalf - z) / worldSize;

      colors[vertex * 3] = r;
      colors[vertex * 3 + 1] = g;
      colors[vertex * 3 + 2] = b;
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

  const msg: ChunkReadyMsg = { type: 'chunkReady', chunkX, chunkZ, positions, colors, uvs, indices };
  chunkCache.set(`${chunkX},${chunkZ}`, msg);
  return msg;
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
      // No full lattice allocation needed — each chunk samples its own
      // vertices independently via `buildChunk`, so near-player chunks can
      // be built first without waiting for the whole 263 k-vertex lattice.
      console.log('[TerrainWorker] Worker ready, width=', terrainLatticeWidth, 'lattice pending');
      self.postMessage({ type: 'ready' });
    } catch (error) {
      console.error('[TerrainWorker] init failed:', error);
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (type === 'buildLatticeBatch') {
    try {
      const { batchRows } = event.data as BuildLatticeBatchMsg;
      const result = buildLatticeBatch(batchRows);
      self.postMessage({ type: 'latticeProgress', fraction: result.fraction, done: result.done });
    } catch (error) {
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (type === 'buildChunk') {
    const { chunkX, chunkZ } = event.data as { chunkX: number; chunkZ: number };
    try {
      const msg = buildChunk(chunkX, chunkZ);
      // Transfer the typed arrays so they are not copied.
      self.postMessage(msg, [msg.positions.buffer, msg.colors.buffer, msg.uvs.buffer, msg.indices.buffer]);
    } catch (error) {
      console.error('[TerrainWorker] buildChunk failed:', chunkX, chunkZ, error);
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
    return;
  }

  if (type === 'dispose') {
    chunkCache.clear();
    heightCache.clear();
    densityCache.clear();
    roadCache.clear();
    self.close();
    return;
  }
});
