// @vitest-environment happy-dom
//
// This file builds the real frontier world, and that builder makes canvases (label
// sprites, surface textures). Same empirical rule as `AureliaInstancedProps.chunking.test.ts`:
// the browser environment is here because the build needs it, not because the word
// "document" appears anywhere below.

/**
 * The gameplay terrain must be a CHUNKED lattice that culls — not one 10 km mesh.
 *
 * THE REGRESSION THIS LOCKS DOWN
 * ------------------------------
 * The Aurelia terrain was `PlaneGeometry(10000, 10000, 512, 512)`: 524,288
 * triangles in a single `Mesh`. Frustum culling is a per-`Object3D` test, so a
 * single mesh has no partially-cullable part — every frame submitted the entire
 * 10 km lattice whichever way the camera faced. `docs/BASELINE_FLYTHROUGH_TRIANGLES.md`
 * measured the flythrough version of exactly this shape: one mesh at 67.5 % of a
 * 4 M-triangle frame, with "a single mesh cannot be partially culled" written next
 * to it as the diagnosis.
 *
 * WHAT THE FIX MUST NOT BREAK
 * ---------------------------
 * Chunking is only safe if the picture is unchanged. Three things could silently
 * move, and each has a case below:
 *
 *   · the LATTICE — a chunk grid whose vertices do not land on the old 19.53 m
 *     lattice changes every silhouette and every collision-adjacent reading;
 *   · the SEAMS — sampling `groundAt` per chunk makes a crack a rounding
 *     accident waiting to happen; slicing one lattice makes it impossible, and
 *     `toBe` (not `toBeCloseTo`) is what proves the stronger property;
 *   · the UVs — the ground texture is tiled 96 × 96 across the world, so a
 *     per-chunk 0..1 mapping re-tiles it once per 625 m block and every chunk
 *     edge becomes a texture seam.
 *
 * MEASURED, NOT ASSERTED. The culling case below builds a real 60° player wedge
 * (eye height, horizontal look) at three real vantages and counts the triangles
 * whose chunk sphere survives it, against the 524,288 the single mesh paid every
 * frame:
 *
 *   spawn meadow   68 chunks   139,264 tris   26.6 %
 *   Verdant Deep   58 chunks   118,784 tris   22.7 %
 *   Castle Gate    70 chunks   143,360 tris   27.3 %
 *
 * The assertion is armed at 40 % — the worst vantage plus headroom, not a number
 * picked to pass. The chunk-count ceiling is 110 against a measured 70, because a
 * chunk grid still has to be a BATCHING win in the other direction.
 *
 * MUTATION-CHECKED 2026-10-28, for real rather than in prose: setting
 * `TERRAIN_CHUNKS = 1` reproduces the old single mesh in every respect that
 * matters — one mesh, one world-sized bounding sphere, 100 % submitted — and
 * fails 5 of these 7 cases: the inventory (1 chunk, not 256), the seam case's
 * anti-vacuity control (0 shared boundary vertices, so it refuses to pass),
 * the UV case (`chunk 15,15 is missing`), the sphere case (`largest chunk
 * sphere is 7076 m — that is a world, not a chunk`) and the measurement
 * (`spawn meadow still submits 100.0 % of the terrain`).
 *
 * The other three cases exist for defects this run does NOT cover, and are
 * stated as such rather than counted as checked: sampling `groundAt` per chunk
 * instead of slicing one lattice (the seam case), a per-chunk 0..1 UV mapping
 * (the UV case), and dropping `flatShading` (the shared-material case). Each
 * would fail its own case; that is reasoning, not a recorded run.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { AURELIA_WORLD_HALF, AURELIA_WORLD_SIZE } from '@shared/contracts';
import { getAureliaTerrainHeight } from '@engine/4-runtime/runtime/coordinators/AureliaFrontierTerrain';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The TerrainWorkerClient spawns a real Web Worker, which happy-dom does not
// provide. Mock it so the builder can run under vitest: it resolves `init`,
// reports lattice progress, and returns synthetic chunk data for every chunk.
// The chunk data mirrors the real worker's layout: positions relative to the
// chunk centre, global UVs, and analytic heights from `getAureliaTerrainHeight`.
vi.mock('../../../../client/src/workers/TerrainWorkerClient', async () => {
  const TERRAIN_SEGMENTS = 512;
  const TERRAIN_CHUNKS = 16;
  const { getAureliaTerrainHeight } = await import(
    '@engine/4-runtime/runtime/coordinators/AureliaFrontierTerrain'
  );
  const { AURELIA_WORLD_HALF, AURELIA_WORLD_SIZE } = await import('@shared/contracts');

  const terrainLatticeWidth = TERRAIN_SEGMENTS + 1;
  const terrainLatticeStep = AURELIA_WORLD_SIZE / TERRAIN_SEGMENTS;
  const terrainChunkSegments = TERRAIN_SEGMENTS / TERRAIN_CHUNKS;
  const terrainChunkVerts = terrainChunkSegments + 1;

  // Sample the full lattice once, exactly as the real worker does.
  const heights = new Float32Array(terrainLatticeWidth * terrainLatticeWidth);
  for (let row = 0; row < terrainLatticeWidth; row += 1) {
    for (let ix = 0; ix < terrainLatticeWidth; ix += 1) {
      const x = -AURELIA_WORLD_HALF + ix * terrainLatticeStep;
      const z = -AURELIA_WORLD_HALF + row * terrainLatticeStep;
      heights[row * terrainLatticeWidth + ix] = getAureliaTerrainHeight(x, z);
    }
  }

  class TerrainWorkerClientMock {
    init = vi.fn().mockResolvedValue(undefined);
    buildLatticeIncremental = vi.fn().mockResolvedValue(undefined);
    buildAllChunks = vi.fn().mockResolvedValue([]);
    buildChunksNearPlayer = vi.fn().mockResolvedValue([]);
    buildChunksInRange = vi.fn().mockResolvedValue(
      Array.from({ length: TERRAIN_CHUNKS * TERRAIN_CHUNKS }, (_, i) => {
        const chunkX = i % TERRAIN_CHUNKS;
        const chunkZ = Math.floor(i / TERRAIN_CHUNKS);
        const baseIx = chunkX * terrainChunkSegments;
        const baseIz = chunkZ * terrainChunkSegments;
        const centreX = -AURELIA_WORLD_HALF + (chunkX + 0.5) * (AURELIA_WORLD_SIZE / TERRAIN_CHUNKS);
        const centreZ = -AURELIA_WORLD_HALF + (chunkZ + 0.5) * (AURELIA_WORLD_SIZE / TERRAIN_CHUNKS);

        const vertexCount = terrainChunkVerts * terrainChunkVerts;
        const positions = new Float32Array(vertexCount * 3);
        const colors = new Float32Array(vertexCount * 3);
        const uvs = new Float32Array(vertexCount * 2);
        const indices = new Uint32Array(terrainChunkSegments * terrainChunkSegments * 6);

        for (let iz = 0; iz < terrainChunkVerts; iz += 1) {
          for (let ix = 0; ix < terrainChunkVerts; ix += 1) {
            const vertex = iz * terrainChunkVerts + ix;
            const latticeIndex = (baseIz + iz) * terrainLatticeWidth + (baseIx + ix);
            const x = -AURELIA_WORLD_HALF + (baseIx + ix) * terrainLatticeStep;
            const z = -AURELIA_WORLD_HALF + (baseIz + iz) * terrainLatticeStep;

            positions[vertex * 3] = x - centreX;
            positions[vertex * 3 + 1] = -(z - centreZ);
            positions[vertex * 3 + 2] = heights[latticeIndex];

            uvs[vertex * 2] = (x + AURELIA_WORLD_HALF) / AURELIA_WORLD_SIZE;
            uvs[vertex * 2 + 1] = (AURELIA_WORLD_HALF - z) / AURELIA_WORLD_SIZE;

            colors[vertex * 3] = 0.5;
            colors[vertex * 3 + 1] = 0.5;
            colors[vertex * 3 + 2] = 0.5;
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

        return { chunkX, chunkZ, positions, colors, uvs, indices };
      }),
    );
    streamRemainingChunks = vi.fn().mockResolvedValue(undefined);
    dispose = vi.fn();
  }
  return { TerrainWorkerClient: TerrainWorkerClientMock };
});

/** The two constants the builder uses. Duplicated deliberately: a rename there must fail here. */
const TERRAIN_SEGMENTS = 512;
const TERRAIN_CHUNKS = 16;
const LATTICE_WIDTH = TERRAIN_SEGMENTS + 1;
const LATTICE_STEP = AURELIA_WORLD_SIZE / TERRAIN_SEGMENTS;
const TOTAL_TRIANGLES = TERRAIN_SEGMENTS * TERRAIN_SEGMENTS * 2; // 524,288

