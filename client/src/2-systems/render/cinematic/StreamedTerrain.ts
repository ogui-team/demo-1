// File: client/src/2-systems/render/cinematic/StreamedTerrain.ts
//
// THE ASSEMBLY
// -------------
// Pool, store, residency policy, chunk renderer, scheduler — five modules that
// were written, self-tested, and then never wired to anything. This is the file
// that turns them into a world.
//
// WHY IT EXISTS, IN ONE NUMBER
// ----------------------------
// The benchmark measured 4 000 000 triangles in ONE draw call costing 38.94 ms,
// and it established that the cost is the size of a single submission rather than
// the triangle count. Holding 49 km at the same detail in one mesh needs ~530 MB
// of vertex data and does not fit at all. Streaming the same world spends a BOUNDED
// amount: residency is decided by the load horizon, not by the world size, so a
// 49 km world and a 500 km world have identical resident sets. That inversion is
// the whole point of the pipeline and it is the reason this assembly is worth
// having.
//
// THE FLOATING-ORIGIN RULE, WHICH IS NOT OPTIONAL
// ----------------------------------------------
// `RenderOriginShift` subtracts the origin from the CAMERA only. Chunk geometry
// therefore has to be converted to render space by hand, every frame — which is
// what `TerrainChunkRenderer.applyOrigin` does, and why the scheduler calls it
// per chunk per frame rather than on rebase events.
//
// The origin this module reads is supplied by the CALLER as a callback, not
// constructed here. Two origins in one process would double-shift every chunk by
// their difference, and the symptom — terrain that is very slightly or very badly
// in the wrong place — is exactly the kind that reads as a rendering bug rather
// than as an architecture mistake. One owner: whoever already owns the engine's
// origin.
//
// WHY THE ORIGIN IS ASKED FOR PREDICTIVELY
// -----------------------------------------
// The scheduler runs in the render phase, which is AFTER the engine's
// `beginRenderFrame` has decided whether to re-base. Reading the origin there
// yields the one the frame just used. But the fly-through's own single-mesh
// landscape is positioned from a PREDICTED origin, so this uses the same
// prediction: two geometries in one scene that disagree about the origin by a
// band width would separate on the frame a re-base fires — and separating only on
// that frame, is a bug that looks like a one-frame glitch.

import * as THREE from 'three';
import {
  SECTOR_SIZE_METRES,
  unpackSector,
  type WorldVector3d,
} from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import { TerrainChunkPool, type TerrainChunkHandle } from '@engine/2-systems/render/world/terrain/TerrainChunkPool';
import { TerrainChunkStore } from '@engine/2-systems/render/world/terrain/TerrainChunkStore';
import { TerrainChunkRenderer } from '@engine/2-systems/render/world/terrain/TerrainChunkRenderer';
import { TerrainChunkScheduler } from '@engine/2-systems/render/world/terrain/TerrainChunkScheduler';
import { terrainColor } from './ShowcaseLandscape';
import {
  DEFAULT_LOD_RINGS,
  TerrainResidencyPolicy,
  type LodRing,
  RESIDENCY_LOD,
} from '@engine/2-systems/render/world/terrain/TerrainResidencyPolicy';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';

/**
 * Floats per vertex in the pool's interleaved layout. Mirrors the pool's own
 * constant — the two files deliberately cannot share it, because the pool must
 * stay free of three.js. Both are documented against each other, and widening the
 * layout without changing both silently misaligns every attribute.
 */
const FLOATS_PER_VERTEX = 13;
const F_POSITION = 0;
const F_NORMAL = 3;
const F_UV = 6;
const F_AO = 8;
const F_MATERIAL = 9;
const F_COLOR = 10;

/**
 * Detail rings, widened from the defaults.
 *
 * The default horizon is 6144 m, which is one and a half sectors — it exists for
 * a world measured in rooms, and at that radius a fly-through would watch the
 * terrain unload in every direction and see nothing beyond the nearest ridge.
 * These push the load horizon to 12 288 m, still a bounded resident set, and wide
 * enough that the camera at a 5 km orbit radius sees a continuous world.
 *
 * Rings are `CHUNK_RADIUS_METRES`-aware: a chunk is resident while any part of it
 * is inside the ring, so the first ring must be at least one chunk radius or the
 * chunk the observer stands in would not be requested at all.
 */
const DEMO_LOD_RINGS: readonly LodRing[] = [
  { lod: RESIDENCY_LOD.HIGH, radiusMetres: 4096 },
  { lod: RESIDENCY_LOD.MEDIUM, radiusMetres: 8192 },
  { lod: RESIDENCY_LOD.LOW, radiusMetres: 12288 },
];

