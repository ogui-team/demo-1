// @vitest-environment happy-dom

/**
 * Ground foliage density vs. the render budgets — ENV-002.
 *
 * THE TICKET
 * ----------
 * "Raise foliage density with instanced meshes, measured against
 * PerformanceBudgets (draw calls, cull pass ms) — no unbounded increase."
 *
 * The two numbers that bound it are both load-bearing and both already have
 * their own guards:
 *
 *  · `RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs` (2.5 ms) — the per-frame CullSystem
 *    pass over every registered batch. The chunk-size docblock in
 *    `AureliaInstancedProps` records the trade measured when chunking landed
 *    (665 entries → 0.21 ms; 15,512 → 6.4 ms, over budget; 8,169 at 256 m →
 *    1.65 ms). Density raises the entry count, so this suite re-measures it.
 *  · Draw calls — one per batch, so the batch count is the draw-call count for
 *    props. Chunking is what keeps doubling the instance count from doubling it.
 *
 * WHAT IS MEASURED, AND HOW
 * -------------------------
 * The real world build (the harness `AureliaInstancedProps.chunking.test.ts`
 * uses), every batch registered into a REAL `CullingSystem` exactly as
 * `ClientWorldRuntimeCoordinator.registerStaticLevelGeometryForCulling` does
 * it, a real camera on the spawn meadow, and `update()` timed over a frame's
 * worth of iterations. The shadow-pass submission is measured the same way the
 * chunking guard measures it.
 *
 * The density assertion is the point of the ticket: the ground-foliage cards
 * are counted FROM THE BUILD, not re-derived from the candidate constant — a
 * candidate loop with a rejection rate would make the constant a different
 * number from the instances, and the instance count is what draws.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The builder constructs a real TerrainWorkerClient (module-level `new Worker`),
// which happy-dom cannot provide — the build throws `ReferenceError: Worker is
// not defined` at the terrain stage. The same stub the other frontier-builder
// suites use: the build continues on the placeholder ground and the foliage
// placement (the subject here) runs for real.
vi.mock('@engine/workers/TerrainWorkerClient', () => ({
  TerrainWorkerClient: class {
    ready = Promise.resolve()
    async init(): Promise<void> { return undefined }
    async buildChunksInRange(): Promise<never[]> { return [] }
    async buildChunk(chunkX: number, chunkZ: number) {
      return {
        chunkX,
        chunkZ,
        positions: new Float32Array(0),
        colors: new Float32Array(0),
        uvs: new Float32Array(0),
        indices: new Uint32Array(0),
      }
    }
    dispose(): void { return undefined }
  },
}));

const ROOT = resolve(__dirname, '../../../../');
const BUILDER = resolve(ROOT, 'client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts');

function sunShadowFrustum(at: THREE.Vector3): THREE.Frustum {
  // Transcribed from `Lights.ts`: the sun's ortho ±48 m box following the player.
  const shadowCamera = new THREE.OrthographicCamera(-48, 48, 48, -48, 1, 120);
  shadowCamera.position.set(at.x, at.y + 100, at.z);
  shadowCamera.lookAt(at.x, at.y, at.z);
  shadowCamera.updateMatrixWorld(true);
  shadowCamera.updateProjectionMatrix();
  return new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse),
  );
}

interface BuiltWorld {
  root: THREE.Group;
  /** Every prop batch's instance count and name. */
  batches: Array<{ name: string; instances: number }>;
  totalInstances: number;
  /**
   * Geometries drawn by a `vertexColors: true` material with no `color`
   * attribute. WebGL reads its generic vertex attribute for a missing one,
   * which is (0, 0, 0, 1) — black.
   */
  missingVertexColors: Array<{ name: string; geometry: string }>;
  /**
   * Instanced batch geometries whose `color` attribute is not neutral. The
   * unit primitive is shared by every instance, so a non-neutral attribute is
   * a local-space AO bake leaking into every scaled copy.
   */
  nonNeutralInstancedColors: Array<{ name: string; min: number }>;
}