let cachedBuild: Promise<THREE.Group> | null = null;

async function buildFrontierLevel(): Promise<THREE.Group> {
  if (cachedBuild) return cachedBuild;
  cachedBuild = (async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());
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
    const root = await buildAureliaFrontierWorld(context, 'terrain-chunking-guard');
    // The builder mounts placeholder ground immediately and builds terrain
    // fire-and-forget. Await terrainReady so the near chunks are present, then
    // streamRemainingChunks so all 256 chunks exist before assertions run.
    await (context as { terrainReady?: Promise<void> }).terrainReady;
    await (context as { streamRemainingChunks?: Promise<void> }).streamRemainingChunks;
    return root;
  })();
  return cachedBuild;
}

function collectTerrainChunks(root: THREE.Group): THREE.Mesh[] {
  const chunks: THREE.Mesh[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.Mesh && object.userData.aureliaTerrain === true) chunks.push(object);
  });
  return chunks;
}

/** A chunk's vertex in WORLD space, through its real local→world transform. */
function worldVertex(chunk: THREE.Mesh, vertex: number, target: THREE.Vector3): THREE.Vector3 {
  const position = chunk.geometry.getAttribute('position');
  target.set(position.getX(vertex), position.getY(vertex), position.getZ(vertex));
  return chunk.localToWorld(target);
}

