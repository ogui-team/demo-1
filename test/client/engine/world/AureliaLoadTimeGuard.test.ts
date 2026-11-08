// @vitest-environment happy-dom
//
// LOAD-TIME GUARD for the Aurelia frontier world build.
//
// Builds the real world in the same mocked environment as
// `FrontierWorldBuildProfile.test.ts` (render-only textures stubbed, terrain
// worker mocked so vitest's happy-dom can run it) and asserts the total wall
// time stays under the load-time ceiling.
//
// The ceiling is an adjustable constant so CI can relax it without touching the
// assertion shape. Current local measurement is ~1 s under vitest; the ceiling
// keeps the build from sliding back toward the pre-optimisation ~60 s.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The TerrainWorkerClient spawns a real Web Worker, which vitest's happy-dom
// does not provide. Mock it so the builder can run under vitest.
vi.mock('../../../../client/src/workers/TerrainWorkerClient', async () => {
  class TerrainWorkerClientMock {
    init = vi.fn().mockResolvedValue(undefined);
    buildChunksInRange = vi.fn().mockResolvedValue([]);
    streamRemainingChunks = vi.fn().mockResolvedValue(undefined);
    dispose = vi.fn();
  }
  return { TerrainWorkerClient: TerrainWorkerClientMock };
});

/** Load-time ceiling in milliseconds. Adjustable for CI speed. */
const LOAD_TIME_CEILING_MS = 5_000;

async function buildFrontierLevel(): Promise<THREE.Group> {
  vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());
  const { buildAureliaFrontierWorld } = await import(
    '@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder'
  );
  return buildAureliaFrontierWorld(
    {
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
    } as never,
    'frontier-load-guard',
  );
}

describe('aurelia frontier world load time', () => {
  it('builds the real world under the load-time ceiling', async () => {
    const startedAt = performance.now();
    const root = await buildFrontierLevel();
    const totalMs = performance.now() - startedAt;

    expect(root).toBeInstanceOf(THREE.Group);

    // eslint-disable-next-line no-console
    console.log(`\n[AURELIA_LOAD_TIME_GUARD] total build time: ${totalMs.toFixed(0)} ms (ceiling ${LOAD_TIME_CEILING_MS} ms)`);

    expect(totalMs).toBeLessThan(LOAD_TIME_CEILING_MS);
  }, 60_000);
});