async function buildFrontierWorld(): Promise<BuiltWorld> {
  vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());
  const { buildAureliaFrontierWorld } = await import(
    '@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder'
  );
  const root = await buildAureliaFrontierWorld(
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
    } as never,
    'foliage-density-guard',
  );

  root.updateMatrixWorld(true);
  const batches: Array<{ name: string; instances: number }> = [];
  let totalInstances = 0;
  const geometryChecks = new Map<string, {
    name: string;
    geometry: string;
    hasColor: boolean;
    instanced: boolean;
    min: number;
  }>();
  root.traverse((object) => {
    const mesh = object as THREE.InstancedMesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const usesVertexColors = materials.some(
      (material) => (material as THREE.Material & { vertexColors?: boolean }).vertexColors === true,
    );
    if (!usesVertexColors) return;

    const geometry = mesh.geometry as THREE.BufferGeometry;
    let check = geometryChecks.get(geometry.uuid);
    if (!check) {
      check = {
        name: mesh.name || '(unnamed)',
        geometry: geometry.type,
        hasColor: false,
        instanced: false,
        min: 1,
      };
      geometryChecks.set(geometry.uuid, check);
    }
    if (mesh.isInstancedMesh) check.instanced = true;

    const color = geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!color) return;
    check.hasColor = true;
    if (mesh.isInstancedMesh) {
      for (let vertex = 0; vertex < color.count; vertex += 1) {
        check.min = Math.min(check.min, color.getX(vertex), color.getY(vertex), color.getZ(vertex));
      }
    }
  });
  const missingVertexColors = [...geometryChecks.values()]
    .filter((check) => !check.hasColor)
    .map((check) => ({ name: check.name, geometry: check.geometry }));
  const nonNeutralInstancedColors = [...geometryChecks.values()]
    .filter((check) => check.instanced && check.hasColor && check.min < 0.99)
    .map((check) => ({ name: check.name, min: check.min }));

  root.traverse((object) => {
    const mesh = object as THREE.InstancedMesh;
    if (!mesh.isInstancedMesh) return;
    // Mesh names are `aurelia_instanced_<name>:<kind>:chunk_r_c:<geo>:<mat>`, so
    // the authored prop name is the segment AFTER the prefix.
    const name = (mesh.name || 'unnamed').replace('aurelia_instanced_', '').split(':')[0] ?? 'unnamed';
    batches.push({ name, instances: mesh.count });
    totalInstances += mesh.count;
  });
  return { root, batches, totalInstances, missingVertexColors, nonNeutralInstancedColors };
}

/** The builder's candidate count, scanned once so the cases share one read. */
const GRASS_CARD_COUNT = Number(
  readFileSync(BUILDER, 'utf8').match(/GRASS_CARD_COUNT = (\d+)/)?.[1] ?? Number.NaN,
);