/**
 * Pool capacity. Must exceed the candidate count or the excess is refused every
 * frame — a permanent stream of refusals rather than a smooth degradation.
 *
 * With a 12 288 m horizon the scheduler asks for a 9x9 grid of sectors; 128 leaves
 * room for the eviction hysteresis margin.
 */
const DEMO_POOL_CAPACITY = 128;

export type HeightSampler = (x: number, z: number) => number;

export interface StreamedTerrainOptions {
  readonly scene: THREE.Scene;
  /** World-space ground height. The same function the flight paths are baked against. */
readonly heightAt: HeightSampler;
  /** Sea level, so the palette can shade a shoreline the same way the mesh does. */
  readonly waterLevel: number;
  /** Shared material. Chunks must NOT each own one — see TerrainChunkRenderer. */
  readonly material: THREE.Material;
  /**
   * The engine's render origin, read fresh each frame.
   *
   * A callback rather than a `RenderOriginShift`, because this module must not
   * own an origin. Whatever the render paths already subtract, this reads.
   */
  readonly getOrigin: () => { x: number; y: number; z: number };
  /** Observer in WORLD space — the camera, or a proxy for it. */
  readonly getObserver: () => { x: number; y: number; z: number };
}

export interface StreamedTerrainStats {
  readonly resident: number;
  readonly capacity: number;
  readonly candidateSectors: number;
  readonly sectorRadius: number;
  /** Triangles currently resident, summed per actual LOD. */
  readonly triangles: number;
  readonly attachedThisFrame: number;
  readonly detachedThisFrame: number;
  readonly refusedThisFrame: number;
  readonly horizonMetres: number;
  readonly observerSectorX: number;
  readonly observerSectorZ: number;
}

export class StreamedTerrain {
  private readonly pool: TerrainChunkPool;
  private readonly store: TerrainChunkStore;
  private readonly renderer: TerrainChunkRenderer;
  private readonly scheduler: TerrainChunkScheduler;
  private readonly heightAt: HeightSampler;
  private readonly waterLevel: number;
  private readonly getOrigin: StreamedTerrainOptions['getOrigin'];
  private readonly scene: THREE.Scene;
  private readonly material: THREE.Material;

  private residentTriangles = 0;
  private disposedFlag = false;
  /** Revision counter, standing in for the origin's. Only compared for equality. */
  private revision = 0;

  constructor(options: StreamedTerrainOptions) {
    this.scene = options.scene;
    this.heightAt = options.heightAt;
    this.waterLevel = Number.isFinite(options.waterLevel) ? options.waterLevel : 0;
    this.getOrigin = options.getOrigin;
    this.material = options.material;

    this.pool = new TerrainChunkPool({ capacity: DEMO_POOL_CAPACITY });
    this.renderer = new TerrainChunkRenderer({
      pool: this.pool,
      scene: this.scene,
      material: this.material,
      // Off. A 4096 m chunk at 128 m per quad is not a shadow caster, and the
      // fly-through disables shadows anyway; leaving these on would add a depth
      // pass over 80 000 triangles to hide nothing.
      castShadow: false,
      receiveShadow: false,
    });

    this.store = new TerrainChunkStore({
      pool: this.pool,
      // Fill THEN build. The store creates the mesh synchronously, and a mesh over
      // a shared buffer that has not been written yet renders nothing at all —
      // with no error anywhere, which is the failure this ordering prevents.
      createMesh: (handle: TerrainChunkHandle, lod: number) => {
        fillChunk(this.pool, handle, lod, this.heightAt, this.waterLevel);
        return this.renderer.createMesh(handle, lod);
      },
      maxAttached: DEMO_POOL_CAPACITY,
    });

    this.scheduler = new TerrainChunkScheduler({
      store: this.store,
      policy: new TerrainResidencyPolicy({
        rings: DEMO_LOD_RINGS,
        evictHysteresisFactor: DEFAULT_EVICT_HYSTERESIS,
        // A fly-through can cross several sectors per frame, so the scheduler must be
      // allowed to request every candidate in a single plan, or the streamed stage
      // renders only sky until enough frames have elapsed.
      requestBudget: 128,
      }),
      // Structural stand-in for `RenderOriginShift`, reading the engine's origin
      // rather than owning one. See the file header.
      //
      // The cast is deliberate and is the only one in this file. The scheduler
      // wants a `RenderOriginShift`, and that class owns the origin — the one
      // thing this module must not have. It is passed structurally because the
      // scheduler only reads `getOriginX/Y/Z`, `revision` and `rebaseCount`, and
      // the alternative is subclassing a class whose whole purpose is to be the
      // single owner of something that must have exactly one owner.
      originShift: {
        getOriginX: (): number => this.origin.x,
        getOriginY: (): number => this.origin.y,
        getOriginZ: (): number => this.origin.z,
        // CONSTANT, and not a read of a field that does not exist here.
        //
        // The original `return this.revision` was two bugs wearing one line: inside
        // an object-literal getter `this` is the LITERAL, so it resolved to the
        // literal's own `revision` getter — an infinite recursion that TypeScript
        // caught as "property does not exist on type '{}'".
        //
        // The value is 0 rather than a tracked counter because this module has no
        // origin of its own to version: the engine owns it, and `rebaseCount: 0`
        // below is honest for the same reason. The scheduler re-applies origins per
        // chunk per frame regardless — `applyOrigin` is passed unconditionally
        // below — so a revision that never advances costs one redundant transform
        // rebuild per chunk per frame, and no correctness.
        get revision(): number {
          return 0;
        },
        get rebaseCount(): number {
          return 0;
        },
      } as unknown as RenderOriginShift,
      getObserver: options.getObserver,
      applyOrigin: TerrainChunkRenderer.applyOrigin,
      sectorRadiusOverride: 0,
    });
  }