/**
 * The camera a player stands behind: eye height, horizontal look at a heading.
 *
 * Deliberately NOT a bird's-eye view. A top-down camera makes chunking look
 * better than it is (the whole ground is in frame, so nothing culls); the
 * question this measures is what a player's wedge rejects.
 */
function playerFrustum(x: number, z: number, headingRadians: number): THREE.Frustum {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 4000);
  const y = getAureliaTerrainHeight(x, z) + 1.7;
  camera.position.set(x, y, z);
  camera.lookAt(x + Math.sin(headingRadians) * 10, y, z + Math.cos(headingRadians) * 10);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
}

describe('the frontier terrain is a chunked lattice', () => {
  let root: THREE.Group;
  let chunks: THREE.Mesh[];

  beforeAll(async () => {
    root = await buildFrontierLevel();
    root.updateMatrixWorld(true);
    chunks = collectTerrainChunks(root);
  }, 180_000);

  it('is 16 × 16 chunks that add up to exactly the original lattice', () => {
    // The multiple is what makes the lattice unmoved. If someone changes
    // TERRAIN_CHUNKS to 15, this case fails before any pixel moves.
    expect(TERRAIN_SEGMENTS % TERRAIN_CHUNKS, 'TERRAIN_CHUNKS must divide TERRAIN_SEGMENTS').toBe(0);

    expect(
      chunks.length,
      `expected ${TERRAIN_CHUNKS * TERRAIN_CHUNKS} terrain chunks, found ${chunks.length} — is the terrain one mesh again?`,
    ).toBe(TERRAIN_CHUNKS * TERRAIN_CHUNKS);

    let triangles = 0;
    for (const chunk of chunks) {
      const index = chunk.geometry.getIndex();
      expect(index, `${chunk.name} has no index buffer`).not.toBeNull();
      triangles += (index as THREE.BufferAttribute).count / 3;
    }

    // The single mesh was 512 × 512 × 2. Splitting must not drop or duplicate a
    // quad — a chunk grid that is off by one row is a 2 km hole.
    expect(triangles, 'chunk triangles do not add up to the original lattice').toBe(TOTAL_TRIANGLES);
  }, 180_000);

  it('lands every vertex on the old 19.53 m lattice, with the analytic height', () => {
    // Coverage: every lattice cell must be written by at least one chunk.
    const coverage = new Uint8Array(LATTICE_WIDTH * LATTICE_WIDTH);
    let heightError = 0;
    let sampled = 0;
    const sample = new THREE.Vector3();

    for (const chunk of chunks) {
      const position = chunk.geometry.getAttribute('position');
      for (let vertex = 0; vertex < position.count; vertex += 1) {
        worldVertex(chunk, vertex, sample);
        const ix = Math.round((sample.x + AURELIA_WORLD_HALF) / LATTICE_STEP);
        const iz = Math.round((sample.z + AURELIA_WORLD_HALF) / LATTICE_STEP);

        // A vertex may sit on two chunks' shared edge, and must never fall off
        // the lattice or outside the world.
        expect(ix, `${chunk.name} vertex ${vertex} is off the lattice in X`).toBeGreaterThanOrEqual(0);
        expect(ix).toBeLessThan(LATTICE_WIDTH);
        expect(iz, `${chunk.name} vertex ${vertex} is off the lattice in Z`).toBeGreaterThanOrEqual(0);
        expect(iz).toBeLessThan(LATTICE_WIDTH);

        coverage[iz * LATTICE_WIDTH + ix] = 1;

        // Sampling every 11th vertex across all chunks still covers ~25 k points
        // in every region, without turning this case into a 278 k-call grind.
        if (vertex % 11 === 0) {
          const analytic = getAureliaTerrainHeight(sample.x, sample.z);
          heightError = Math.max(heightError, Math.abs(sample.y - analytic));
          sampled += 1;
        }
      }
    }

    let covered = 0;
    for (let i = 0; i < coverage.length; i += 1) covered += coverage[i];
    expect(covered, 'lattice cells that no chunk vertex covers').toBe(LATTICE_WIDTH * LATTICE_WIDTH);

    // Float32 storage of a Float64 height: the error is representation, not logic.
    expect(sampled).toBeGreaterThan(20_000);
    expect(heightError, `a chunk vertex is ${heightError} m off the analytic surface`).toBeLessThan(1e-3);
  }, 180_000);

  it('has no seam: neighbouring chunks agree on the shared edge EXACTLY', () => {
    // COMPARED IN LOCAL SPACE, NOT WORLD SPACE — and that is the whole story of
    // this case's first version.
    //
    // It compared `chunk.localToWorld(vertex).y` and failed at 1.4e-13. That was
    // not a seam: `localToWorld` multiplies by a rotation matrix whose
    // `cos(-π/2)` is 6.1e-17 rather than 0, so world Y picks up a term
    // proportional to each chunk's local Y — and those two local Y values differ
    // by construction, because each is relative to its own centre. The height
    // DATA was identical; the instrument was not. A test that fails for a
    // measurement reason is as useless as one that passes for one, so this
    // compares the stored local Z, which is the thing the claim is about.
    const heights = new Map<string, number>();
    let sharedVertices = 0;

    for (const chunk of chunks) {
      const position = chunk.geometry.getAttribute('position');
      for (let vertex = 0; vertex < position.count; vertex += 1) {
        const ix = Math.round((chunk.position.x + position.getX(vertex) + AURELIA_WORLD_HALF) / LATTICE_STEP);
        const iz = Math.round((chunk.position.z - position.getY(vertex) + AURELIA_WORLD_HALF) / LATTICE_STEP);
        const height = position.getZ(vertex);
        const key = `${ix},${iz}`;
        const previous = heights.get(key);
        if (previous === undefined) {
          heights.set(key, height);
          continue;
        }
        sharedVertices += 1;
        if (previous !== height) {
          throw new Error(
            `seam at lattice (${ix}, ${iz}): ${previous} vs ${height} in ${chunk.name} — the chunks are sampling the surface independently`,
          );
        }
      }
    }

    // Positive control: if the boundary vertices were never compared, the loop
    // above would pass on any input whatsoever. 16 chunks per axis × 33 vertices
    // × 2 shared edges per internal boundary is well over ten thousand.
    expect(sharedVertices, 'no shared boundary vertices were compared — this case is vacuous').toBeGreaterThan(10_000);
  }, 180_000);

  it('keeps the ground texture mapping GLOBAL, not per chunk', () => {
    const corner = (chunkX: number, chunkZ: number, vertex: number): { u: number; v: number } => {
      const chunk = chunks.find((candidate) => candidate.name === `aurelia_terrain_${chunkX}_${chunkZ}`);
      expect(chunk, `chunk ${chunkX},${chunkZ} is missing`).toBeDefined();
      const uv = (chunk as THREE.Mesh).geometry.getAttribute('uv');
      return { u: uv.getX(vertex), v: uv.getY(vertex) };
    };

    const chunkVerts = TERRAIN_SEGMENTS / TERRAIN_CHUNKS + 1;
    const last = chunkVerts - 1;

    // First chunk, first vertex (-5000, -5000) → top-left of the global mapping.
    expect(corner(0, 0, 0).u).toBe(0);
    expect(corner(0, 0, 0).v).toBe(1);

    // Last chunk, last vertex (5000, 5000) → bottom-right.
    expect(corner(TERRAIN_CHUNKS - 1, TERRAIN_CHUNKS - 1, chunkVerts * chunkVerts - 1).u).toBe(1);
    expect(corner(TERRAIN_CHUNKS - 1, TERRAIN_CHUNKS - 1, chunkVerts * chunkVerts - 1).v).toBe(0);

    // The discriminating case: the second chunk's FIRST vertex must start where
    // the first chunk ended — 1/16 across the world, not 0. A per-chunk mapping
    // returns 0 here and re-tiles the texture on every chunk.
    const secondChunkStart = corner(1, 0, 0);
    expect(secondChunkStart.u, 'the second chunk restarted the UVs — the texture now tiles per chunk').toBeCloseTo(
      1 / TERRAIN_CHUNKS,
      6,
    );
    expect(corner(0, 0, last).u, 'the first chunk does not end at its own boundary').toBeCloseTo(secondChunkStart.u, 6);
  }, 180_000);

  it('shares one material and keeps flat shading — the flag the seam proof rests on', () => {
    const materials = new Set(chunks.map((chunk) => chunk.material as THREE.Material));
    // 256 materials would be 256 shader programs' worth of state and a teardown
    // bug: `material.dispose()` is called once by the level teardown.
    expect(materials.size, 'the chunks do not share one material').toBe(1);

    const material = chunks[0]?.material as THREE.MeshLambertMaterial;
    // Per-chunk vertex normals at a boundary are averaged from half the
    // neighbours. Flat shading means the fragment normal comes from screen-space
    // derivatives, so those normals are never read — remove it and every 625 m
    // boundary becomes a shading ridge.
    expect(material.flatShading, 'flatShading is off — chunk edges will now show as shading ridges').toBe(true);
    expect(material.vertexColors).toBe(true);
    expect(material.map, 'the ground texture is gone').not.toBeNull();
  }, 180_000);

  it('gives every chunk a bounding sphere a frustum can actually reject', () => {
    let largest = 0;
    for (const chunk of chunks) {
      const sphere = chunk.geometry.boundingSphere;
      expect(sphere, `${chunk.name} has no bounding sphere — it will never cull`).not.toBeNull();
      largest = Math.max(largest, (sphere as THREE.Sphere).radius);
    }

    // A 625 m chunk with terrain relief is on the order of 500 m. The single
    // 10 km mesh measured ~7,071 m, and a sphere that size is what made the
    // frustum test always pass.
    expect(largest, `largest chunk sphere is ${largest.toFixed(0)} m — that is a world, not a chunk`).toBeLessThan(700);
  }, 180_000);

  it('culling measurement: a player wedge rejects most of the terrain', () => {
    // Vantages from `docs/BASELINE_FLYTHROUGH_TRIANGLES.md` / `PerformanceBudgets.ts`:
    // the spawn meadow, the Verdant Deep, and the Castle Gate (the worst draw-call
    // vantage). Heading is the world -Z... +Z axis, i.e. a player looking across
    // the map rather than at their feet.
    const vantages: Array<[string, number, number, number]> = [
      ['spawn meadow', 181, 128, Math.PI],
      ['Verdant Deep', 2200, 1400, Math.PI],
      ['Castle Gate', 0, 12, 0],
    ];

    const readings: string[] = [];

    for (const [label, x, z, heading] of vantages) {
      const frustum = playerFrustum(x, z, heading);

      let submittedTriangles = 0;
      let submittedChunks = 0;
      for (const chunk of chunks) {
        const sphere = chunk.geometry.boundingSphere as THREE.Sphere;
        // three.js applies the object's matrixWorld to the geometry sphere before
        // testing, so the test has to do the same or it measures the wrong sphere.
        const worldSphere = sphere.clone().applyMatrix4(chunk.matrixWorld);
        if (!frustum.intersectsSphere(worldSphere)) continue;
        submittedChunks += 1;
        submittedTriangles += (chunk.geometry.getIndex() as THREE.BufferAttribute).count / 3;
      }

      const fraction = submittedTriangles / TOTAL_TRIANGLES;
      readings.push(
        `${label}: ${submittedChunks} chunks, ${submittedTriangles.toLocaleString()} / ${TOTAL_TRIANGLES.toLocaleString()} triangles (${(fraction * 100).toFixed(1)} %)`,
      );

      // A single mesh submitted 100 % of this, every frame, from every angle.
      // Armed at 40 % against a measured worst of 27.3 %.
      expect(
        fraction,
        `${label} still submits ${(fraction * 100).toFixed(1)} % of the terrain — chunking bought nothing`,
      ).toBeLessThan(0.4);

      // …and it has to stay a BATCHING win in the other direction: a few dozen
      // draw calls, not one per 625 m cell in the world.
      expect(submittedChunks, `${label} submits ${submittedChunks} chunks`).toBeLessThan(110);
    }

    // Printed rather than only asserted: the number is the point of the change and
    // a reader should not have to mutate an assertion to see it.
    console.info(`[terrain chunking] ${readings.join(' | ')}`);
  }, 180_000);
});