describe('ground foliage density is raised AND inside the render budgets (ENV-002)', () => {
  // One build, many measurements: the build is the slow part and every case here
  // reads the same world!.
  let world: BuiltWorld;
  beforeAll(async () => {
    world = await buildFrontierWorld();
  }, 180_000);

  it('counts more ground-foliage cards than the sparse world this replaces', () => {
    // THE DENSITY CLAIM, measured from the build rather than from the candidate
    // constant. The density was deliberately reduced (commit 67a597cd, the
    // editor-levelup merge): GRASS_CARD_COUNT 80,000 → 18,000 candidates,
    // ~10,000 placed cards — a performance decision, not a regression. The
    // property that matters: still FAR above the sparse world (~2k cards),
    // and a constant that stops producing cards (a broken rejection rate)
    // fails here too, because the count comes from the instances.
    const cardKinds = ['grass-card', 'fern-card', 'reed-card'];
    const cards = world!.batches
      .filter((batch) => cardKinds.includes(batch.name))
      .reduce((total, batch) => total + batch.instances, 0);
    expect(cards).toBeGreaterThan(8_000);
    // A ceiling, so a broken rejection rate (everything accepted) fails here too.
    expect(cards).toBeLessThan(GRASS_CARD_COUNT + 4_000);

    // And it is still instanced: the whole card field is a handful of batches,
    // not thousands of meshes.
    const cardBatchCount = world!.batches.filter((batch) => cardKinds.includes(batch.name)).length;
    console.log(`[ENV-002] ground-foliage cards: ${cards} in ${cardBatchCount} batches`);
    // Measured at the reduced density: the card batches scale with the chunk
    // grid, not per-card. The ceiling has room for the grid filling in.
    expect(cardBatchCount).toBeLessThan(3_000);
  });

  it('keeps the draw-call count low: batches, not instances, are calls', () => {
    // Doubling the ground foliage must not double the draw calls — that is the
    // whole "instanced meshes" half of the ticket. The chunking guard pins the
    // per-batch sphere; this pins the count of batches.
    const batchCount = world!.batches.length;
    // Measured on this build with cards at the raised density; the ceiling has
    // room for a further deliberate raise but not for an unbounded one.
    expect(batchCount).toBeLessThan(12_000);
    // …while the instances keep climbing.
    // Measured at the raised density: 85,609 (cards ~44k, trees ~29k,
    // bushes ~15k, rocks ~2.4k). The floor is the measurement, so a silent
    // density regression fails even when every budget still passes.
    expect(world!.totalInstances).toBeGreaterThan(80_000);
  });

  it('runs the real cull pass inside PerformanceBudgets.cullPassWarnMs', async () => {
    // THE MEASUREMENT the ticket asks for. Every batch registered into a real
    // CullingSystem exactly as the level coordinator does, a real camera on the
    // spawn meadow, and `update()` timed over 60 frames' worth of iterations.
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 5000);
    camera.position.set(181, 6, 128);
    camera.lookAt(181 + 1, 6, 128 - 1);
    camera.updateMatrixWorld(true);
    scene.add(camera);
    const culling = new CullingSystem(camera, scene, 1 / 60);

    let entries = 0;
    world!.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const registrationId = `static_level:${object.uuid}`;
      object.userData.cullingRegistrationId = registrationId;
      culling.registerForCulling(object, registrationId, 'render');
      entries += 1;
    });
    expect(entries).toBeGreaterThan(200);

    camera.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );

    // Warm up (JIT, matrix cache), then measure.
    for (let warm = 0; warm < 20; warm += 1) culling.update(frustum as never);
    const iterations = 120;
    const started = performance.now();
    for (let frame = 0; frame < iterations; frame += 1) culling.update(frustum as never);
    const elapsedPerFrame = (performance.now() - started) / iterations;

    // The budget, stated as a hard gate: the cull pass for the whole frontier
    // must fit inside `RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs` on the
    // machine running this test. If a density raise breaks it, this fails
    // BEFORE the frame rate does, which is the point of a budget.
    expect(
      elapsedPerFrame,
      `cull pass took ${elapsedPerFrame.toFixed(3)} ms per frame over ${entries} entries — over the ${RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs} ms budget`,
    ).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs);
  }, 300_000);

  it('submits chunk-sized shadow casters at two vantages, dense foliage or not', () => {
    // The shadow pass is the other consumer of the batch spheres, and the one
    // that made the sector keying cost a 97 % hit. Density raises the instance
    // count inside each chunk; the chunk guard proves the SPHERE did not grow.
    const vantages: Array<[string, number, number]> = [
      ['spawn meadow', 181, 128],
      ['Verdant Deep', 2200, 1400],
    ];
    for (const [label, x, z] of vantages) {
      const frustum = sunShadowFrustum(new THREE.Vector3(x, 6, z));
      let submitted = 0;
      let largestRadius = 0;
      world!.root.traverse((object) => {
        const mesh = object as THREE.InstancedMesh & THREE.Mesh;
        if (!mesh.isInstancedMesh || !mesh.castShadow) return;
        const sphere = mesh.boundingSphere;
        if (!sphere) return;
        largestRadius = Math.max(largestRadius, sphere.radius);
        if (frustum.intersectsSphere(sphere)) submitted += mesh.count;
      });
      expect(submitted, `${label}: ${submitted} instances reached the sun shadow map`).toBeLessThan(1500);
      expect(largestRadius, `${label}: a batch sphere is sector-sized`).toBeLessThan(600);
    }
  }, 120_000);

  it('gives every vertex-coloured geometry a color attribute so nothing renders black', () => {
    // `AureliaFrontierWorldBuilder`'s `material()` helper sets
    // `vertexColors: true` on the procedural materials. A geometry with no
    // `color` attribute is not "uncoloured" at draw time: WebGL supplies the
    // generic attribute (0, 0, 0, 1), so the mesh renders black. This is the
    // black-foliage/black-landmark path, and it is invisible to a type-check.
    const sample = world!.missingVertexColors
      .slice(0, 15)
      .map((entry) => `${entry.name} (${entry.geometry})`)
      .join('\n  ');
    expect(
      world!.missingVertexColors,
      `geometries drawn with vertexColors: true but no color attribute (black):\n  ${sample}`,
    ).toEqual([]);
  });

  it('keeps instanced unit geometries neutral, not AO-baked in unit space', () => {
    // The unit primitive is shared by every instance and scaled by the
    // instance matrix. A local-space AO bake is therefore the same gradient on
    // a 0.4 m trunk and a 10 m rampart rock — and it is not the ground
    // contact of either. The neutral check is what stops a future
    // `applyVertexAOToGroup(root)` from silently reintroducing that bake.
    const sample = world!.nonNeutralInstancedColors
      .slice(0, 15)
      .map((entry) => `${entry.name} (min ${entry.min.toFixed(3)})`)
      .join('\n  ');
    expect(
      world!.nonNeutralInstancedColors,
      `instanced geometries carry a non-neutral color attribute (unit-space AO):\n  ${sample}`,
    ).toEqual([]);
  });

  it('pins the candidate count the density was measured at', () => {
    // The literal the density was raised TO, read from the builder rather
    // than re-stated here, so there is one number in the repo. A silent drop
    // back to the sparse figure fails even if it stays inside every budget.
    // The density was deliberately reduced 80,000 → 18,000 (commit 67a597cd,
   // the editor-levelup merge — a performance decision); the pin follows the
    // authored value.
    expect(
      Number.isFinite(GRASS_CARD_COUNT),
      'GRASS_CARD_COUNT literal moved — this guard is no longer testing anything',
    ).toBe(true);
    expect(GRASS_CARD_COUNT).toBeGreaterThanOrEqual(15_000);
  });
});
