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
//
// ── RE-ARMED 2026-12-09 ──────────────────────────────────────────────────────
//
// The ceiling was armed against the PLAIN measurement (the "~1 s" above), but
// this guard only ever fires in the context where CI runs it: `npm run
// coverage`, i.e. v8 coverage over the FULL 1,074-file suite with
// `maxWorkers: 6`. Coverage inflates the same build ~3x on its own, and the
// parallel pool inflates it further — so the guard went red at 5,883 ms and
// 7,446 ms on 2026-12-09 while the build itself was unchanged.
//
// Measured on this host (4-core/8-thread, Node v24.14.1, vitest v4.1.4):
//
//   plain, single file                1,047 ms   (the build did NOT regress)
//   --coverage, single file           3,202 ms   (3.1x from v8 coverage alone)
//   --coverage, full suite (CI)       5,883 ms … 7,446 ms   (two runs)
//
// 15,000 ms = 2x the worst firing-context observation. It still trips at 4x
// BELOW the ~60 s regression this guard exists to catch, and the plain
// measurement above stays visible here so a real build regression cannot hide
// behind the coverage overhead. Host matters: this is a wall-clock measurement
// of a machine under load, not a property of the code — see AGENTS.md §3
// ("A frame-time measurement is a measurement of a MACHINE").
//
// A red run of this test suppresses the ENTIRE coverage report in this vitest
// version, so when it fails the coverage floors are not even evaluated: it is
// the gate in front of every other coverage number.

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

/** Load-time ceiling in milliseconds. Adjusted for the coverage context — see the RE-ARMED block above. */
const LOAD_TIME_CEILING_MS = 15_000;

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