  /**
   * The origin, read ONCE per frame.
   *
   * Snapshotted rather than read through three getters, because the scheduler
   * asks for x, y and z in sequence and the callback is a prediction the caller
   * computes — three calls could in principle see three different answers, and the
   * chunk transforms would then be built from a mix.
   */
  private readonly origin = { x: 0, y: 0, z: 0 };

  /** Advance one frame: plan, attach/detach, then re-derive every chunk transform. */
  update(): void {
    if (this.disposedFlag) return;
    const next = this.getOrigin();
    if (next !== null && Number.isFinite(next.x) && Number.isFinite(next.y) && Number.isFinite(next.z)) {
      this.origin.x = next.x;
      this.origin.y = next.y;
      this.origin.z = next.z;
    }
    this.revision += 1;
    this.scheduler.update();
    this.residentTriangles = this.countResidentTriangles();
  }

  /**
   * Triangles actually resident.
   *
   * Summed from each chunk's ACTUAL vertex count rather than assumed from the pool
   * capacity, because the pool sizes its buffers for the worst case: at capacity
   * 128 with every chunk at the finest tier it holds 262 144 triangles, while the
   * steady state is a mix dominated by the coarse ring. A HUD reporting the worst
   * case would be reporting the buffer allocation, not the frame.
   *
   * The resolution is recovered from the pool's own vertex count
   * (`resolution²`) rather than from a table copied here — a second copy of that
   * table is a second opinion about a number the pool already knows exactly.
   */
  private countResidentTriangles(): number {
    const records = this.store.snapshot();
    let total = 0;
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (record === undefined) continue;
      const resolution = Math.round(Math.sqrt(this.pool.verticesFor(record.slot).count));
      if (resolution < 2) continue;
      total += (resolution - 1) * (resolution - 1) * 2;
    }
    return total;
  }

  readStats(): StreamedTerrainStats {
    const scheduler = this.scheduler.readStats();
    const pool = this.pool.readStats();
    return {
      resident: scheduler.attached,
      capacity: pool.capacity,
      candidateSectors: this.scheduler.candidateCount,
      sectorRadius: this.scheduler.sectorRadiusCount,
      triangles: this.residentTriangles,
      attachedThisFrame: scheduler.attachedThisFrame,
      detachedThisFrame: scheduler.detachedThisFrame,
      refusedThisFrame: scheduler.refusedThisFrame,
      horizonMetres: DEMO_LOD_RINGS[DEMO_LOD_RINGS.length - 1]?.radiusMetres ?? 0,
      observerSectorX: scheduler.sectorX,
      observerSectorZ: scheduler.sectorZ,
    };
  }

  get triangleCount(): number {
    return this.residentTriangles;
  }

  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    // Order matters: the store disposes the meshes the renderer created, the
    // renderer stops creating more, and the pool's state goes last. Disposing the
    // pool first would leave the store holding slots it can no longer release.
    this.scheduler.dispose();
    this.store.dispose();
    this.renderer.dispose();
    this.pool.dispose();
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }
}

/** Eviction hysteresis: a resident chunk may sit one ring outside before it goes. */
const DEFAULT_EVICT_HYSTERESIS = 0.25;

/**
 * Write one sector's geometry into the pool's shared buffers.
 *
 * Vertices are CHUNK-LOCAL in x and z, and carry WORLD y. That asymmetry is not a
 * mistake: `applyOrigin` positions the mesh at `(sectorX * SECTOR_SIZE - originX,
 * -originY, sectorZ * SECTOR_SIZE - originZ)`, so the horizontal offset comes from
 * the transform and the vertical from the attribute. Storing local y and
 * subtracting the origin twice is the documented "geometry is 500 km away"
 * failure.
 *
 * Normals come from central differences over the chunk's own grid spacing, so a
 * coarse chunk has coarse normals — which is correct, not an artefact: a 512 m quad
 * sampled every 512 m genuinely does not know about the ridge inside it.
 */
