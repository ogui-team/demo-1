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

/**
 * Instanced prop batches must be CHUNKS, not SECTORS.
 *
 * THE REGRESSION THIS LOCKS DOWN
 * ------------------------------
 * Prop batches were keyed by a 3×3 sector grid over the 10 km world, so one
 * `InstancedMesh` spanned 3.33 km and its bounding sphere covered the whole
 * sector. Every consumer of that sphere is a frustum test, and a sphere that
 * size intersects any frustum that comes near it:
 *
 *   · three.js submits an object to a shadow map when
 *     `!frustumCulled || _frustum.intersectsObject(object)`. The sun's shadow
 *     camera is an ortho ±48 m box that follows the player, so on the real
 *     build 2,501 instances were submitted for a player standing on the spawn
 *     meadow and 15,636 for one standing in the Verdant Deep — into a 2048²
 *     map in which only the handful inside 48 m can land at all.
 *   · `CullingSystem` measures the camera against `cullCenter` with a 1500 m
 *     budget plus `cullRadius`, so the sector-sized radius pushed the effective
 *     distance to ~3.5 km and whole sectors stayed drawn from across the map.
 *
 * three.js has no per-instance frustum test, so the size of the batched sphere
 * is the only lever. This test builds the real world (the same mocked
 * environment `FrontierWorldBuildProfile.test.ts` uses — the render-only
 * texture dependency is stubbed, the scene is a real `THREE.Scene`) and asserts
 * the chunks are small enough that a shadow-casting sphere near the player
 * submits a few dozen instances, not thousands.
 *
 * MUTATION-CHECKED: restoring the sector key (`PROP_CHUNK_SIZE = 3333`)
 * collapses the batch count to ~111 and pushes the shadow submission back to
 * four figures — the shadow assertion below fails. Setting it to the old 256 m
 * explodes the batch/draw-call count to ~8,169 (measured live: 4,196 in-frustum
 * draw calls, 48 ms render, 15 fps on a GTX 1060) — the draw-call assertion
 * below fails. The chunk must stay large enough to keep draw calls bounded and
 * small enough that a shadow sphere is still rejectable: the two ceilings are
 * the whole point.
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The TerrainWorkerClient spawns a real Web Worker, which vitest's happy-dom
// does not provide. Mock it so the builder can run under vitest: `init`
// resolves immediately and `buildChunksInRange` returns no near chunks — the
// prop batches this test asserts against are built regardless of terrain.
vi.mock('../../../../client/src/workers/TerrainWorkerClient', async () => {
  class TerrainWorkerClientMock {
    init = vi.fn().mockResolvedValue(undefined);
    buildChunksInRange = vi.fn().mockResolvedValue([]);
    streamRemainingChunks = vi.fn().mockResolvedValue(undefined);
    dispose = vi.fn();
  }
  return { TerrainWorkerClient: TerrainWorkerClientMock };
});

const ROOT = resolve(__dirname, '../../../../');
const INSTANCED_PROPS = resolve(ROOT, 'client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts');

/**
 * The sun's shadow box, transcribed from `Lights.ts`: ortho ±48 m around the
 * camera. The frustum is what three.js tests each caster's sphere against.
 */
function sunShadowFrustum(at: THREE.Vector3): THREE.Frustum {
  const shadowCamera = new THREE.OrthographicCamera(-48, 48, 48, -48, 1, 120);
  shadowCamera.position.set(at.x, at.y + 100, at.z);
  shadowCamera.lookAt(at.x, at.y, at.z);
  shadowCamera.updateMatrixWorld(true);
  shadowCamera.updateProjectionMatrix();
  return new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse),
  );
}

async function buildFrontierLevel(signal?: AbortSignal): Promise<THREE.Group> {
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
      reportBuildProgress: () => undefined,
      signal,
    } as never,
    'chunking-guard',
  );
}

