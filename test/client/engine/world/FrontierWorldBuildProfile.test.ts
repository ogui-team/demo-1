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
 * WHERE THE FRONTIER WORLD BUILD SPENDS ITS TIME.
 *
 * The loading screen says "Carving the coastline … Waking the frontier", and
 * until now nothing said how long each of those phases actually takes on a
 * 10 km map. This run builds the world for real (the same mocked environment
 * `FrontierBuilderGeometryGuard.test.ts` uses — the render-only texture
 * dependency is stubbed, the scene is a real THREE.Scene) and reports:
 *
 *   · the builder's OWN phase timeline — `reportBuildProgress` already names
 *     every phase and awaits between them, so the timeline is instrumentation
 *     that exists rather than instrumentation added;
 *   · the total wall time, and the time the build spends outside its reported
 *     phases (the phases report AROUND work, so the difference is the work);
 *   · what it produced: meshes, unique geometries, unique materials, sprites.
 *     Unique geometry/material counts are the instancing question — a scene
 *     of 5 000 meshes with 20 materials is cheap to draw, 5 000 materials is
 *     not, and nothing in the repo has ever reported which one the frontier
 *     is.
 *
 * It asserts only that the build COMPLETES; the numbers are the point. Run it
 * with `--reporter=verbose` to see the table.
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getAureliaStructureColliders } from '@shared/contracts';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The TerrainWorkerClient spawns a real Web Worker, which vitest's happy-dom
// does not provide. Mock it so the builder can run under vitest: `init`
// resolves immediately and `buildChunksInRange` returns no near chunks, so the
// builder proceeds straight to the world-dressing phases this test profiles.
vi.mock('../../../../client/src/workers/TerrainWorkerClient', async () => {
  class TerrainWorkerClientMock {
    init = vi.fn().mockResolvedValue(undefined);
    buildChunksInRange = vi.fn().mockResolvedValue([]);
    streamRemainingChunks = vi.fn().mockResolvedValue(undefined);
    dispose = vi.fn();
  }
  return { TerrainWorkerClient: TerrainWorkerClientMock };
});

interface Phase {
  label: string;
  progress: number;
  atMs: number;
}

interface WorldStats {
  meshes: number;
  instancedMeshes: number;
  sprites: number;
  lines: number;
  uniqueGeometries: number;
  uniqueMaterials: number;
  triangles: number;
}

function statsOf(root: THREE.Object3D): WorldStats {
  const geometries = new Set<unknown>();
  const materials = new Set<unknown>();
  const stats: WorldStats = {
    meshes: 0,
    instancedMeshes: 0,
    sprites: 0,
    lines: 0,
    uniqueGeometries: 0,
    uniqueMaterials: 0,
    triangles: 0,
  };
  root.traverse((object) => {
    if ((object as THREE.InstancedMesh).isInstancedMesh) {
      stats.instancedMeshes += 1;
      const instanced = object as THREE.InstancedMesh;
      geometries.add(instanced.geometry);
      materials.add(instanced.material);
      const index = instanced.geometry.getIndex();
      const position = instanced.geometry.getAttribute('position');
      const perInstance = index
        ? index.count / 3
        : position
          ? position.count / 3
          : 0;
      stats.triangles += perInstance * instanced.count;
      return;
    }
    if ((object as THREE.Sprite).isSprite) {
      stats.sprites += 1;
      return;
    }
    if ((object as THREE.Line).isLine) {
      stats.lines += 1;
      return;
    }
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    stats.meshes += 1;
    geometries.add(mesh.geometry);
    materials.add(mesh.material);
    const index = mesh.geometry.getIndex();
    const position = mesh.geometry.getAttribute('position');
    if (index) stats.triangles += index.count / 3;
    else if (position) stats.triangles += position.count / 3;
  });
  stats.uniqueGeometries = geometries.size;
  stats.uniqueMaterials = materials.size;
  return stats;
}

describe('frontier world build — where the seconds go', () => {
  it('reports the phase timeline and the scene it produces', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());

    const phases: Phase[] = [];
    const startedAt = Date.now();
    const reportBuildProgress = (label: string, progress: number) => {
      phases.push({ label, progress, atMs: Date.now() - startedAt });
    };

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
        reportBuildProgress,
      } as never,
      'frontier-profile',
    );
    const totalMs = Date.now() - startedAt;

    expect(root).toBeInstanceOf(THREE.Group);
    expect(phases.length).toBeGreaterThan(4);

    // ── the report ────────────────────────────────────────────────────────
    // `reportBuildProgress` fires at a phase's START, so the time between
    // report N and report N+1 is phase N's WORK. The rows below attribute each
    // delta to the label that OWNS the work, not the one that closes it.
    const rows: string[] = [];
    for (let index = 0; index < phases.length; index += 1) {
      const phase = phases[index];
      const next = phases[index + 1];
      const end = next ? next.atMs : totalMs;
      const workMs = end - phase.atMs;
      rows.push(
        `  ${phase.label.padEnd(34)} ${String(phase.progress.toFixed(2)).padStart(5)}  ${String(workMs).padStart(6)} ms of work`,
      );
    }
    rows.push(`  ${'TOTAL'.padEnd(34)} ${''.padStart(5)}  ${String(totalMs).padStart(6)} ms`);

    const stats = statsOf(root);
    const boxes = getAureliaStructureColliders();
    rows.push('');
    rows.push(`  meshes ${stats.meshes} · instanced ${stats.instancedMeshes} · sprites ${stats.sprites} · lines ${stats.lines}`);
    rows.push(`  unique geometries ${stats.uniqueGeometries} · unique materials ${stats.uniqueMaterials}`);
    rows.push(`  triangles ${stats.triangles.toLocaleString('en-US')} · structure colliders ${boxes.length}`);

    // eslint-disable-next-line no-console
    console.log(`\n[WORLD_BUILD_PROFILE]\n${rows.join('\n')}\n`);

    // The one assertion that is a real invariant rather than a measurement:
    // material count must not scale with mesh count, or the instancing
    // question is being lost one copy at a time.
    expect(stats.uniqueMaterials).toBeLessThan(stats.meshes + stats.instancedMeshes);
  }, 180_000);
});