function fillChunk(
  pool: TerrainChunkPool,
  handle: TerrainChunkHandle,
  _lod: number,
  heightAt: HeightSampler,
  waterLevel: number,
): void {
  const sector = unpackSector(handle.key);
  const worldOrigin: WorldVector3d = {
    x: sector.sx * SECTOR_SIZE_METRES,
    y: 0,
    z: sector.sz * SECTOR_SIZE_METRES,
  };

  const vertexRange = pool.verticesFor(handle.slot);
  // Recovered from the pool's own count (`resolution²`) rather than from a local
  // LOD table, so the tessellation can never disagree with the buffers it is
  // writing into.
  const resolution = Math.round(Math.sqrt(vertexRange.count));
  if (resolution < 2) return;
  const step = SECTOR_SIZE_METRES / (resolution - 1);
  const array = vertexRange.array;
  let offset = vertexRange.offset;
  // Reused for every vertex of every chunk. `terrainColor` takes an output
  // `THREE.Color` precisely so this stays one allocation for the module's life —
  // at 41 chunks x 1024 vertices that is 42 000 vertices per re-stream.
  const chunkColor = new THREE.Color();

  for (let gz = 0; gz < resolution; gz += 1) {
    const localZ = gz * step;
    for (let gx = 0; gx < resolution; gx += 1) {
      const localX = gx * step;
      const sampleX = worldOrigin.x + localX;
      const sampleZ = worldOrigin.z + localZ;
      const y = heightAt(sampleX, sampleZ);

      array[offset + F_POSITION] = localX;
      array[offset + F_POSITION + 1] = y;
      array[offset + F_POSITION + 2] = localZ;

      // Central differences at the grid pitch. Sampling the world rather than
      // reading neighbours out of the array we are still writing, because the
      // chunk's own grid spacing is what makes the normals agree with the
      // tessellation instead of describing detail the mesh does not have.
      const left = heightAt(sampleX - step, sampleZ);
      const right = heightAt(sampleX + step, sampleZ);
      const down = heightAt(sampleX, sampleZ - step);
      const up = heightAt(sampleX, sampleZ + step);
      const nx = left - right;
      const nz = down - up;
      const ny = step * 2;
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      array[offset + F_NORMAL] = nx / length;
      array[offset + F_NORMAL + 1] = ny / length;
      array[offset + F_NORMAL + 2] = nz / length;

      array[offset + F_UV] = gx / (resolution - 1);
      array[offset + F_UV + 1] = gz / (resolution - 1);
      array[offset + F_AO] = 1;
      array[offset + F_MATERIAL] = 0;

      // Vertex colour from the SAME palette the single-mesh showcase uses, so the
      // two stages are visually comparable — which is the whole basis on which
      // "streamed looks the same and costs a bounded amount" is a claim worth
      // making. Slope comes from the same central difference that produced the
      // normal, which is also exactly the gradient.
      const slope = Math.min(1, Math.sqrt(nx * nx + nz * nz) / ny);
      terrainColor(y, slope, waterLevel, chunkColor);
      array[offset + F_COLOR] = chunkColor.r;
      array[offset + F_COLOR + 1] = chunkColor.g;
      array[offset + F_COLOR + 2] = chunkColor.b;
      offset += FLOATS_PER_VERTEX;
    }
  }

  const indexRange = pool.indicesFor16(handle.slot);
  const indices = indexRange.array;
  let index = indexRange.offset;
  for (let gz = 0; gz < resolution - 1; gz += 1) {
    for (let gx = 0; gx < resolution - 1; gx += 1) {
      const a = gz * resolution + gx;
      const b = a + 1;
      const c = a + resolution;
      const d = c + 1;
      // (a, c, b) then (b, c, d): the first edge pair crosses +Z with +X, which
      // yields +Y — a front face seen from above under three's default CCW winding.
      indices[index] = a;
      indices[index + 1] = c;
      indices[index + 2] = b;
      indices[index + 3] = b;
      indices[index + 4] = c;
      indices[index + 5] = d;
      index += 6;
    }
  }
  // Pad the unused tail with zero. The renderer derives its index count from the
  // LOD, so this is belt-and-braces against a future caller that takes the pool's
  // fixed high-tier count: a triangle of three copies of vertex 0 is degenerate
  // and rasterises to nothing.
  while (index < indexRange.offset + indexRange.count) {
    indices[index] = 0;
    index += 1;
  }
}