describe('instanced prop batching stays spatially chunked', () => {
  it('keeps the chunk size a CHUNK — the literal cannot drift back to a sector', () => {
    // A source scan rather than a behavioural read, exactly as
    // `AureliaInstancedProps.cullBudget.test.ts` reads `cullMaxDistance`: the
    // builder needs no scene or renderer, so the value cannot be observed from a
    // built batch. `readNumber` throws rather than defaulting, and the first
    // case below asserts the literal was actually found, so a rename fails
    // loudly instead of going quiet.
    const match = readFileSync(INSTANCED_PROPS, 'utf8').match(/PROP_CHUNK_SIZE = (\d+)/);
    const raw = match?.[1];
    expect(raw, 'PROP_CHUNK_SIZE literal moved — this guard is no longer testing anything').toBeDefined();
    const chunk = Number(raw);
    // A chunk is what the shadow frustum can reject. A sector (3,333 m) is what
    // it cannot: the sphere spans 3.33 km and always intersects the light.
    expect(chunk).toBeLessThan(1200);
    // …and it has to stay an instancing win: one draw call per few hundred
    // metres, not one per prop.
    expect(chunk).toBeGreaterThanOrEqual(64);
  }, 30_000);

  it('submits a chunk-sized set of casters to the sun shadow map, not a sector', async () => {
    const root = await buildFrontierLevel();
    root.updateMatrixWorld(true);

    const vantages: Array<[string, number, number]> = [
      ['spawn meadow', 181, 128],
      ['Verdant Deep', 2200, 1400],
    ];

    for (const [label, x, z] of vantages) {
      const at = new THREE.Vector3(x, 6, z);
      const frustum = sunShadowFrustum(at);

      let submittedInstances = 0;
      let submittedBatches = 0;
      let largestRadius = 0;
      root.traverse((object) => {
        const mesh = object as THREE.InstancedMesh & THREE.Mesh;
        if (!mesh.isInstancedMesh || !mesh.castShadow) return;
        const sphere = mesh.boundingSphere;
        if (!sphere) return;
        largestRadius = Math.max(largestRadius, sphere.radius);
        if (frustum.intersectsSphere(sphere)) {
          submittedBatches += 1;
          submittedInstances += mesh.count;
        }
      });

      // The whole point: a sphere test that now rejects. Under the sector
      // keying these numbers were 2,501 and 15,636.
      expect(
        submittedInstances,
        `${label}: ${submittedInstances} instances from ${submittedBatches} batches reached the sun's shadow map — the spheres are sector-sized again`,
      ).toBeLessThan(4000);
      // No batch may span a sector. 3,333 m / 2 half-diagonal ≈ 1,650 m plus
      // prop height; a 1024 m chunk is ~724 m. This is the invariant the shadow
      // number above is downstream of.
      expect(
        largestRadius,
        `a batch has a ${largestRadius.toFixed(0)} m bounding sphere — that is a sector, not a chunk`,
      ).toBeLessThan(900);
    }
  }, 180_000);

  it('keeps the total batch count bounded — the draw-call ceiling', async () => {
    // THE OTHER SIDE OF THE TRADE. A batch is one InstancedMesh = one draw call.
    // The old 256 m chunk produced ~8,169 batches (measured live: 4,196 in-frustum
    // draw calls, 48 ms render, 15 fps). 1024 m produces ~510. This assertion is
    // what the shadow-only guard above never checked.
    const root = await buildFrontierLevel();
    let batches = 0;
    root.traverse((object) => {
      if ((object as THREE.InstancedMesh).isInstancedMesh) batches += 1;
    });
    expect(
      batches,
      `${batches} instanced batches — each is a draw call; the chunk is too small and the host is draw-call-bound`,
    ).toBeLessThan(1500);
  }, 180_000);

  it('aborts before building when the caller signal is already aborted', async () => {
    // Cancellation contract (S4-T3): a build the user left mid-load unwinds
    // at its first stage checkpoint instead of mounting an orphan world.
    // Pre-aborted keeps this fast: the guard test above proves the un-aborted
    // path builds; this case proves the signal is actually consulted.
    const controller = new AbortController();
    controller.abort();
    await expect(buildFrontierLevel(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  }, 60_000);
});
