// @vitest-environment happy-dom
//
// Acceptance for the near-spawn terrain await.
//
// Proves the mechanism, not just "it completes":
//   1. When the terrain worker is healthy and produces near-spawn chunks, the
//      builder swaps them in and removes the placeholder, and `terrainReady`
//      resolves WITHOUT waiting on any near-chunk timeout.
//   2. The swapped-in count equals what the worker returned, so the await is
//      driven by the worker's chunks rather than a race timer.
//
// The old code raced `terrainReady` against a 120 s timer and, on an init
// timeout, fell back to a never-settling `terrainWorker.ready` — a black hole
// that only ever resolved via the timer. This pins the healthy path so a
// regression that reintroduces a timer-gated healthy path fails.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

const TERRAIN_SEGMENTS = 512;
const TERRAIN_CHUNKS = 16;
const CHUNK_SEGMENTS = TERRAIN_SEGMENTS / TERRAIN_CHUNKS;
const CHUNK_VERTS = CHUNK_SEGMENTS + 1;

function makeChunk(chunkX: number, chunkZ: number) {
  const vertexCount = CHUNK_VERTS * CHUNK_VERTS;
  return {
    chunkX,
    chunkZ,
    positions: new Float32Array(vertexCount * 3),
    colors: new Float32Array(vertexCount * 3),
    uvs: new Float32Array(vertexCount * 2),
    indices: new Uint32Array(CHUNK_SEGMENTS * CHUNK_SEGMENTS * 6),
  };
}

// The near-spawn range the builder requests: a 7x7 block around the spawn.
// Spawn (0,0) maps to chunk (8,8) in a 16x16 grid over [-4900, 4900).
const NEAR_KEYS: Array<{ x: number; z: number }> = [];
for (let dz = -3; dz <= 3; dz += 1) {
  for (let dx = -3; dx <= 3; dx += 1) NEAR_KEYS.push({ x: dx + 8, z: dz + 8 });
}

describe('Aurelia frontier near-spawn terrain await', () => {
  it('swaps in the worker chunks and resolves without a timeout when the worker is healthy', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());

    const buildChunksInRange = vi.fn(async () => NEAR_KEYS.map(({ x, z }) => makeChunk(x, z)));
    class HealthyClient {
      init = vi.fn().mockImplementation(async () => {
        // Finite but not instant: proves the await is driven by the worker
        // completing, not by a timer (a 120 s/30 s race would not care).
        await new Promise((r) => setTimeout(r, 5));
      });
      buildChunksInRange = buildChunksInRange as never;
      streamRemainingChunks = vi.fn().mockResolvedValue(undefined);
      dispose = vi.fn();
      get ready() {
        return Promise.resolve();
      }
      get isReady() {
        return true;
      }
    }
    vi.doMock('../../../../client/src/workers/TerrainWorkerClient', () => ({
      TerrainWorkerClient: HealthyClient,
    }));

    const { buildAureliaFrontierWorld } = await import(
      '@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder'
    );
    const context = {
      collisionAuthority: {
        batchRegisterStaticColliders: () => 0,
        setDeclaredStructureColliders: () => undefined,
        getLocalColliderChecksum: () => '',
        getRemoteColliderChecksum: () => null,
        getRemoteColliderMapId: () => 'aurelia_frontier',
        verifyRemoteColliderChecksum: () => 'unavailable',
        getBroadphaseDebugState: () => ({ boxes: 0, cells: 0, cellSizeMeters: 0 }),
        upsertDynamicCollider: () => undefined,
        removeDynamicCollider: () => undefined,
      },
      registerStaticLevelGeometryForCulling: () => undefined,
      registerTerrainHeightSampler: () => undefined,
      tagGeneratedBoundsEntity: () => undefined,
      reportBuildProgress: () => undefined,
    } as never;

    const root = await buildAureliaFrontierWorld(context, 'near-chunk-acceptance');

    const placeholder = root.getObjectByName('aurelia_terrain_placeholder');
    expect(placeholder).toBeUndefined();

    const terrainMeshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && (o.userData as { aureliaTerrain?: boolean }).aureliaTerrain === true) {
        terrainMeshes.push(o);
      }
    });
    expect(terrainMeshes.length).toBe(NEAR_KEYS.length);

    // The near-chunk await resolved through the worker path: exactly one
    // range request, and it returned the chunks that were swapped in.
    expect(buildChunksInRange).toHaveBeenCalledTimes(1);

    vi.doUnmock('../../../../client/src/workers/TerrainWorkerClient');
  });
});